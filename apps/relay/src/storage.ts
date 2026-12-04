import { createHash, createHmac, randomBytes } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import type { AccountSettings } from './account-settings'

/** Where uploads and generated files live: a folder on disk, or an S3-compatible bucket (R2). */
export interface MediaStorage {
  put(key: string, data: Uint8Array, mime: string): Promise<void>
  get(key: string): Promise<Buffer>
  delete(key: string): Promise<void>
}

class LocalStorage implements MediaStorage {
  constructor(private readonly root: string) {}

  private path(key: string) {
    const p = resolve(this.root, key)
    if (!p.startsWith(resolve(this.root) + sep)) throw new Error('bad key')
    return p
  }

  async put(key: string, data: Uint8Array) {
    const p = this.path(key)
    await mkdir(dirname(p), { recursive: true })
    await writeFile(p, data)
  }

  async get(key: string) {
    return readFile(this.path(key))
  }

  async delete(key: string) {
    await rm(this.path(key), { force: true })
  }
}

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex')
const hmac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data).digest()

const enc = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

/** "403 SignatureDoesNotMatch" from an S3 error response, or just the status. */
async function failure(res: Response): Promise<string> {
  const text = await res.text().catch(() => '')
  const code = /<Code>([^<]{1,80})<\/Code>/.exec(text)?.[1]
  return code ? `${res.status} ${code}` : String(res.status)
}

/** S3 path-style requests signed with AWS Signature V4 (region "auto", as R2 wants). */
export class S3Storage implements MediaStorage {
  constructor(
    private readonly cfg: {
      endpoint: string
      bucket: string
      accessKeyId: string
      secretAccessKey: string
    },
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Signed headers for one request; exported through `request` for tests. */
  sign(method: string, key: string, payload: Uint8Array | '', mime?: string) {
    const url = new URL(this.cfg.endpoint)
    const path = `/${enc(this.cfg.bucket)}/${key.split('/').map(enc).join('/')}`
    const d = this.now()
      .toISOString()
      .replace(/[:-]|\.\d{3}/g, '')
    const day = d.slice(0, 8)
    const payloadHash = sha256(payload)
    const headers: Record<string, string> = {
      host: url.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': d,
    }
    if (mime) headers['content-type'] = mime
    const names = Object.keys(headers).sort()
    const canonical = [
      method,
      path,
      '',
      names.map((n) => `${n}:${headers[n]}\n`).join(''),
      names.join(';'),
      payloadHash,
    ].join('\n')
    const scope = `${day}/auto/s3/aws4_request`
    const toSign = ['AWS4-HMAC-SHA256', d, scope, sha256(canonical)].join('\n')
    const k = hmac(
      hmac(hmac(hmac(`AWS4${this.cfg.secretAccessKey}`, day), 'auto'), 's3'),
      'aws4_request',
    )
    const signature = createHmac('sha256', k).update(toSign).digest('hex')
    headers.authorization = `AWS4-HMAC-SHA256 Credential=${this.cfg.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`
    return { url: `${url.origin}${path}`, headers, canonical }
  }

  private async request(method: string, key: string, body?: Uint8Array, mime?: string) {
    const { url, headers } = this.sign(method, key, body ?? '', mime)
    const res = await this.fetchImpl(url, {
      method,
      headers,
      body: body && new Uint8Array(body),
      signal: AbortSignal.timeout(60_000),
    })
    return res
  }

  async put(key: string, data: Uint8Array, mime: string) {
    const res = await this.request('PUT', key, data, mime)
    if (!res.ok) throw new Error(`存储写入失败（${await failure(res)}）`)
  }

  async get(key: string) {
    const res = await this.request('GET', key)
    if (!res.ok) throw new Error(`存储读取失败（${await failure(res)}）`)
    return Buffer.from(await res.arrayBuffer())
  }

  async delete(key: string) {
    const res = await this.request('DELETE', key)
    if (!res.ok && res.status !== 404) throw new Error(`存储删除失败（${await failure(res)}）`)
  }
}

export interface S3TestStep {
  step: 'put' | 'get' | 'delete'
  ok: boolean
  ms: number
  error?: string
}

/**
 * Writes a small file, reads it back, then deletes it, so the admin page can tell
 * which permission (if any) is missing. Never touches existing files.
 */
export async function testS3(
  cfg: { endpoint: string; bucket: string; accessKeyId: string; secretAccessKey: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; steps: S3TestStep[] }> {
  const s3 = new S3Storage(cfg, fetchImpl)
  const key = `_anydot-test/${randomBytes(8).toString('hex')}.txt`
  const body = new TextEncoder().encode(`anydot storage test ${new Date().toISOString()}`)
  const steps: S3TestStep[] = []
  const step = async (name: S3TestStep['step'], fn: () => Promise<void>) => {
    const t = Date.now()
    try {
      await fn()
      steps.push({ step: name, ok: true, ms: Date.now() - t })
      return true
    } catch (e) {
      steps.push({ step: name, ok: false, ms: Date.now() - t, error: hintFor((e as Error).message) })
      return false
    }
  }
  if (await step('put', () => s3.put(key, body, 'text/plain'))) {
    await step('get', async () => {
      const got = await s3.get(key)
      if (!got.equals(Buffer.from(body))) throw new Error('读回的内容和写入的不一致')
    })
    await step('delete', () => s3.delete(key))
  }
  return { ok: steps.length === 3 && steps.every((s) => s.ok), steps }
}

/** Adds the usual cause to R2 status codes. */
function hintFor(msg: string): string {
  if (/SignatureDoesNotMatch/.test(msg)) return `${msg}：Secret Access Key 不对，或和 Access Key ID 不是同一个令牌的`
  if (/InvalidAccessKeyId/.test(msg)) return `${msg}：Access Key ID 不对，或令牌已被删除`
  if (/RequestTimeTooSkewed/.test(msg)) return `${msg}：服务器时间和真实时间相差太多`
  if (/NoSuchBucket/.test(msg)) return `${msg}：Bucket 不存在，或 Endpoint 的账号 ID 不对`
  if (/（403\b/.test(msg)) return `${msg}：令牌没有这个 Bucket 的对应权限，或 Access Key / Secret 不对`
  if (/（401\b/.test(msg)) return `${msg}：Access Key 或 Secret 不对`
  if (/（404\b/.test(msg)) return `${msg}：Bucket 不存在，或 Endpoint 的账号 ID 不对`
  if (/（400\b/.test(msg)) return `${msg}：Endpoint 或 Bucket 名字格式不对`
  if (/timeout|aborted/i.test(msg)) return `连接超时：${msg}`
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|certificate/i.test(msg)) return `连不上 Endpoint：${msg}`
  return msg
}

/** Files are addressed by a ref, "<where>:<key>", so switching the setting never strands old files. */
export interface MediaFiles {
  /** Stores under the configured backend; returns the ref to keep. */
  put(key: string, data: Uint8Array, mime: string): Promise<string>
  get(ref: string): Promise<Buffer>
  delete(ref: string): Promise<void>
}

export function createStorage(
  dataDir: string,
  media: () => AccountSettings['media'],
  fetchImpl?: typeof fetch,
): MediaFiles {
  const local = new LocalStorage(join(dataDir, 'media'))
  const r2 = (): MediaStorage => {
    const m = media()
    if (!m.endpoint || !m.bucket || !m.accessKeyId || !m.secretAccessKey)
      throw new Error('R2 存储没有配置完整')
    return new S3Storage(m, fetchImpl)
  }
  const backend = (where: string) => (where === 'r2' ? r2() : local)
  const split = (ref: string): [string, string] => {
    const i = ref.indexOf(':')
    return [ref.slice(0, i), ref.slice(i + 1)]
  }
  return {
    async put(key, data, mime) {
      const where = media().driver
      await backend(where).put(key, data, mime)
      return `${where}:${key}`
    },
    get: (ref) => backend(split(ref)[0]).get(split(ref)[1]),
    delete: (ref) => backend(split(ref)[0]).delete(split(ref)[1]),
  }
}
