import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createIdentity,
  RelayClient,
  type IncomingMessage,
  type RelayStatus,
} from '@aitech/protocol'
import { afterEach, describe, expect, it } from 'vitest'
import type { RelayConfig } from './config'
import { startRelay, type RelayServer } from './server'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

async function relay(
  overrides: Partial<RelayConfig> = {},
  fetchImpl?: typeof fetch,
  log: (...a: unknown[]) => void = () => {},
): Promise<RelayServer> {
  const dataDir = overrides.dataDir ?? mkdtempSync(join(tmpdir(), 'relay-'))
  const r = await startRelay(
    {
      port: 0,
      host: '127.0.0.1',
      auth: 'open',
      allowedUpstreams: [],
      dataDir,
      vapidSubject: 'mailto:test@example.com',
      maxConnectionsPerIp: 20,
      messageRate: 50,
      ...overrides,
    },
    { fetch: fetchImpl, log },
  )
  cleanups.push(
    () => rmSync(dataDir, { recursive: true, force: true }),
    () => r.close(),
  )
  return r
}

function client(
  url: string,
  opts: {
    auth?: RelayConfig['authToken'] extends never ? never : Record<string, string>
    kind?: 'desktop' | 'mobile'
  } = {},
) {
  const identity = createIdentity()
  const inbox: IncomingMessage[] = []
  const statuses: RelayStatus[] = []
  const c = new RelayClient({
    url,
    identity,
    kind: opts.kind ?? 'mobile',
    auth: opts.auth,
    onMessage: (m) => inbox.push(m),
    onStatus: (s) => statuses.push(s),
  })
  c.connect()
  cleanups.push(() => c.close())
  return { c, identity, inbox, statuses }
}

const until = async (cond: () => boolean, ms = 3000) => {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timeout')
    await new Promise((r) => setTimeout(r, 10))
  }
}

describe('relay', () => {
  it('serves /info', async () => {
    const r = await relay()
    const info = await (await fetch(`${r.url}/info`)).json()
    expect(info).toMatchObject({
      name: 'aitech-relay',
      auth: 'open',
      vapidPublicKey: expect.any(String),
    })
  })

  it('logs in, forwards encrypted messages, reports presence and offline peers', async () => {
    const r = await relay()
    const a = client(r.url, { kind: 'desktop' })
    const b = client(r.url)
    await until(() => a.c.state === 'online' && b.c.state === 'online')

    await a.c.send(b.identity.publicKey, { type: 'event', name: 'hello', data: { x: 1 } })
    await until(() => b.inbox.length === 1)
    expect(b.inbox[0]).toMatchObject({
      from: a.identity.deviceId,
      body: { type: 'event', name: 'hello', data: { x: 1 } },
    })

    expect(await a.c.presence([b.identity.deviceId, 'nobody'])).toEqual({
      [b.identity.deviceId]: true,
      nobody: false,
    })
    await expect(a.c.send(createIdentity().publicKey, { type: 'unpaired' })).rejects.toMatchObject({
      code: 'offline',
    })
  })

  it('lets a phone find a desktop by its typed pairing code', async () => {
    const r = await relay()
    const desk = client(r.url, { kind: 'desktop' })
    const phone = client(r.url)
    await until(() => desk.c.state === 'online' && phone.c.state === 'online')

    await expect(phone.c.offerPairing('ABCD-EFGH', 'x', Date.now() + 60_000)).rejects.toMatchObject(
      { code: 'bad_frame' },
    )
    await desk.c.offerPairing('ABCD-EFGH', 'My Mac', Date.now() + 60_000)
    expect(await phone.c.lookupPairing(' abcd efgh ')).toMatchObject({
      deviceId: desk.identity.deviceId,
      name: 'My Mac',
    })

    // A new code replaces the old one.
    await desk.c.offerPairing('JKLM-NPQR', 'My Mac', Date.now() + 60_000)
    await expect(phone.c.lookupPairing('ABCD-EFGH')).rejects.toMatchObject({ code: 'not_found' })

    // Guessing is rate-limited per address.
    for (let i = 0; i < 8; i++) await phone.c.lookupPairing('ZZZZ-ZZZZ').catch(() => {})
    await expect(phone.c.lookupPairing('JKLM-NPQR')).rejects.toMatchObject({
      code: 'rate_limited',
    })
  })

  it('token mode rejects clients without the token', async () => {
    const r = await relay({ auth: 'token', authToken: 'secret' })
    const bad = client(r.url, { auth: { token: 'nope' } })
    const good = client(r.url, { auth: { token: 'secret' } })
    await until(() => bad.c.state === 'unauthorized' && good.c.state === 'online')
  })

  it('upstream mode verifies keys against an allowed base URL', async () => {
    const calls: string[] = []
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls.push(String(url))
      const auth = new Headers(init?.headers).get('authorization')
      return new Response('{}', { status: auth === 'Bearer sk-good' ? 200 : 401 })
    }) as typeof fetch
    const r = await relay(
      { auth: 'upstream', allowedUpstreams: ['https://api.example.com'] },
      fakeFetch,
    )
    const ok = client(r.url, {
      auth: { baseUrl: 'https://api.example.com/v1/', apiKey: 'sk-good' },
    })
    const badKey = client(r.url, { auth: { baseUrl: 'https://api.example.com', apiKey: 'sk-bad' } })
    const otherHost = client(r.url, {
      auth: { baseUrl: 'https://evil.example.com', apiKey: 'sk-good' },
    })
    await until(
      () =>
        ok.c.state === 'online' &&
        badKey.c.state === 'unauthorized' &&
        otherHost.c.state === 'unauthorized',
    )
    expect(calls.every((u) => u === 'https://api.example.com/v1/models')).toBe(true)
  })

  it('drops a forged sender (relay cannot impersonate a device)', async () => {
    const r = await relay()
    const a = client(r.url)
    const b = client(r.url)
    await until(() => a.c.state === 'online' && b.c.state === 'online')
    // Sealed for a different recipient: b must not accept it.
    const eve = createIdentity()
    const { sharedKey, seal } = await import('@aitech/protocol')
    const payload = seal(
      sharedKey(eve, b.identity.publicKey),
      JSON.stringify({ v: 1, id: 'x', ts: Date.now(), body: { type: 'unpaired' } }),
      `${a.identity.deviceId}>${b.identity.deviceId}`,
    )
    // Inject as if from a: decryption with a's key fails, so it's dropped.
    ;(a.c as unknown as { raw: (f: unknown) => void }).raw({
      t: 'send',
      id: 'f1',
      to: b.identity.deviceId,
      payload,
    })
    await new Promise((res) => setTimeout(res, 200))
    expect(b.inbox).toHaveLength(0)
  })
})

describe('relay admin', () => {
  const USER = 'admin'
  const PASS = 'correct horse'

  /** A relay with its admin account set up; `call` uses the admin session. */
  async function adminRelay(overrides: Partial<RelayConfig> = {}, fetchImpl?: typeof fetch) {
    const logs: string[] = []
    const r = await relay(overrides, fetchImpl, (...a) => logs.push(a.join(' ')))
    const raw = (method: string, path: string, body?: unknown, session = '') =>
      fetch(`${r.url}/admin/api${path}`, {
        method,
        headers: { Authorization: `Bearer ${session}`, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      })
    let session = ''
    const status = (await (await raw('GET', '/status')).json()) as { setup: boolean }
    if (status.setup) {
      const code = /setup code (\w+)/.exec(logs.join('\n'))![1]
      const res = await raw('POST', '/setup', { code, username: USER, password: PASS })
      session = ((await res.json()) as { session: string }).session
    } else {
      const res = await raw('POST', '/login', { username: USER, password: PASS })
      session = ((await res.json()) as { session: string }).session
    }
    const call = (method: string, path: string, body?: unknown) => raw(method, path, body, session)
    return { r, raw, call, logs }
  }

  it('creates the admin account only with the setup code from the log', async () => {
    const logs: string[] = []
    const r = await relay({}, undefined, (...a) => logs.push(a.join(' ')))
    const post = (path: string, body: unknown) =>
      fetch(`${r.url}/admin/api${path}`, { method: 'POST', body: JSON.stringify(body) })

    const page = await fetch(`${r.url}/admin`)
    expect(page.status).toBe(200)
    expect(page.headers.get('access-control-allow-origin')).toBeNull()
    expect(await page.text()).toContain('AnyDot 管理后台')

    expect(await (await fetch(`${r.url}/admin/api/status`)).json()).toEqual({
      setup: true,
      accessLogin: false,
    })
    expect(
      (await post('/setup', { code: 'WRONG123', username: USER, password: PASS })).status,
    ).toBe(403)
    const code = /setup code (\w+)/.exec(logs.join('\n'))![1]
    expect((await post('/setup', { code, username: USER, password: 'short' })).status).toBe(400)
    expect((await post('/setup', { code, username: USER, password: PASS })).status).toBe(200)
    // Only once.
    expect((await post('/setup', { code, username: 'eve', password: PASS })).status).toBe(409)

    expect((await post('/login', { username: USER, password: 'nope-nope' })).status).toBe(401)
    expect((await post('/login', { username: USER, password: PASS })).status).toBe(200)
    expect((await fetch(`${r.url}/admin/api/state`)).status).toBe(401)
  })

  it('locks out an address after repeated wrong passwords', async () => {
    const { r, raw } = await adminRelay()
    for (let i = 0; i < 10; i++) await raw('POST', '/login', { username: USER, password: `x${i}` })
    expect((await raw('POST', '/login', { username: USER, password: PASS })).status).toBe(429)
    expect(r.access.hasAdmin).toBe(true)
  })

  it('changing the password ends other sessions', async () => {
    const { raw, call } = await adminRelay()
    const other = (
      (await (await raw('POST', '/login', { username: USER, password: PASS })).json()) as {
        session: string
      }
    ).session
    expect(
      (await call('PUT', '/account', { current: 'wrong-pass', password: 'new password' })).status,
    ).toBe(403)
    const res = await call('PUT', '/account', { current: PASS, password: 'new password' })
    expect(res.status).toBe(200)
    expect((await raw('GET', '/state', undefined, other)).status).toBe(401)
    expect((await raw('POST', '/login', { username: USER, password: 'new password' })).status).toBe(
      200,
    )
  })

  it('switches open to token-only, admits created tokens and kicks revoked ones', async () => {
    const { r, call } = await adminRelay()
    const anyone = client(r.url)
    await until(() => anyone.c.state === 'online')

    // No token yet: switching would lock everyone out.
    expect((await call('PUT', '/mode', { mode: 'token' })).status).toBe(400)

    const created = (await (await call('POST', '/tokens', { name: '小王' })).json()) as {
      token: string
      id: string
    }
    expect(created.token).toMatch(/^adr_/)
    const state = await (await call('PUT', '/mode', { mode: 'token' })).json()
    expect(state).toMatchObject({ mode: 'token', tokens: [{ name: '小王', connections: 0 }] })
    expect(JSON.stringify(state)).not.toContain(created.token)

    // The open-mode client is dropped and the relay now advertises token auth.
    await until(() => anyone.c.state === 'unauthorized')
    expect(await (await fetch(`${r.url}/info`)).json()).toMatchObject({ auth: 'token' })

    const holder = client(r.url, { auth: { token: created.token } })
    const stranger = client(r.url, { auth: { token: 'adr_guess' } })
    await until(() => holder.c.state === 'online' && stranger.c.state === 'unauthorized')
    const after = await (await call('GET', '/state')).json()
    expect(after).toMatchObject({ tokens: [{ connections: 1 }], online: { mobiles: 1 } })

    expect((await call('DELETE', `/tokens/${created.id}`)).status).toBe(200)
    await until(() => holder.c.state === 'unauthorized')

    // Back to open: anyone gets in again.
    await call('PUT', '/mode', { mode: 'open' })
    const later = client(r.url)
    await until(() => later.c.state === 'online')
  })

  it('configures upstream mode and limits from the admin page', async () => {
    const fakeFetch = (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch
    const logs: string[] = []
    const r = await relay({}, fakeFetch, (...a) => logs.push(a.join(' ')))
    const code = /setup code (\w+)/.exec(logs.join('\n'))![1]
    const login = await fetch(`${r.url}/admin/api/setup`, {
      method: 'POST',
      body: JSON.stringify({ code, username: USER, password: PASS }),
    })
    const { session } = (await login.json()) as { session: string }
    const call = (method: string, path: string, body?: unknown) =>
      fetch(`${r.url}/admin/api${path}`, {
        method,
        headers: { Authorization: `Bearer ${session}` },
        body: JSON.stringify(body),
      })

    expect((await call('PUT', '/mode', { mode: 'upstream' })).status).toBe(400)
    expect((await call('PUT', '/upstreams', { upstreams: ['ftp://x'] })).status).toBe(400)
    const saved = await (
      await call('PUT', '/upstreams', { upstreams: ['https://api.example.com/'] })
    ).json()
    expect(saved).toMatchObject({ upstreams: ['https://api.example.com/v1'] })
    expect((await call('PUT', '/mode', { mode: 'upstream' })).status).toBe(200)

    const user = client(r.url, { auth: { baseUrl: 'https://api.example.com', apiKey: 'sk-1' } })
    await until(() => user.c.state === 'online')
    // Dropping its provider from the list disconnects it.
    expect((await call('PUT', '/upstreams', { upstreams: [] })).status).toBe(400)
    await call('PUT', '/upstreams', { upstreams: ['https://other.example.com'] })
    await until(() => user.c.state === 'unauthorized')

    expect((await call('PUT', '/limits', { messageRate: 0 })).status).toBe(400)
    const limited = await (await call('PUT', '/limits', { maxConnectionsPerIp: 1 })).json()
    expect(limited).toMatchObject({ limits: { maxConnectionsPerIp: 1, messageRate: 50 } })
  })

  it('keeps the AUTH_TOKEN env token and remembers settings across restarts', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'relay-'))
    cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }))
    const first = await adminRelay({ dataDir, auth: 'token', authToken: 'env-secret' })
    expect(await (await first.call('GET', '/state')).json()).toMatchObject({
      mode: 'token',
      hasEnvToken: true,
    })
    expect((await first.call('DELETE', '/tokens/env')).status).toBe(400)
    const envClient = client(first.r.url, { auth: { token: 'env-secret' } })
    await until(() => envClient.c.state === 'online')

    await first.call('PUT', '/mode', { mode: 'open' })
    await first.r.close()

    // Same data dir: no new setup code, same account, saved mode wins over AUTH_MODE.
    const second = await adminRelay({ dataDir, auth: 'token', authToken: 'env-secret' })
    expect(second.logs.join()).not.toContain('setup code')
    expect((await second.call('GET', '/state')).status).toBe(200)
    expect(await (await fetch(`${second.r.url}/info`)).json()).toMatchObject({ auth: 'open' })
  })
  it('takes feedback from anyone and lists it only for the admin', async () => {
    const { r, raw, call } = await adminRelay({ auth: 'token', authToken: 'env-secret' })
    const send = (body: unknown) =>
      fetch(`${r.url}/feedback`, { method: 'POST', body: JSON.stringify(body) })

    expect((await send({ message: '  ' })).status).toBe(400)
    // Token mode only guards connections: feedback stays open.
    expect(
      (await send({ message: '导出失败', contact: 'a@b.c', version: '0.2.0', platform: 'darwin' }))
        .status,
    ).toBe(200)
    expect((await raw('GET', '/feedback')).status).toBe(401)

    const { items } = (await (await call('GET', '/feedback')).json()) as {
      items: { id: string; message: string; contact: string }[]
    }
    expect(items).toMatchObject([{ message: '导出失败', contact: 'a@b.c' }])
    expect(await (await call('DELETE', `/feedback/${items[0]!.id}`)).json()).toEqual({ items: [] })

    for (let i = 0; i < 4; i++) await send({ message: `m${i}` })
    expect((await send({ message: 'one too many' })).status).toBe(429)
  })

  it('proxies the web default provider with the server-side key and per-IP limits', async () => {
    const seen: { url: string; auth: string | null; xKey: string | null; body: string }[] = []
    const upstream: typeof fetch = async (input, init) => {
      const h = new Headers(init?.headers)
      seen.push({
        url: String(input),
        auth: h.get('authorization'),
        xKey: h.get('x-api-key'),
        body: init?.body ? Buffer.from(init.body as Uint8Array).toString() : '',
      })
      if (String(input).endsWith('/models'))
        return Response.json({ object: 'list', data: [{ id: 'cheap' }, { id: 'pricey' }] })
      return new Response('data: {"ok":true}\n\ndata: [DONE]\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      })
    }
    const { r, call } = await adminRelay({ publicUrl: 'https://anydot.app/ctl' }, upstream)
    // Anonymous use (per-IP limits, codes as keys) is what these tests cover.
    await call('PUT', '/account-settings', { auth: { requireLogin: false } })
    // What a browser on the web app adds by itself.
    const web = { Origin: 'https://anydot.app' }
    const llm = (path: string, init?: RequestInit) =>
      fetch(`${r.url}/llm/v1${path}`, { ...init, headers: { ...web, ...init?.headers } })
    const chat = (model: string, headers: Record<string, string> = {}) =>
      llm('/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer anydot-default',
          ...headers,
        },
        body: JSON.stringify({ model, stream: true }),
      })

    // Off until the admin turns it on.
    expect((await llm('/models')).status).toBe(503)
    expect((await call('PUT', '/default-llm', { enabled: true })).status).toBe(400)
    const saved = await call('PUT', '/default-llm', {
      enabled: true,
      baseUrl: 'https://gw.example.com',
      apiKey: 'sk-server-secret-1234',
      models: 'cheap',
      perMinute: 2,
      perDay: 100,
    })
    const state = (await saved.json()) as { defaultLlm: Record<string, unknown> }
    expect(state.defaultLlm).toMatchObject({ baseUrl: 'https://gw.example.com/v1', hasKey: true })
    expect(JSON.stringify(state)).not.toContain('sk-server-secret-1234')

    // The model list is cut to the allowed models.
    const models = (await (await llm('/models')).json()) as { data: { id: string }[] }
    expect(models.data.map((m) => m.id)).toEqual(['cheap'])

    const ok = await chat('cheap', { 'x-api-key': 'anydot-default', 'X-Forwarded-For': '1.2.3.4' })
    expect(ok.status).toBe(200)
    expect(ok.headers.get('content-type')).toBe('text/event-stream')
    expect(await ok.text()).toContain('[DONE]')
    const last = seen.at(-1)!
    expect(last).toMatchObject({
      url: 'https://gw.example.com/v1/chat/completions',
      auth: 'Bearer sk-server-secret-1234',
      xKey: 'sk-server-secret-1234',
    })
    // The output cap (default 15000) is written into the forwarded request.
    expect(JSON.parse(last.body)).toEqual({ model: 'cheap', stream: true, max_tokens: 15_000 })

    expect((await chat('pricey')).status).toBe(403)
    expect((await llm('/files')).status).toBe(404)
    // 1.2.3.4 above was another address: this one still has both of its 2 per minute.
    expect((await chat('cheap')).status).toBe(200)
    expect((await chat('cheap')).status).toBe(200)
    expect((await chat('cheap')).status).toBe(429)

    // An empty key in the form keeps the saved one.
    await call('PUT', '/default-llm', { apiKey: '', perMinute: 100, perDay: 3 })
    expect((await chat('cheap')).status).toBe(200)
    const over = await chat('cheap')
    expect(over.status).toBe(429)
    expect(((await over.json()) as { error: { message: string } }).error.message).toContain('额度')

    // Desktop and scripts (no browser headers, or another site) only when allowed.
    const bare = () => fetch(`${r.url}/llm/v1/models`)
    const elsewhere = () =>
      fetch(`${r.url}/llm/v1/models`, { headers: { Origin: 'https://evil.example' } })
    expect((await bare()).status).toBe(403)
    expect((await elsewhere()).status).toBe(403)
    const sameOrigin = await fetch(`${r.url}/llm/v1/models`, {
      headers: { 'Sec-Fetch-Site': 'same-origin' },
    })
    expect(sameOrigin.status).toBe(200)
    const desktopOn = await call('PUT', '/default-llm', { allowDesktop: true })
    expect(
      ((await desktopOn.json()) as { defaultLlm: { allowDesktop: boolean } }).defaultLlm,
    ).toMatchObject({ allowDesktop: true })
    expect((await bare()).status).toBe(200)

    // Input over the limit is refused before it reaches the upstream.
    await call('PUT', '/default-llm', { perDay: 1000, maxInputTokens: 10, maxOutputTokens: 300 })
    const calls = seen.length
    const long = await llm('/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'cheap',
        messages: [{ role: 'user', content: '一二三四五六七八九十十一' }],
      }),
    })
    expect(long.status).toBe(400)
    expect(((await long.json()) as { error: { message: string } }).error.message).toContain('新建')
    expect(seen.length).toBe(calls)
    const short = await llm('/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'cheap',
        max_tokens: 64_000,
        messages: [{ role: 'user', content: '嗨' }],
      }),
    })
    expect(short.status).toBe(200)
    expect(JSON.parse(seen.at(-1)!.body)).toMatchObject({ max_tokens: 300 })
  })

  it('lets redeem codes use the default provider and charges their tokens', async () => {
    const bodies: string[] = []
    const upstream: typeof fetch = async (input, init) => {
      bodies.push(init?.body ? Buffer.from(init.body as Uint8Array).toString() : '')
      if (String(input).endsWith('/models')) return Response.json({ data: [{ id: 'm' }] })
      return new Response(
        'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n' +
          'data: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":30}}\n\ndata: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      )
    }
    const { r, call } = await adminRelay({ publicUrl: 'https://anydot.app/ctl' }, upstream)
    // Anonymous use (per-IP limits, codes as keys) is what these tests cover.
    await call('PUT', '/account-settings', { auth: { requireLogin: false } })
    await call('PUT', '/default-llm', {
      enabled: true,
      baseUrl: 'https://gw.example.com',
      apiKey: 'sk-server',
      perDay: 1,
      requireCode: true,
    })
    const web = { Origin: 'https://anydot.app', 'Content-Type': 'application/json' }
    const chat = (key: string) =>
      fetch(`${r.url}/llm/v1/chat/completions`, {
        method: 'POST',
        headers: { ...web, Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model: 'm', stream: true }),
      })
    const redeem = (code: string) =>
      fetch(`${r.url}/llm/redeem`, { method: 'POST', headers: web, body: JSON.stringify({ code }) })

    // Without a code, generation is refused once the admin requires one; the model list still answers.
    expect((await chat('anydot-default')).status).toBe(402)
    expect((await fetch(`${r.url}/llm/v1/models`, { headers: web })).status).toBe(200)

    const made = (await (
      await call('POST', '/redeem-codes', { quota: 200, label: '小王' })
    ).json()) as {
      created: string[]
    }
    const code = made.created[0]!
    expect(code).toMatch(/^[A-Z2-9]{16}$/)
    expect((await redeem('NOPE')).status).toBe(401)
    // Dashes, spaces and case don't matter.
    const dashed = code.toLowerCase().replace(/(.{4})(?=.)/g, '$1-')
    expect(await (await redeem(dashed)).json()).toEqual({
      code,
      quota: 200,
      used: 0,
      remaining: 200,
      enabled: true,
    })

    // Usage comes from the stream; streamed chat completions are asked to report it.
    // Code requests skip the per-IP daily count (perDay is 1 here).
    expect(await (await chat(code)).text()).toContain('[DONE]')
    expect(JSON.parse(bodies.at(-1)!)).toMatchObject({ stream_options: { include_usage: true } })
    expect(await (await redeem(code)).json()).toMatchObject({ used: 150, remaining: 50 })
    expect((await chat(code)).status).toBe(200)
    // Over quota now (300 of 200): refused without retrying (402).
    const spent = await chat(code)
    expect(spent.status).toBe(402)
    expect(((await spent.json()) as { error: { message: string } }).error.message).toContain('用完')
    expect((await chat('WRONGCODE')).status).toBe(401)

    // The admin can raise the quota, disable and delete.
    await call('PUT', `/redeem-codes/${code}`, { quota: 1000 })
    expect((await chat(code)).status).toBe(200)
    await call('PUT', `/redeem-codes/${code}`, { enabled: false })
    expect((await chat(code)).status).toBe(403)
    const list = (await (await call('GET', '/redeem-codes')).json()) as {
      items: { code: string; used: number; requests: number; label: string; redeemedAt: number }[]
    }
    expect(list.items[0]).toMatchObject({ code, used: 450, requests: 3, label: '小王' })
    expect(list.items[0]!.redeemedAt).toBeGreaterThan(0)
    await call('PUT', `/redeem-codes/${code}`, { enabled: true, resetUsage: true })
    expect(await (await redeem(code)).json()).toMatchObject({ used: 0, enabled: true })
    expect((await call('DELETE', `/redeem-codes/${code}`)).status).toBe(200)
    expect((await chat(code)).status).toBe(401)
  })
})
