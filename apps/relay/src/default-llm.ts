import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { UserRow } from './accounts'
import type { Billing } from './billing'
import { cost, type Catalog, type CatalogModel, type Channel } from './catalog'
import { RedeemCodes, UsageMeter, type RedeemCode } from './redeem-codes'
import { capOutputTokens, estimateInputTokens } from './token-limits'
import { normalizeLlmBaseUrl } from './url'
import { usageKind, type UsageLog } from './usage-log'

/** Accounts, for when users log in to use the default provider. */
export interface LlmUsers {
  currentUser(req: IncomingMessage): UserRow | null
  /** Whether a cookie-authenticated request comes from our own pages (CSRF). */
  sameOrigin(req: IncomingMessage): boolean
  requireLogin(): boolean
  billing: Billing
  usage: UsageLog
}

/**
 * The web app's built-in "AnyDot 默认" provider: the browser calls
 * /llm/v1/* here with no key, and the relay forwards to the upstream the
 * admin configured, adding the upstream key. The key never leaves the server.
 */
export interface DefaultLlmConfig {
  enabled: boolean
  /** Normalized, ends in /v1. */
  baseUrl: string
  apiKey: string
  /** Model ids users may call; empty = any. */
  models: string[]
  /** Generation requests (POST) per IP per minute. */
  perMinute: number
  /** Generation requests per IP per day (server local date). */
  perDay: number
  /** Also serve requests that don't come from the web app's pages (desktop app, scripts). */
  allowDesktop: boolean
  /** Estimated input tokens per chat request (whole history + attachments). */
  maxInputTokens: number
  /** Output tokens per chat request, thinking included; enforced by rewriting the request. */
  maxOutputTokens: number
  /** Only users who redeemed a code may generate; otherwise anyone may, within the per-IP limits. */
  requireCode: boolean
}

export interface DefaultLlmState extends Omit<DefaultLlmConfig, 'apiKey'> {
  hasKey: boolean
  keyHint: string | null
  today: { requests: number; ips: number; rejected: number }
}

const DEFAULTS: DefaultLlmConfig = {
  enabled: false,
  baseUrl: '',
  apiKey: '',
  models: [],
  perMinute: 10,
  perDay: 200,
  allowDesktop: false,
  maxInputTokens: 110_000,
  maxOutputTokens: 15_000,
  requireCode: false,
}

/** Paths under /v1 the web app uses; anything else is refused. */
const ALLOWED = [
  /^\/models$/,
  /^\/chat\/completions$/,
  /^\/responses$/,
  /^\/messages$/,
  /^\/images\/(generations|edits)$/,
  /^\/videos$/,
  /^\/videos\/[\w.-]+(\/content)?$/,
]
/** Chat endpoints, whose bodies are JSON and get the token limits. */
const CHAT_PATHS = new Set(['/chat/completions', '/responses', '/messages'])
/** Request headers passed through to the upstream. Auth is replaced. */
const PASS_REQUEST = ['content-type', 'accept', 'anthropic-version', 'anthropic-beta']
/** Response headers passed back. Encoding/length dropped: fetch already decoded the body. */
const PASS_RESPONSE = ['content-type', 'content-disposition', 'retry-after']
const MAX_BODY = 30 * 1024 * 1024
/** Polling (GET /videos/{id}, /models) per IP per minute; not counted against perDay. */
const GET_PER_MINUTE = 120
/** The key the app stores for the default provider until a code is redeemed. */
const PLACEHOLDER_KEY = 'anydot-default'
/** Wrong codes per IP per 10 minutes before /llm/redeem stops answering. */
const REDEEM_FAILURES = 20

export { normalizeLlmBaseUrl }

const keyHint = (k: string) =>
  !k ? null : k.length <= 10 ? '••••' : `${k.slice(0, 3)}…${k.slice(-4)}`
const localDay = () => new Date().toLocaleDateString('sv')

export class DefaultLlm {
  private config: DefaultLlmConfig
  private readonly file: string
  private minute = new Map<string, number[]>()
  private getMinute = new Map<string, number[]>()
  private day = { date: localDay(), perIp: new Map<string, number>(), requests: 0, rejected: 0 }
  private redeemFailures = new Map<string, number[]>()
  readonly codes: RedeemCodes

  constructor(
    dataDir: string,
    private readonly opts: {
      fetch?: typeof fetch
      log?: (...a: unknown[]) => void
      /** Origins of the web app (e.g. https://anydot.app); localhost is always one. */
      webOrigins?: () => string[]
      users?: LlmUsers
      /** Channels and models; once it has models, requests are routed and priced by it. */
      catalog?: Catalog
    } = {},
  ) {
    mkdirSync(dataDir, { recursive: true })
    this.file = join(dataDir, 'default-llm.json')
    const saved = existsSync(this.file)
      ? (JSON.parse(readFileSync(this.file, 'utf8')) as Partial<DefaultLlmConfig>)
      : {}
    this.config = { ...DEFAULTS, ...saved }
    this.codes = new RedeemCodes(dataDir)
  }

  /** What the web API needs: whether the service is on and its per-request token caps. */
  limits() {
    const { enabled, maxInputTokens, maxOutputTokens } = this.config
    return { enabled, maxInputTokens, maxOutputTokens }
  }

  state(): DefaultLlmState {
    this.rollDay()
    const { apiKey, ...rest } = this.config
    return {
      ...rest,
      models: [...rest.models],
      hasKey: !!apiKey,
      keyHint: keyHint(apiKey),
      today: { requests: this.day.requests, ips: this.day.perIp.size, rejected: this.day.rejected },
    }
  }

  /** Throws with a user-facing message on invalid input. An empty apiKey keeps the current one. */
  update(patch: Record<string, unknown>) {
    const next = { ...this.config }
    if (patch.baseUrl !== undefined) {
      const s = String(patch.baseUrl).trim()
      try {
        next.baseUrl = s ? normalizeLlmBaseUrl(s) : ''
      } catch (err) {
        throw new Error(`地址无效：${(err as Error).message}`, { cause: err })
      }
    }
    if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) next.apiKey = patch.apiKey.trim()
    if (patch.models !== undefined) {
      const list = Array.isArray(patch.models) ? patch.models : String(patch.models).split(/[\s,]+/)
      next.models = [...new Set(list.map((m) => String(m).trim()).filter(Boolean))].slice(0, 200)
    }
    for (const k of ['perMinute', 'perDay'] as const) {
      if (patch[k] === undefined) continue
      const n = Number(patch[k])
      if (!Number.isInteger(n) || n < 1 || n > 1_000_000)
        throw new Error('次数限制必须是 1 到 1000000 之间的整数')
      next[k] = n
    }
    for (const k of ['maxInputTokens', 'maxOutputTokens'] as const) {
      if (patch[k] === undefined) continue
      const n = Number(patch[k])
      if (!Number.isInteger(n) || n < 1 || n > 10_000_000)
        throw new Error('token 上限必须是 1 到 10000000 之间的整数')
      next[k] = n
    }
    if (patch.enabled !== undefined) next.enabled = !!patch.enabled
    if (patch.allowDesktop !== undefined) next.allowDesktop = !!patch.allowDesktop
    if (patch.requireCode !== undefined) next.requireCode = !!patch.requireCode
    // With models in the catalog the channels hold the upstreams; otherwise this one is needed.
    if (next.enabled && this.opts.catalog?.empty !== false && (!next.baseUrl || !next.apiKey))
      throw new Error('启用前请先填写服务商地址和 Key，或在“渠道与模型”里添加模型')
    this.config = next
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(this.config, null, 2), { mode: 0o600 })
    renameSync(tmp, this.file)
  }

  private rollDay() {
    const today = localDay()
    if (this.day.date !== today)
      this.day = { date: today, perIp: new Map(), requests: 0, rejected: 0 }
  }

  /**
   * Whether the request comes from the web app's pages, by the headers a
   * browser sets itself. Anything else (the desktop app, scripts) counts as
   * desktop. Not a security boundary: a script can send these headers too.
   */
  private fromWeb(req: IncomingMessage): boolean {
    if (req.headers['sec-fetch-site'] === 'same-origin') return true
    const allowed = (o: string | undefined) => {
      if (!o) return false
      try {
        const u = new URL(o)
        if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') return true
        return (this.opts.webOrigins?.() ?? []).includes(u.origin)
      } catch {
        return false
      }
    }
    const referer = req.headers.referer
    return allowed(req.headers.origin) || allowed(referer)
  }

  /** Records the request if allowed; returns an error message otherwise. */
  private admit(
    ip: string,
    generation: boolean,
    code?: RedeemCode,
    user?: UserRow | null,
  ): string | null {
    const now = Date.now()
    const window = generation ? this.minute : this.getMinute
    const limit = generation ? this.config.perMinute : GET_PER_MINUTE
    // Users and codes are limited per minute on their own, and by their quota instead of the daily count.
    const who = user ? `user:${user.id}` : code ? `code:${code.code}` : ip
    const times = (window.get(who) ?? []).filter((t) => t > now - 60_000)
    if (window.size > 50_000) window.clear()
    if (times.length >= limit) return '请求太频繁，请稍后再试'
    if (generation && (code || user)) {
      this.rollDay()
      this.day.requests++
    } else if (generation) {
      this.rollDay()
      const used = this.day.perIp.get(ip) ?? 0
      if (used >= this.config.perDay)
        return '今天的免费额度已用完，可以在设置 → 服务商里添加自己的 Key 继续使用'
      this.day.perIp.set(ip, used + 1)
      this.day.requests++
    }
    times.push(now)
    window.set(who, times)
    return null
  }

  /** The redeem code a request carries as its key, if any; placeholder and empty mean none. */
  private keyOf(req: IncomingMessage): string | null {
    const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '')
    const raw =
      m?.[1] ?? (typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'] : '')
    const key = raw.trim()
    return key && key !== PLACEHOLDER_KEY ? key : null
  }

  /** Why a code can't be used right now, or null. */
  private codeProblem(code: RedeemCode | undefined): [number, string] | null {
    if (!code) return [401, '兑换码无效，请检查后重新输入']
    if (!code.enabled) return [403, '这个兑换码已被停用']
    if (code.used >= code.quota) return [402, '兑换码的额度已用完']
    return null
  }

  /** POST /llm/redeem {code}: checks a code and reports its quota. */
  private async redeem(
    req: IncomingMessage,
    ip: string,
    fail: (s: number, m: string) => boolean,
    res: ServerResponse,
  ): Promise<boolean> {
    if (req.method !== 'POST') return fail(405, 'method not allowed')
    const now = Date.now()
    const recent = (this.redeemFailures.get(ip) ?? []).filter((t) => t > now - 10 * 60_000)
    if (recent.length >= REDEEM_FAILURES) return fail(429, '输错次数太多，请 10 分钟后再试')
    let input: string
    try {
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        size += (chunk as Buffer).length
        if (size > 4096) throw new Error()
        chunks.push(chunk as Buffer)
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { code?: unknown }
      input = typeof body.code === 'string' ? body.code : ''
    } catch {
      return fail(400, '请求格式错误')
    }
    const code = input ? this.codes.get(input) : undefined
    if (!code) {
      recent.push(now)
      this.redeemFailures.set(ip, recent)
      if (this.redeemFailures.size > 50_000) this.redeemFailures.clear()
      return fail(401, '兑换码无效，请检查后重新输入')
    }
    this.codes.redeemed(code)
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify({ code: code.code, ...this.codes.status(code) }))
    return true
  }

  /** Handles /llm/v1/*; returns false for other paths. */
  async handle(req: IncomingMessage, res: ServerResponse, url: URL, ip: string): Promise<boolean> {
    const prefix = '/llm/v1'
    if (url.pathname !== '/llm' && !url.pathname.startsWith('/llm/')) return false
    const fail = (status: number, message: string) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      // OpenAI SDKs read error.message; Anthropic's also wants the top-level type.
      res.end(
        JSON.stringify({ type: 'error', error: { message, type: 'anydot_default', code: status } }),
      )
      return true
    }
    const c = this.config
    const catalog = this.opts.catalog && !this.opts.catalog.empty ? this.opts.catalog : null
    if (!c.enabled || (!catalog && (!c.baseUrl || !c.apiKey)))
      return fail(503, '默认服务暂未开放，请添加自己的服务商')
    // A signed-in desktop (device token) or browser is let in; anonymous use follows the web-only rule.
    if (!c.allowDesktop && !this.fromWeb(req) && !this.opts.users?.currentUser(req))
      return fail(403, '默认服务目前只在网页版 anydot.app 开放，请在设置里添加自己的服务商')
    if (url.pathname === '/llm/redeem') return this.redeem(req, ip, fail, res)
    const sub = url.pathname.startsWith(`${prefix}/`) ? url.pathname.slice(prefix.length) : ''
    if (!ALLOWED.some((r) => r.test(sub))) return fail(404, 'not found')
    if (req.method !== 'GET' && req.method !== 'POST') return fail(405, 'method not allowed')

    const generation = req.method === 'POST'
    if (catalog && sub !== '/models' && /^\/videos/.test(sub)) return fail(404, '视频生成暂未开放')
    const users = this.opts.users
    const user = users?.currentUser(req) ?? null
    const loginRequired = !!users?.requireLogin()
    let allowedModels = c.models
    let code: RedeemCode | undefined
    if (user) {
      // A logged-in browser: its cookie rides along on every request, so check where it came from.
      if (!users!.sameOrigin(req)) return fail(403, '请求来源不被允许')
      if (generation) {
        const ent = users!.billing.entitlement(user)
        if (ent.available <= 0)
          return fail(
            402,
            ent.active
              ? '本月额度已用完，下个周期自动恢复；也可以在右上角账号里兑换加油包'
              : '额度已用完：点右上角账号订阅套餐或兑换码后继续使用，也可以在设置里添加自己的服务商',
          )
        const planModels = users!.billing.models(user)
        if (planModels.length) allowedModels = planModels
      }
    } else if (loginRequired) {
      if (sub !== '/models')
        return fail(
          401,
          '请先登录：点右上角「登录」，新用户注册即送试用额度；也可以在设置里添加自己的服务商',
        )
    } else {
      const key = this.keyOf(req)
      code = key ? this.codes.get(key) : undefined
      if (key) {
        const problem = this.codeProblem(code)
        if (problem) return fail(...problem)
      } else if (generation && c.requireCode) {
        return fail(
          402,
          '默认服务需要兑换码：点右上角「兑换码」输入后即可使用，或在设置里添加自己的服务商',
        )
      }
    }
    if (catalog && sub === '/models') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      const planModels = user ? users!.billing.models(user) : []
      const data = catalog.list(planModels).map((m) => ({
        id: m.id,
        object: 'model',
        owned_by: 'anydot',
        name: m.name,
        kind: m.kind,
        capabilities: [
          ...(m.kind === 'chat' ? ['chat'] : [m.kind]),
          ...(m.vision ? ['vision'] : []),
          ...(m.reasoning ? ['reasoning'] : []),
        ],
      }))
      res.end(JSON.stringify({ object: 'list', data }))
      return true
    }
    const started = Date.now()
    let routed: { model: CatalogModel; channel: Channel } | undefined
    let model = ''
    let streamed = false
    let estimated = 0
    let imageCount = 1
    let body: Buffer | undefined
    if (generation) {
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        size += (chunk as Buffer).length
        if (size > MAX_BODY) return fail(413, '请求内容过大')
        chunks.push(chunk as Buffer)
      }
      body = Buffer.concat(chunks)
      model = modelOf(body, req.headers['content-type'] ?? '') ?? ''
      if (catalog) {
        routed = model ? catalog.resolve(model) : undefined
        const want = CHAT_PATHS.has(sub) ? 'chat' : sub.startsWith('/images') ? 'image' : 'chat'
        if (!routed || routed.model.kind !== want)
          return fail(403, `默认服务不提供模型 ${model || '(未指定)'}`)
      }
      if (allowedModels.length && (!model || !allowedModels.includes(model)))
        return fail(
          403,
          `${user && allowedModels !== c.models ? '你的套餐' : '默认服务'}不提供模型 ${model || '(未指定)'}，可用：${allowedModels.join('、')}`,
        )
      if (CHAT_PATHS.has(sub)) {
        let json: Record<string, unknown>
        try {
          json = JSON.parse(body.toString('utf8')) as Record<string, unknown>
          if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error()
        } catch {
          return fail(400, '请求格式错误')
        }
        const input = estimateInputTokens(json)
        estimated = input
        if (input > c.maxInputTokens)
          return fail(
            400,
            `对话太长（约 ${input} token，默认服务上限 ${c.maxInputTokens}），请新建一个对话继续`,
          )
        let changed = capOutputTokens(sub, json, c.maxOutputTokens)
        streamed = json.stream === true
        // Streamed chat completions only report usage when asked to; codes and users are charged by it.
        if ((code || user) && sub === '/chat/completions' && json.stream === true) {
          const so = (json.stream_options ?? {}) as Record<string, unknown>
          if (so.include_usage !== true) {
            json.stream_options = { ...so, include_usage: true }
            changed = true
          }
        }
        if (changed) body = Buffer.from(JSON.stringify(json))
      }
      if (routed) {
        const ct = req.headers['content-type'] ?? ''
        imageCount = imagesIn(body, ct)
        if (routed.model.upstreamModel !== routed.model.id)
          body = withModel(body, ct, routed.model.upstreamModel)
        if (user) {
          const need = cost(routed.model, {
            inputTokens: estimated,
            calls: routed.model.kind === 'image' ? imageCount : 1,
          })
          if (users!.billing.entitlement(user).available < need)
            return fail(402, `点数不足：这个模型本次大约需要 ${need} 点，请先充值或升级套餐`)
        }
      }
    }
    const denied = this.admit(ip, generation, code, user)
    if (denied) {
      this.day.rejected++
      return fail(429, denied)
    }

    const upstreamKey = routed ? routed.channel.apiKey : c.apiKey
    const upstreamBase = routed ? routed.channel.baseUrl : c.baseUrl
    const headers: Record<string, string> = { Authorization: `Bearer ${upstreamKey}` }
    for (const h of PASS_REQUEST) {
      const v = req.headers[h]
      if (typeof v === 'string') headers[h] = v
    }
    if (req.headers['x-api-key']) headers['x-api-key'] = upstreamKey
    const meter = generation ? new UsageMeter() : null
    let charged = false
    const charge = (error = '') => {
      if (!meter || charged) return
      charged = true
      meter.end()
      // Without reported usage, charge the estimated input plus the response size, capped.
      const output = meter.found
        ? meter.output
        : upstream?.ok
          ? Math.min(Math.ceil(meter.bytes / 4), c.maxOutputTokens)
          : 0
      const input = meter.found ? meter.input : upstream?.ok ? estimated : 0
      // Catalog models are priced in points; the old single upstream still bills tokens.
      const tokens = routed
        ? upstream?.ok
          ? cost(
              routed.model,
              routed.model.kind === 'image'
                ? { calls: imageCount }
                : { inputTokens: input, outputTokens: output, calls: 1 },
            )
          : 0
        : input + output
      if (code) this.codes.charge(code, tokens)
      if (user) users!.billing.charge(user.id, tokens)
      try {
        users?.usage.add({
          userId: user?.id ?? null,
          kind: usageKind(sub),
          path: sub,
          model,
          status: upstream?.status ?? 502,
          inputTokens: input,
          outputTokens: output,
          points: tokens,
          durationMs: Date.now() - started,
          stream: streamed,
          ip,
          error,
        })
      } catch (err) {
        this.opts.log?.('usage log failed:', (err as Error).message)
      }
    }

    const abort = new AbortController()
    res.on('close', () => {
      if (!res.writableFinished) abort.abort()
    })
    let upstream: Response | undefined
    try {
      upstream = await (this.opts.fetch ?? fetch)(`${upstreamBase}${sub}${url.search}`, {
        method: req.method,
        headers,
        body: body && new Uint8Array(body),
        signal: abort.signal,
      })
    } catch (err) {
      if (abort.signal.aborted) return true
      this.opts.log?.('default llm upstream error:', (err as Error).message)
      charge((err as Error).message)
      return fail(502, '默认服务暂时连不上，请稍后再试')
    }

    const out: Record<string, string> = { 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' }
    for (const h of PASS_RESPONSE) {
      const v = upstream.headers.get(h)
      if (v) out[h] = v
    }
    if (sub === '/models' && upstream.ok && c.models.length) {
      const list = (await upstream.json().catch(() => null)) as { data?: { id?: string }[] } | null
      const data = (list?.data ?? []).filter((m) => m.id && c.models.includes(m.id))
      res.writeHead(200, { ...out, 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ...list, object: 'list', data }))
      return true
    }
    res.writeHead(upstream.status, out)
    if (!upstream.body) {
      res.end()
      charge()
      return true
    }
    try {
      await pipeline(
        Readable.fromWeb(upstream.body as never),
        async function* (src: AsyncIterable<Buffer>) {
          for await (const chunk of src) {
            meter?.push(chunk)
            yield chunk
          }
        },
        res,
      )
    } catch {
      // Client went away or upstream broke mid-stream; nothing left to send.
    } finally {
      charge()
    }
    return true
  }
}

/** The `model` of a JSON or multipart request body, if any. */
export function modelOf(body: Buffer, contentType: string): string | null {
  if (contentType.includes('application/json')) {
    try {
      const v = JSON.parse(body.toString('utf8')) as { model?: unknown }
      return typeof v.model === 'string' ? v.model : null
    } catch {
      return null
    }
  }
  if (contentType.includes('multipart/form-data')) {
    const m = /name="model"\r\n(?:[^\r\n]*\r\n)*\r\n([^\r\n]*)\r\n/.exec(body.toString('latin1'))
    return m ? Buffer.from(m[1]!, 'latin1').toString('utf8') : null
  }
  return null
}

/** How many images a request asks for (`n`), 1 when unknown. */
function imagesIn(body: Buffer, contentType: string): number {
  let n = 1
  if (contentType.includes('application/json')) {
    try {
      n = Number((JSON.parse(body.toString('utf8')) as { n?: unknown }).n ?? 1)
    } catch {
      n = 1
    }
  } else if (contentType.includes('multipart/form-data')) {
    const m = /name="n"\r\n(?:[^\r\n]*\r\n)*\r\n(\d+)\r\n/.exec(body.toString('latin1'))
    n = m ? Number(m[1]) : 1
  }
  return Number.isInteger(n) && n >= 1 ? Math.min(n, 10) : 1
}

/** The request body with its `model` replaced (JSON or multipart). */
function withModel(body: Buffer, contentType: string, model: string): Buffer {
  if (contentType.includes('application/json')) {
    try {
      const v = JSON.parse(body.toString('utf8')) as Record<string, unknown>
      return Buffer.from(JSON.stringify({ ...v, model }))
    } catch {
      return body
    }
  }
  if (contentType.includes('multipart/form-data')) {
    const text = body.toString('latin1')
    const re = /(name="model"\r\n(?:[^\r\n]*\r\n)*\r\n)[^\r\n]*(\r\n)/
    return Buffer.from(
      text.replace(
        re,
        (_m, a: string, b: string) => `${a}${Buffer.from(model, 'utf8').toString('latin1')}${b}`,
      ),
      'latin1',
    )
  }
  return body
}
