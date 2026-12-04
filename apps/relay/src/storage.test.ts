import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ACCOUNT_DEFAULTS } from './account-settings'
import { createStorage, S3Storage, testS3 } from './storage'

describe('S3 storage', () => {
  const cfg = {
    endpoint: 'https://acct.r2.cloudflarestorage.com',
    bucket: 'media',
    accessKeyId: 'AKID',
    secretAccessKey: 'secret',
  }

  it('signs path-style requests with SigV4', () => {
    const s3 = new S3Storage(cfg, fetch, () => new Date('2026-12-02T10:20:30.000Z'))
    const { url, headers } = s3.sign('PUT', '1/a b.png', new Uint8Array([1]), 'image/png')
    expect(url).toBe('https://acct.r2.cloudflarestorage.com/media/1/a%20b.png')
    expect(headers['x-amz-date']).toBe('20261202T102030Z')
    expect(headers.authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKID\/20261202\/auto\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
    )
    // Deterministic, and sensitive to the secret.
    const again = new S3Storage(cfg, fetch, () => new Date('2026-12-02T10:20:30.000Z'))
    expect(
      again.sign('PUT', '1/a b.png', new Uint8Array([1]), 'image/png').headers.authorization,
    ).toBe(headers.authorization)
    const other = new S3Storage(
      { ...cfg, secretAccessKey: 'x' },
      fetch,
      () => new Date('2026-12-02T10:20:30.000Z'),
    )
    expect(
      other.sign('PUT', '1/a b.png', new Uint8Array([1]), 'image/png').headers.authorization,
    ).not.toBe(headers.authorization)
  })

  it('puts, gets and deletes through fetch', async () => {
    const calls: string[] = []
    const store = new Map<string, Buffer>()
    const fake = (async (input: string, init: RequestInit) => {
      calls.push(`${init.method} ${input}`)
      if (init.method === 'PUT') store.set(input, Buffer.from(init.body as Uint8Array))
      if (init.method === 'DELETE') store.delete(input)
      const body = store.get(input)
      return init.method === 'GET'
        ? body
          ? new Response(new Uint8Array(body))
          : new Response('', { status: 404 })
        : new Response('', { status: 200 })
    }) as unknown as typeof fetch
    const s3 = new S3Storage(cfg, fake)
    await s3.put('k.png', new Uint8Array([9, 8]), 'image/png')
    expect([...(await s3.get('k.png'))]).toEqual([9, 8])
    await s3.delete('k.png')
    await expect(s3.get('k.png')).rejects.toThrow(/404/)
    expect(calls[0]).toBe('PUT https://acct.r2.cloudflarestorage.com/media/k.png')
  })
})

describe('storage selection', () => {
  it('keeps files readable after the setting changes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-media-'))
    try {
      let media = { ...ACCOUNT_DEFAULTS.media }
      const files = createStorage(dir, () => media)
      const ref = await files.put('1/a.png', new Uint8Array([1, 2, 3]), 'image/png')
      expect(ref).toBe('local:1/a.png')
      // Switched to R2 without credentials: new files fail, old ones still read.
      media = { ...media, driver: 'r2' }
      await expect(files.put('1/b.png', new Uint8Array([1]), 'image/png')).rejects.toThrow(/R2/)
      expect([...(await files.get(ref))]).toEqual([1, 2, 3])
      await files.delete(ref)
      await expect(files.get(ref)).rejects.toThrow()
      // Keys cannot climb out of the folder.
      await expect(files.get('local:../secret')).rejects.toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('R2 connection test', () => {
  const cfg = {
    endpoint: 'https://acct.r2.cloudflarestorage.com',
    bucket: 'media',
    accessKeyId: 'AKID',
    secretAccessKey: 'secret',
  }

  it('writes, reads back and deletes a test file', async () => {
    const store = new Map<string, Buffer>()
    const methods: string[] = []
    const fake = (async (input: string, init: RequestInit) => {
      methods.push(init.method!)
      if (init.method === 'PUT') store.set(input, Buffer.from(init.body as Uint8Array))
      if (init.method === 'DELETE') store.delete(input)
      if (init.method === 'GET') {
        const b = store.get(input)
        return b ? new Response(new Uint8Array(b)) : new Response('', { status: 404 })
      }
      return new Response('', { status: 200 })
    }) as unknown as typeof fetch
    const r = await testS3(cfg, fake)
    expect(r.ok).toBe(true)
    expect(methods).toEqual(['PUT', 'GET', 'DELETE'])
    expect(store.size).toBe(0)
  })

  it('stops after a failed write and explains 403', async () => {
    const fake = (async () => new Response('', { status: 403 })) as unknown as typeof fetch
    const r = await testS3(cfg, fake)
    expect(r.ok).toBe(false)
    expect(r.steps).toHaveLength(1)
    expect(r.steps[0]!.error).toMatch(/权限/)
  })

  it('reports a read-only token', async () => {
    const fake = (async (_: string, init: RequestInit) =>
      new Response('', { status: init.method === 'PUT' ? 200 : 403 })) as unknown as typeof fetch
    const r = await testS3(cfg, fake)
    expect(r.ok).toBe(false)
    expect(r.steps.map((s) => s.ok)).toEqual([true, false, false])
  })
})

describe('SigV4 canonical request', () => {
  it('puts the canonical headers in one block, one blank line before the signed list', () => {
    const s3 = new S3Storage(
      { endpoint: 'https://acct.r2.cloudflarestorage.com', bucket: 'media', accessKeyId: 'AKID', secretAccessKey: 'secret' },
      fetch,
      () => new Date('2026-12-02T10:20:30.000Z'),
    )
    const { canonical } = s3.sign('GET', '1/a.png', '')
    const empty = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    expect(canonical).toBe(
      [
        'GET',
        '/media/1/a.png',
        '',
        'host:acct.r2.cloudflarestorage.com',
        `x-amz-content-sha256:${empty}`,
        'x-amz-date:20261202T102030Z',
        '',
        'host;x-amz-content-sha256;x-amz-date',
        empty,
      ].join('\n'),
    )
  })

  it('shows the S3 error code', async () => {
    const fake = (async () =>
      new Response('<?xml version="1.0"?><Error><Code>SignatureDoesNotMatch</Code></Error>', {
        status: 403,
      })) as unknown as typeof fetch
    const r = await testS3(
      { endpoint: 'https://acct.r2.cloudflarestorage.com', bucket: 'media', accessKeyId: 'AKID', secretAccessKey: 'secret' },
      fake,
    )
    expect(r.steps[0]!.error).toMatch(/403 SignatureDoesNotMatch.*Secret/)
  })
})
