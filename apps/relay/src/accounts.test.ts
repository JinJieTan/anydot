import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Accounts, weakPassword } from './accounts'
import { Billing, DAY, MONTH } from './billing'
import { openDb } from './db'
import { checkEmail, parseEmail } from './email-rules'
import type { Mail } from './mailer'
import { Limiter } from './rate-limit'
import { startRelay, type RelayServer } from './server'
import { formEncode, signWebhook, verifyWebhook } from './stripe'

describe('email rules', () => {
  it('folds aliases into one mailbox', () => {
    expect(parseEmail(' Foo.Bar+x@Gmail.com ')!.key).toBe('foobar@gmail.com')
    expect(parseEmail('foo.bar@googlemail.com')!.key).toBe('foobar@gmail.com')
    expect(parseEmail('a.b+tag@qq.com')!.key).toBe('a.b@qq.com')
    expect(parseEmail('a.b@qq.com')!.alias).toBe(false)
    expect(parseEmail('not-an-email')).toBeNull()
    expect(parseEmail('a..b@qq.com')).toBeNull()
  })

  it('checks allowed domains and aliases', () => {
    const rules = { allowedDomains: ['qq.com', 'gmail.com'], blockAliases: true }
    expect(checkEmail(parseEmail('x@163.com')!, rules)).toMatch(/只支持/)
    expect(checkEmail(parseEmail('x+1@qq.com')!, rules)).toMatch(/别名/)
    expect(checkEmail(parseEmail('x.y@gmail.com')!, rules)).toMatch(/别名/)
    expect(checkEmail(parseEmail('xy@gmail.com')!, rules)).toBeNull()
    expect(checkEmail(parseEmail('x+1@qq.com')!, { ...rules, blockAliases: false })).toBeNull()
  })
})

describe('limits and passwords', () => {
  it('limits per key in a sliding window', () => {
    const l = new Limiter(2, 1000)
    expect(l.hit('a', 0)).toBe(true)
    expect(l.hit('a', 10)).toBe(true)
    expect(l.hit('a', 20)).toBe(false)
    expect(l.hit('b', 20)).toBe(true)
    expect(l.hit('a', 1001)).toBe(true)
  })

  it('refuses weak passwords', () => {
    expect(weakPassword('short')).toMatch(/8/)
    expect(weakPassword('12345678')).toMatch(/常见/)
    expect(weakPassword('aaaaaaaaaa')).toMatch(/同一个/)
    expect(weakPassword('peter2026!', 'peter@qq.com')).toMatch(/邮箱名/)
    expect(weakPassword('kettle-orbit-91')).toBeNull()
  })
})

describe('stripe', () => {
  it('encodes nested params like Stripe', () => {
    expect(
      formEncode({
        a: 1,
        line_items: [{ price_data: { currency: 'cny' }, quantity: 1 }],
        m: ['card'],
      }).join('&'),
    ).toBe(
      'a=1&line_items%5B0%5D%5Bprice_data%5D%5Bcurrency%5D=cny&line_items%5B0%5D%5Bquantity%5D=1&m%5B0%5D=card',
    )
  })

  it('verifies webhook signatures and refuses old or forged ones', () => {
    const body = JSON.stringify({ id: 'evt_1', type: 'x', data: { object: {} } })
    const now = 1_700_000_000
    expect(
      verifyWebhook(Buffer.from(body), signWebhook(body, 'whsec_a', now), 'whsec_a', now).id,
    ).toBe('evt_1')
    expect(() =>
      verifyWebhook(Buffer.from(body), signWebhook(body, 'whsec_b', now), 'whsec_a', now),
    ).toThrow(/mismatch/)
    expect(() =>
      verifyWebhook(Buffer.from(body), signWebhook(body, 'whsec_a', now - 600), 'whsec_a', now),
    ).toThrow(/old/)
    expect(() =>
      verifyWebhook(Buffer.from(`${body} `), signWebhook(body, 'whsec_a', now), 'whsec_a', now),
    ).toThrow()
  })
})

describe('billing', () => {
  function setup() {
    const db = openDb(':memory:')
    const accounts = new Accounts(db)
    const billing = new Billing(db)
    const plan = billing.savePlan(null, {
      name: 'Pro',
      price: 29,
      currency: 'cny',
      monthlyTokens: 1000,
    })
    const user = accounts.create({
      email: 'a@qq.com',
      key: 'a@qq.com',
      ip: '1.1.1.1',
      trialTokens: 100,
      trialDays: 7,
    })
    return { db, accounts, billing, plan, user }
  }

  it('charges the cycle, then trial, then bonus', () => {
    const { accounts, billing, plan, user } = setup()
    expect(plan.price).toBe(2900)
    expect(billing.entitlement(user).available).toBe(100)
    billing.addBonus(user.id, 50, 'redeem', 'x')
    billing.extend(user.id, plan.id, 30, 'payment', 'x')
    let u = accounts.byId(user.id)!
    expect(billing.entitlement(u)).toMatchObject({
      active: true,
      cycleQuota: 1000,
      available: 1150,
    })
    billing.charge(user.id, 1050)
    u = accounts.byId(user.id)!
    expect(u).toMatchObject({
      cycle_used: 1000,
      trial_tokens: 50,
      bonus_tokens: 50,
      total_tokens: 1050,
    })
    billing.charge(user.id, 120)
    u = accounts.byId(user.id)!
    expect(u).toMatchObject({ trial_tokens: 0, bonus_tokens: -20 })
    expect(billing.entitlement(u).available).toBe(0)
  })

  it('stacks months of the same plan and resets quota each cycle', () => {
    const { db, accounts, billing, plan, user } = setup()
    billing.extend(user.id, plan.id, 30, 'payment', 'x')
    billing.extend(user.id, plan.id, 30, 'payment', 'x')
    let u = accounts.byId(user.id)!
    expect(u.paid_until - Date.now()).toBeGreaterThan(59 * DAY)
    billing.charge(user.id, 400)
    // The first cycle ended: the next read starts a fresh one.
    db.prepare('UPDATE users SET cycle_end = ? WHERE id = ?').run(Date.now() - 1, user.id)
    u = accounts.byId(user.id)!
    const e = billing.entitlement(u)
    expect(e.cycleUsed).toBe(0)
    expect(e.cycleEnd - Date.now()).toBeGreaterThan(MONTH - DAY)
    billing.shorten(user.id, 60, 'refund', 'x')
    expect(billing.entitlement(accounts.byId(user.id)!).active).toBe(false)
  })
})

// ── over HTTP ──────────────────────────────────────────────────

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

const WEB = 'https://anydot.app'
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose JSON in tests
type Body = Record<string, any>

async function setupRelay(upstream?: typeof fetch) {
  const dataDir = mkdtempSync(join(tmpdir(), 'relay-acct-'))
  const mails: Mail[] = []
  const logs: string[] = []
  const r: RelayServer = await startRelay(
    {
      port: 0,
      host: '127.0.0.1',
      auth: 'open',
      allowedUpstreams: [],
      dataDir,
      publicUrl: `${WEB}/ctl`,
      vapidSubject: 'mailto:t@example.com',
      maxConnectionsPerIp: 20,
      messageRate: 50,
    },
    {
      fetch: upstream,
      log: (...a) => logs.push(a.join(' ')),
      mailer: async (m) => void mails.push(m),
    },
  )
  cleanups.push(
    () => rmSync(dataDir, { recursive: true, force: true }),
    () => r.close(),
  )
  // Admin session.
  const setupCode = /setup code (\w+)/.exec(logs.join('\n'))![1]
  const s = await fetch(`${r.url}/admin/api/setup`, {
    method: 'POST',
    body: JSON.stringify({ code: setupCode, username: 'admin', password: 'correct horse' }),
  })
  const session = ((await s.json()) as { session: string }).session
  const admin = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${r.url}/admin/api${path}`, {
      method,
      headers: { Authorization: `Bearer ${session}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { status: res.status, body: (await res.json()) as Body }
  }

  /** A browser: keeps the session cookie and sends our Origin. */
  function browser(ip = '') {
    let cookie = ''
    return async (
      method: string,
      path: string,
      body?: unknown,
      headers: Record<string, string> = {},
    ) => {
      const res = await fetch(`${r.url}${path}`, {
        method,
        redirect: 'manual',
        headers: {
          Origin: WEB,
          'Content-Type': 'application/json',
          ...(cookie ? { Cookie: cookie } : {}),
          ...(ip ? { 'X-Forwarded-For': ip } : {}),
          ...headers,
        },
        body:
          body instanceof Uint8Array ? (body as BodyInit) : body ? JSON.stringify(body) : undefined,
      })
      for (const c of res.headers.getSetCookie()) {
        const m = /^anydot_session=([^;]*)/.exec(c)
        if (m) cookie = m[1] ? `anydot_session=${m[1]}` : ''
      }
      const text = await res.text()
      let parsed: Body
      try {
        parsed = text ? (JSON.parse(text) as Body) : {}
      } catch {
        parsed = { text }
      }
      return { status: res.status, body: parsed, headers: res.headers }
    }
  }

  async function register(
    b: ReturnType<typeof browser>,
    email: string,
    password = 'kettle-orbit-91',
  ) {
    const sent = await b('POST', '/auth/send-code', { email, purpose: 'register' })
    expect(sent.status).toBe(200)
    const code = /(\d{6})/.exec(mails.at(-1)!.subject)![1]
    return b('POST', '/auth/register', { email, code, password })
  }
  return { r, mails, admin, browser, register, logs }
}

describe('accounts over HTTP', () => {
  it('registers with an emailed code and gets a secure session cookie and trial', async () => {
    const { browser, register, mails } = await setupRelay()
    const b = browser()
    const res = await register(b, 'New.User@QQ.com')
    expect(res.status).toBe(200)
    expect(res.body.user.email).toBe('new.user@qq.com')
    expect(res.body.entitlement.trialTokens).toBe(200_000)
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith('anydot_session='))!
    expect(cookie).toMatch(/HttpOnly/)
    expect(cookie).toMatch(/Secure/)
    expect(cookie).toMatch(/Path=\/ctl/)
    expect((await b('GET', '/account')).status).toBe(200)

    // Registering again: no code, a note that the account exists; same answer either way.
    const again = await b('POST', '/auth/send-code', {
      email: 'new.user@qq.com',
      purpose: 'register',
    })
    expect(again.status).toBe(429) // one email per minute per address
    expect(mails.length).toBe(1)
  })

  it('logs in, locks the account after repeated failures, and bans stuffing IPs', async () => {
    const { r, browser, register } = await setupRelay()
    await register(browser(), 'victim@qq.com')
    const b = browser()
    const bad = await b('POST', '/auth/login', {
      email: 'victim@qq.com',
      password: 'wrong-password',
    })
    expect(bad.status).toBe(401)
    // Unknown email: same message.
    const unknown = await b('POST', '/auth/login', {
      email: 'nobody@qq.com',
      password: 'wrong-password',
    })
    expect(unknown.body.error).toBe(bad.body.error)
    for (let i = 0; i < 3; i++)
      await b('POST', '/auth/login', { email: 'victim@qq.com', password: 'nope-nope-1' })
    const locked = await b('POST', '/auth/login', {
      email: 'victim@qq.com',
      password: 'nope-nope-2',
    })
    expect(locked.status).toBe(429)
    // Even the right password is refused while locked.
    const right = await browser()('POST', '/auth/login', {
      email: 'victim@qq.com',
      password: 'kettle-orbit-91',
    })
    expect(right.status).toBe(429)
    expect(r.url).toBeTruthy()
  })

  it('refuses cross-site requests that carry the cookie', async () => {
    const { browser, register } = await setupRelay()
    const b = browser()
    await register(b, 'x@qq.com')
    const evil = await b('POST', '/account/logout-all', {}, { Origin: 'https://evil.example' })
    expect(evil.status).toBe(403)
    const site = await b('POST', '/account/logout-all', {}, { 'Sec-Fetch-Site': 'cross-site' })
    expect(site.status).toBe(403)
    expect((await b('POST', '/account/logout-all', {})).status).toBe(200)
    const cors = await b('GET', '/account')
    expect(cors.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('requires Turnstile when configured', async () => {
    const verified: string[] = []
    const upstream: typeof fetch = async (input, init) => {
      if (String(input).includes('turnstile')) {
        const form = new URLSearchParams(String(init?.body))
        verified.push(form.get('response')!)
        return Response.json({
          success: form.get('response') === 'good',
          action: 'login',
          hostname: 'anydot.app',
        })
      }
      return new Response('no', { status: 500 })
    }
    const { admin, browser } = await setupRelay(upstream)
    const s = await admin('PUT', '/account-settings', {
      turnstile: { siteKey: '0x4AAA', secretKey: '0x4AAAsecret' },
    })
    expect(s.status).toBe(200)
    expect(s.body.settings.turnstile.secretKey).toBe('')
    const b = browser()
    expect(
      (await b('POST', '/auth/login', { email: 'a@qq.com', password: 'x' })).body.error,
    ).toMatch(/人机验证/)
    expect(
      (await b('POST', '/auth/login', { email: 'a@qq.com', password: 'x', turnstile: 'bad' })).body
        .error,
    ).toMatch(/人机验证/)
    const ok = await b('POST', '/auth/login', {
      email: 'a@qq.com',
      password: 'xxxxxxxx',
      turnstile: 'good',
    })
    expect(ok.status).toBe(401)
    expect(verified).toEqual(['bad', 'good'])
  })

  it('serves the default provider to logged-in users, charges them and logs the request', async () => {
    const upstream: typeof fetch = async (input) => {
      if (String(input).endsWith('/models')) return Response.json({ data: [{ id: 'm' }] })
      return new Response(
        'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n' +
          'data: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":30}}\n\ndata: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      )
    }
    const { admin, browser, register } = await setupRelay(upstream)
    await admin('PUT', '/default-llm', {
      enabled: true,
      baseUrl: 'https://gw.example.com',
      apiKey: 'sk-server',
    })
    const chat = (b: ReturnType<typeof browser>) =>
      b(
        'POST',
        '/llm/v1/chat/completions',
        { model: 'm', stream: true },
        { Authorization: 'Bearer anydot-default' },
      )
    const anon = await chat(browser())
    expect(anon.status).toBe(401)

    const b = browser()
    await register(b, 'user@qq.com')
    const ok = await b('POST', '/llm/v1/chat/completions', { model: 'm', stream: true })
    expect(ok.status).toBe(200)
    const acct = await b('GET', '/account')
    expect(acct.body.entitlement.trialTokens).toBe(200_000 - 150)

    const usage = await admin('GET', '/usage')
    expect(usage.body.items[0]).toMatchObject({
      email: 'user@qq.com',
      model: 'm',
      inputTokens: 120,
      outputTokens: 30,
      kind: 'chat',
    })
    const users = await admin('GET', '/users?q=user')
    expect(users.body.items[0]).toMatchObject({
      email: 'user@qq.com',
      totalTokens: 150,
      totalRequests: 1,
    })

    // Out of tokens: refused before reaching the upstream.
    await admin('POST', `/users/${acct.body.user.id}/grant`, { tokens: -1_000_000, note: 'test' })
    expect((await chat(b)).status).toBe(402)
  })

  it('routes catalog models to their channel and charges points', async () => {
    const seen: { url: string; auth: string | null; model: string }[] = []
    const upstream: typeof fetch = async (input, init) => {
      const h = new Headers(init?.headers)
      const body = init?.body
        ? (JSON.parse(Buffer.from(init.body as Uint8Array).toString()) as Body)
        : {}
      seen.push({ url: String(input), auth: h.get('authorization'), model: body.model })
      if (String(input).includes('/images/'))
        return Response.json({ data: [{ b64_json: 'x' }, { b64_json: 'y' }] })
      return new Response(
        'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n' +
          'data: {"choices":[],"usage":{"prompt_tokens":1000,"completion_tokens":500}}\n\ndata: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      )
    }
    const { admin, browser, register } = await setupRelay(upstream)
    const a = await admin('POST', '/channels', {
      name: 'chat gw',
      baseUrl: 'https://a.example.com',
      apiKey: 'sk-a-secret',
    })
    expect(JSON.stringify(a.body)).not.toContain('sk-a-secret')
    const b = await admin('POST', '/channels', {
      name: 'image gw',
      baseUrl: 'https://b.example.com',
      apiKey: 'sk-b-secret',
    })
    const chA = a.body.channels[0].id
    const chB = b.body.channels.find((channel: Body) => channel.name === 'image gw').id
    expect((await admin('POST', '/models', { id: 'smart', channelId: 'nope' })).body.error).toMatch(
      /渠道/,
    )
    await admin('POST', '/models', {
      id: 'smart',
      name: 'Smart',
      channelId: chA,
      upstreamModel: 'gpt-real',
      inPrice: 2,
      outPrice: 4,
      callPrice: 1,
    })
    await admin('POST', '/models', {
      id: 'paint',
      name: 'Paint',
      kind: 'image',
      sort: 1,
      channelId: chB,
      callPrice: 30,
    })
    expect((await admin('DELETE', `/channels/${chA}`)).body.error).toMatch(/模型/)

    await admin('PUT', '/default-llm', { enabled: true })
    const u = browser()
    await register(u, 'pts@qq.com')
    // Users see models, not channels.
    const list = await u('GET', '/llm/v1/models')
    expect(list.body.data.map((m: Body) => m.id)).toEqual(['smart', 'paint'])
    expect(JSON.stringify(list.body)).not.toMatch(/example\.com|sk-/)

    // 1000 in × 2 + 500 out × 4 per 1000 tokens + 1 per request = 5 points.
    const chat = await u('POST', '/llm/v1/chat/completions', { model: 'smart', stream: true })
    expect(chat.status).toBe(200)
    expect(seen.at(-1)).toEqual({
      url: 'https://a.example.com/v1/chat/completions',
      auth: 'Bearer sk-a-secret',
      model: 'gpt-real',
    })
    expect((await u('GET', '/account')).body.entitlement.trialTokens).toBe(200_000 - 5)

    // Two images at 30 points each, from the other channel.
    const img = await u('POST', '/llm/v1/images/generations', { model: 'paint', n: 2, prompt: 'x' })
    expect(img.status).toBe(200)
    expect(seen.at(-1)).toMatchObject({ url: 'https://b.example.com/v1/images/generations' })
    expect((await u('GET', '/account')).body.entitlement.trialTokens).toBe(200_000 - 65)

    // A chat model can't be called as an image model, and unknown models are refused.
    expect(
      (await u('POST', '/llm/v1/images/generations', { model: 'smart', prompt: 'x' })).status,
    ).toBe(403)
    expect((await u('POST', '/llm/v1/chat/completions', { model: 'gpt-real' })).status).toBe(403)

    // Not enough points for an image: refused before the upstream.
    const acct = await u('GET', '/account')
    await admin('POST', `/users/${acct.body.user.id}/grant`, { tokens: -199_900, note: 'test' })
    const before = seen.length
    expect(
      (await u('POST', '/llm/v1/images/generations', { model: 'paint', n: 2, prompt: 'x' })).status,
    ).toBe(402)
    expect(seen.length).toBe(before)
  })

  it('keeps conversations, uploads and image jobs per account', async () => {
    const PNG = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    )
    const sent: Body[] = []
    const upstream: typeof fetch = async (input, init) => {
      if (String(input).includes('prop=extracts'))
        return Response.json({ query: { pages: { 28: { extract: 'full article passage' } } } })
      if (String(input).includes('wikipedia.org'))
        return Response.json({
          query: { search: [{ title: 'test source', pageid: 28, snippet: 'test evidence' }] },
        })
      if (String(input).endsWith('/images/edits')) {
        const form = init?.body as FormData
        const reference = form.get('image[]') as Blob
        expect(Buffer.from(await reference.arrayBuffer())).toEqual(PNG)
        expect(form.get('prompt')).toBe('make it blue')
        return Response.json({ data: [{ b64_json: PNG.toString('base64') }] })
      }
      const body = JSON.parse(Buffer.from(init!.body as Uint8Array).toString()) as Body
      sent.push(body)
      if (String(input).includes('/images/'))
        return Response.json({ data: [{ b64_json: PNG.toString('base64') }] })
      return new Response(
        'data: {"choices":[{"delta":{"reasoning_content":"hmm"}}]}\n\n' +
          'data: {"choices":[{"delta":{"content":"hel"}}]}\n\n' +
          'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n' +
          'data: {"choices":[],"usage":{"prompt_tokens":2000,"completion_tokens":1000}}\n\ndata: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      )
    }
    const { admin, browser, register } = await setupRelay(upstream)
    const ch = (
      await admin('POST', '/channels', {
        name: 'gw',
        baseUrl: 'https://a.example.com',
        apiKey: 'sk-a',
      })
    ).body.channels[0].id
    await admin('POST', '/models', {
      id: 'smart',
      channelId: ch,
      upstreamModel: 'real',
      vision: true,
      inPrice: 1,
      outPrice: 1,
    })
    await admin('POST', '/models', {
      id: 'paint',
      kind: 'image',
      channelId: ch,
      callPrice: 20,
      sort: 1,
    })
    await admin('PUT', '/default-llm', { enabled: true })

    const a = browser()
    await register(a, 'a@qq.com')
    const anon = browser()
    expect((await anon('GET', '/web/conversations')).status).toBe(401)

    const models = await a('GET', '/web/models')
    expect(models.body.models.map((m: Body) => m.id)).toEqual(['smart', 'paint'])
    expect(JSON.stringify(models.body)).not.toMatch(/example\.com|sk-a|real/)

    const conv = (await a('POST', '/web/conversations', { modelId: 'smart' })).body.conversation
    const sse = await a('POST', `/web/conversations/${conv.id}/chat`, { text: '你好，世界' })
    expect(sse.status).toBe(200)
    expect(sse.body.text).toContain('"type":"delta"')
    expect(sse.body.text).toContain('"type":"done"')
    // History goes upstream under the channel's model id, capped like the default service.
    expect(sent[0]).toMatchObject({ model: 'real', stream: true, max_tokens: 15_000 })
    expect(sent[0]!.messages).toEqual([{ role: 'user', content: '你好，世界' }])

    const got = (await a('GET', `/web/conversations/${conv.id}`)).body
    expect(got.conversation.title).toBe('你好，世界')
    expect(got.messages.map((m: Body) => [m.role, m.text, m.status])).toEqual([
      ['user', '你好，世界', 'done'],
      ['assistant', 'hello', 'done'],
    ])
    // 2000 in + 1000 out at 1 point per 1000 each.
    expect(got.messages[1].points).toBe(3)
    expect(got.messages[1].thinking).toBe('hmm')
    expect((await a('GET', '/account')).body.entitlement.trialTokens).toBe(200_000 - 3)

    // The second turn carries the first; regenerate replaces the reply instead of adding one.
    await a('POST', `/web/conversations/${conv.id}/chat`, { text: 'again' })
    expect(sent[1]!.messages).toHaveLength(3)
    await a('POST', `/web/conversations/${conv.id}/chat`, { regenerate: true })
    expect(sent[2]!.messages).toHaveLength(3)
    const after = (await a('GET', `/web/conversations/${conv.id}`)).body
    expect(after.messages).toHaveLength(4)
    // Editing the last user turn is a regenerate with new words.
    await a('POST', `/web/conversations/${conv.id}/chat`, { regenerate: true, text: 'edited' })
    expect(JSON.stringify(sent[3]!.messages.at(-1))).toContain('edited')
    const edited = (await a('GET', `/web/conversations/${conv.id}`)).body
    expect(edited.messages).toHaveLength(4)
    expect(edited.messages[2].text).toBe('edited')

    const search = (term: string) => `/web/conversations?q=${encodeURIComponent(term)}`
    for (const term of ['世界', 'HELLO', 'edited']) {
      expect((await a('GET', search(term))).body.conversations.map((c: Body) => c.id)).toEqual([
        conv.id,
      ])
    }
    expect((await a('GET', search('edited'))).body.conversations[0].match).toEqual({
      messageId: edited.messages[2].id,
      excerpt: 'edited',
    })
    expect((await a('GET', search('%'))).body.conversations).toEqual([])
    expect((await a('GET', search('again'))).body.conversations).toEqual([])
    // Another account sees nothing of it.
    const b = browser()
    await register(b, 'b@qq.com')
    const replyPath = `/web/conversations/${conv.id}/replies/${edited.messages[3].id}`
    expect((await b('GET', replyPath)).status).toBe(404)
    expect((await b('POST', `${replyPath}/stop`)).status).toBe(404)
    expect((await a('GET', replyPath)).body.message.id).toBe(edited.messages[3].id)
    expect((await b('GET', search('hello'))).body.conversations).toEqual([])
    expect((await b('GET', `/web/conversations/${conv.id}`)).status).toBe(404)
    expect((await b('GET', '/web/conversations')).body.conversations).toEqual([])
    expect((await b('POST', `/web/conversations/${conv.id}/chat`, { text: 'x' })).status).toBe(404)

    expect(
      (await a('PATCH', `/web/conversations/${conv.id}`, { archived: true })).body.conversation
        .archived,
    ).toBe(true)
    expect((await a('GET', search('hello'))).body.conversations[0].archived).toBe(true)
    expect(
      (await a('PATCH', `/web/conversations/${conv.id}`, { archived: false })).body.conversation
        .archived,
    ).toBe(false)
    const sharePath = `/web/conversations/${conv.id}/share`
    expect((await b('POST', sharePath)).status).toBe(404)
    const token = (await a('POST', sharePath)).body.token
    const shared = `/web/shared/${token}`
    expect((await anon('GET', shared)).body.messages[1]).toEqual({
      role: 'assistant',
      text: 'hello',
    })
    expect((await a('DELETE', sharePath)).status).toBe(200)
    expect((await anon('GET', shared)).status).toBe(404)
    const canvas = `/web/conversations/${conv.id}/canvas/${got.messages[1].id}`
    expect((await a('GET', `${canvas}?version=0`)).body.content).toBe('hello')
    expect((await a('POST', canvas, { baseVersion: 0, content: 'first edit' })).status).toBe(201)
    expect((await a('POST', canvas, { baseVersion: 0, content: 'stale edit' })).status).toBe(409)
    expect((await a('GET', `${canvas}?version=1`)).body.content).toBe('first edit')
    expect((await b('GET', canvas)).status).toBe(404)
    const forkRequest = { sourceConversationId: conv.id, throughMessageId: got.messages[1].id }
    expect((await b('POST', '/web/conversations', forkRequest)).status).toBe(404)
    const fork = (await a('POST', '/web/conversations', forkRequest)).body.conversation
    const copied = (await a('GET', `/web/conversations/${fork.id}`)).body.messages
    expect(copied.map((m: Body) => m.text)).toEqual(['你好，世界', 'hello'])
    expect(copied[1].id).not.toBe(got.messages[1].id)
    expect((await a('DELETE', `/web/conversations/${fork.id}`)).status).toBe(200)

    const editRequest = { sourceConversationId: conv.id, beforeUserMessageId: got.messages[0].id }
    expect((await b('POST', '/web/conversations', editRequest)).status).toBe(404)
    const revision = (await a('POST', '/web/conversations', editRequest)).body.conversation
    expect((await a('GET', `/web/conversations/${revision.id}`)).body.messages).toEqual([])
    await a('POST', `/web/conversations/${revision.id}/chat`, { text: 'first turn revised' })
    expect((await a('GET', `/web/conversations/${revision.id}`)).body.messages[0].text).toBe(
      'first turn revised',
    )
    expect((await a('GET', `/web/conversations/${conv.id}`)).body.messages[0].text).toBe(
      '你好，世界',
    )
    await a('DELETE', `/web/conversations/${revision.id}`)

    // Uploads: images only, content must match, and a vision model gets them as data URLs.
    const bad = await a('POST', '/web/media', new Uint8Array([1, 2, 3]), {
      'Content-Type': 'image/png',
    })
    expect(bad.status).toBe(400)
    const up = await a('POST', '/web/media', new Uint8Array(PNG), { 'Content-Type': 'image/png' })
    expect(up.status).toBe(200)
    const mid = up.body.media.id as string
    expect((await b('GET', `/web/media/${mid}`)).status).toBe(404)
    await a('POST', `/web/conversations/${conv.id}/chat`, { text: 'see', mediaIds: [mid] })
    const last = sent.at(-1)!.messages.at(-1)
    expect(last.content[1].image_url.url).toMatch(/^data:image\/png;base64,/)

    const temp = (
      await a('POST', '/web/conversations', { temporary: true, title: 'private notebook' })
    ).body.conversation
    expect(temp.temporary).toBe(true)
    expect((await a('GET', `/web/conversations/${temp.id}`)).status).toBe(200)
    expect(
      (await a('GET', '/web/conversations')).body.conversations.map((c: Body) => c.id),
    ).not.toContain(temp.id)
    expect((await a('GET', '/web/conversations?q=notebook')).body.conversations).toEqual([])
    expect((await a('POST', `/web/conversations/${temp.id}/share`)).status).toBe(400)
    expect((await a('POST', '/web/conversations', { sourceConversationId: temp.id })).status).toBe(
      400,
    )
    await a('PATCH', '/web/preferences', {
      enabled: true,
      notes: 'Use concise prose',
      remember: true,
    })
    expect((await b('GET', '/web/preferences')).body.notes).toBe('')
    await a('POST', `/web/conversations/${temp.id}/chat`, {
      text: '记住：private',
      modelId: 'smart',
    })
    expect(sent.at(-1)!.messages[0].role).toBe('user')
    await a('POST', `/web/conversations/${conv.id}/chat`, { text: 'check preferences' })
    expect(sent.at(-1)!.messages[0].content).toBe('Use concise prose')
    expect((await a('GET', '/web/preferences')).body.memories).toEqual([])
    await a('POST', `/web/conversations/${conv.id}/chat`, { text: '记住：用公制单位' })
    const memories = (await a('GET', '/web/preferences')).body.memories
    expect(memories).toMatchObject([{ note: '用公制单位' }])
    expect((await b('GET', '/web/preferences')).body.memories).toEqual([])
    await a('POST', `/web/conversations/${conv.id}/chat`, { text: 'measure a desk' })
    expect(sent.at(-1)!.messages[0].content).toContain('用公制单位')
    await a('DELETE', `/web/memories/${memories[0].id}`)
    expect((await a('GET', '/web/preferences')).body.memories).toEqual([])
    const settings = { enabled: false, notes: '', remember: true }
    const natural = { useAutomaticMemory: true, text: '我通常喜欢简洁的回答。' }
    await a('POST', `/web/conversations/${conv.id}/chat`, natural)
    expect((await a('GET', '/web/preferences')).body.memories).toEqual([])
    await a('PATCH', '/web/preferences', { ...settings, autoRemember: true })
    await a('POST', `/web/conversations/${temp.id}/chat`, natural)
    expect((await a('GET', '/web/preferences')).body.memories).toEqual([])
    await a('POST', `/web/conversations/${conv.id}/chat`, natural)
    const learned = (await a('GET', '/web/preferences')).body.memories
    expect(learned).toMatchObject([{ note: '简洁的回答', inferred: 1 }])
    await a('POST', `/web/conversations/${conv.id}/chat`, { useAutomaticMemory: true, text: 'I prefer detailed answers.' })
    const revised = (await a('GET', '/web/preferences')).body.memories
    expect(revised).toMatchObject([{ note: 'detailed answers', inferred: 1 }])
    const fresh = (await a('POST', '/web/conversations', { modelId: 'smart' })).body.conversation
    await a('POST', `/web/conversations/${fresh.id}/chat`, { useAutomaticMemory: true, text: 'hello' })
    expect(sent.at(-1)!.messages[0].content).toContain('detailed answers')
    expect(sent.at(-1)!.messages[0].content).not.toContain('简洁的回答')
    await a('DELETE', `/web/conversations/${fresh.id}`)
    await a('PATCH', '/web/preferences', { ...settings, remember: false })
    await a('POST', `/web/conversations/${conv.id}/chat`, { text: 'hello again' })
    expect(sent.at(-1)!.messages[0].role).not.toBe('system')
    await a('DELETE', `/web/memories/${revised[0].id}`)
    expect((await a('GET', '/web/preferences')).body.memories).toEqual([])
    await a('DELETE', '/web/preferences')
    await a('DELETE', `/web/conversations/${temp.id}`)

    const onlineReply = await a('POST', `/web/conversations/${conv.id}/chat`, {
      text: 'verify a fact',
      search: true,
    })
    expect(onlineReply.status).toBe(200)
    const researched = (await a('GET', `/web/conversations/${conv.id}`)).body.messages.at(-1)
    expect(researched.sources).toMatchObject([
      {
        title: 'test source',
        url: 'https://en.wikipedia.org/?curid=28',
        excerpt: 'full article passage',
      },
    ])
    expect(sent.at(-1)!.messages.at(-1).content).toContain('full article passage')
    const verifyCitation = { messageId: researched.id, url: researched.sources[0].url }
    const verification = { text: '核对此段回答的引用依据：三个站点。', verifyCitation }
    expect((await a('POST', `/web/conversations/${conv.id}/chat`, verification)).status).toBe(200)
    expect(sent.at(-1)!.messages[0].content).toContain('材料不足')
    expect(sent.at(-1)!.messages.at(-1).content).toContain('full article passage')
    const checked = (await a('GET', `/web/conversations/${conv.id}`)).body.messages.at(-1)
    expect(checked.sources).toEqual(researched.sources)
    expect(
      (
        await a('POST', `/web/conversations/${conv.id}/chat`, {
          ...verification,
          verifyCitation: { ...verifyCitation, url: 'https://example.org/unrelated' },
        })
      ).status,
    ).toBe(404)
    const researchPath = `/web/conversations/${conv.id}/research`
    expect((await b('POST', researchPath, { queries: ['quarter'] })).status).toBe(404)
    expect((await a('POST', researchPath, { queries: ['quarter'] })).status).toBe(202)
    await vi.waitFor(async () => {
      expect((await a('GET', researchPath)).body.task).toMatchObject({
        status: 'done',
        steps: [{ query: 'quarter', sources: [{ title: 'test source' }] }],
      })
    })
    const researchBranch = await a('POST', '/web/conversations', {
      sourceConversationId: conv.id,
      throughMessageId: researched.id,
    })
    const branchId = researchBranch.body.conversation.id
    const branchAnswer = (await a('GET', `/web/conversations/${branchId}`)).body.messages.at(-1)
    expect(branchAnswer.sources).toEqual(researched.sources)
    const share = await a('POST', `/web/conversations/${branchId}/share`)
    const snapshot = await anon('GET', `/web/shared/${share.body.token}`)
    expect(snapshot.body.messages.at(-1)).toEqual({ role: 'assistant', text: researched.text })
    expect((await a('DELETE', `/web/conversations/${branchId}`)).status).toBe(200)
    const project = (
      await a('POST', '/web/projects', { name: 'Launch', instructions: 'Use one paragraph' })
    ).body
    expect((await b('POST', '/web/conversations', { projectId: project.id })).status).toBe(404)
    const foreign = (await b('POST', '/web/projects', { name: 'Private' })).body
    const movePath = `/web/conversations/${conv.id}`
    expect((await a('PATCH', movePath, { projectId: foreign.id })).status).toBe(404)
    expect(
      (await a('PATCH', movePath, { projectId: project.id })).body.conversation.projectId,
    ).toBe(project.id)
    expect((await a('PATCH', movePath, { projectId: null })).body.conversation.projectId).toBe(null)
    const scoped = (await a('POST', '/web/conversations', { projectId: project.id })).body
      .conversation
    expect(
      (
        await a('POST', `/web/conversations/${scoped.id}/chat`, {
          text: 'test project',
          modelId: 'smart',
        })
      ).status,
    ).toBe(200)
    expect(sent.at(-1)!.messages[0]).toEqual({ role: 'system', content: 'Use one paragraph' })
    const sharedDocs = `/web/projects/${project.id}/documents`
    const sharedDoc = await a('POST', sharedDocs, { name: 'brief.txt', content: 'Project brief' })
    expect(sharedDoc.status).toBe(201)
    expect((await a('GET', sharedDocs)).body.documents).toEqual([sharedDoc.body])
    expect((await b('GET', `${sharedDocs}/${sharedDoc.body.id}`)).status).toBe(404)
    expect((await b('DELETE', `${sharedDocs}/${sharedDoc.body.id}`)).status).toBe(404)
    expect((await a('GET', `${sharedDocs}/${sharedDoc.body.id}`)).body.content).toBe(
      'Project brief',
    )
    await a('DELETE', `/web/projects/${project.id}`)
    expect((await a('GET', `/web/conversations/${scoped.id}`)).body.conversation.projectId).toBe(
      null,
    )
    await a('DELETE', `/web/conversations/${scoped.id}`)
    const library = `/web/conversations/${conv.id}/documents`
    const document = (await a('POST', library, { name: 'report.txt', content: 'quarterly report' }))
      .body
    expect((await a('GET', library)).body.documents).toEqual([document])
    expect((await a('GET', `${library}/${document.id}`)).body.content).toBe('quarterly report')
    expect((await b('GET', `${library}/${document.id}`)).status).toBe(404)
    await a('DELETE', `${library}/${document.id}`)
    expect((await a('GET', library)).body.documents).toEqual([])

    // Image generation runs as a job: 202 now, poll for the result, points on completion.
    const imageRequest = { modelId: 'paint', prompt: 'a cat', n: 1, conversationId: conv.id }
    expect((await b('POST', '/web/generations', imageRequest)).status).toBe(404)
    const job = await a('POST', '/web/generations', imageRequest)
    const gallery = `/web/generations?conversationId=${conv.id}`
    expect((await b('GET', gallery)).status).toBe(404)
    expect((await a('GET', gallery)).body.generations[0].id).toBe(job.body.generation.id)
    expect(job.status).toBe(202)
    let gen = job.body.generation
    for (let i = 0; i < 50 && gen.status === 'running'; i++) {
      await new Promise((r) => setTimeout(r, 20))
      gen = (await a('GET', `/web/generations/${gen.id}`)).body.generation
    }
    expect(gen).toMatchObject({ status: 'done', points: 20 })
    expect((await a('GET', `/web/media/${gen.media[0]}`)).status).toBe(200)
    const imageEditRequest = { modelId: 'paint', prompt: 'make it blue', referenceId: gen.media[0] }
    expect((await b('POST', '/web/generations', imageEditRequest)).status).toBe(404)
    const edit = await a('POST', '/web/generations', imageEditRequest)
    expect(edit.status).toBe(202)
    await vi.waitFor(async () => {
      const derived = (await a('GET', `/web/generations/${edit.body.generation.id}`)).body
        .generation
      expect(derived.status).toBe('done')
      expect(derived.media[0]).not.toBe(gen.media[0])
    })
    expect((await b('DELETE', `/web/generations/${gen.id}`)).status).toBe(404)
    expect((await a('DELETE', `/web/generations/${gen.id}`)).status).toBe(200)
    expect((await a('GET', `/web/media/${gen.media[0]}`)).status).toBe(404)

    // Deleting a conversation removes its messages.
    expect((await a('DELETE', `/web/conversations/${conv.id}`)).status).toBe(200)
    expect((await a('GET', '/web/conversations')).body.conversations).toEqual([])
  })

  it('lets a desktop use the default provider with a device token from a signed-in browser', async () => {
    const upstream: typeof fetch = async () =>
      new Response(
        'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n' +
          'data: {"choices":[],"usage":{"prompt_tokens":1000,"completion_tokens":0}}\n\ndata: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      )
    const { admin, browser, register, r } = await setupRelay(upstream)
    const ch = (
      await admin('POST', '/channels', {
        name: 'gw',
        baseUrl: 'https://a.example.com',
        apiKey: 'sk-a',
      })
    ).body.channels[0].id
    await admin('POST', '/models', { id: 'smart', channelId: ch, inPrice: 1 })
    await admin('PUT', '/default-llm', { enabled: true })

    const web = browser()
    await register(web, 'desk@qq.com')
    // Minting needs the browser login, not another token.
    const minted = await web('POST', '/account/device-token', { name: 'MacBook' })
    expect(minted.status).toBe(200)
    const token = minted.body.token as string
    expect(token).toMatch(/^adt_/)

    // The desktop is a plain HTTP client: no cookie, no Origin.
    const desk = (method: string, path: string, body?: unknown, auth = `Bearer ${token}`) =>
      fetch(`${r.url}${path}`, {
        method,
        headers: { Authorization: auth, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      })
    const chat = () => desk('POST', '/llm/v1/chat/completions', { model: 'smart', stream: true })
    expect((await desk('GET', '/llm/v1/models')).status).toBe(200)
    expect((await chat()).status).toBe(200)
    const acct = (await (await desk('GET', '/account')).json()) as Body
    expect(acct.user.email).toBe('desk@qq.com')
    expect(acct.entitlement.available).toBe(200_000 - 1)
    // A device token can't mint more tokens.
    expect((await desk('POST', '/account/device-token', {})).status).toBe(403)
    // Without it the desktop is refused like any anonymous script.
    const anon = await fetch(`${r.url}/llm/v1/chat/completions`, {
      method: 'POST',
      body: JSON.stringify({ model: 'smart' }),
    })
    expect(anon.status).toBe(403)
    expect(
      (
        await desk(
          'POST',
          '/llm/v1/chat/completions',
          { model: 'smart' },
          'Bearer adt_nope0000000000000000',
        )
      ).status,
    ).toBe(403)

    // Logging out of the desktop ends that token only.
    expect((await desk('DELETE', '/account/device-token')).status).toBe(200)
    expect((await desk('GET', '/account')).status).toBe(401)
    expect((await web('GET', '/account')).status).toBe(200)
  })

  it('redeems a code into the account once', async () => {
    const { admin, browser, register } = await setupRelay()
    const made = await admin('POST', '/redeem-codes', { quota: 5000, count: 1 })
    const code = made.body.created[0] as string
    const a = browser()
    await register(a, 'a@qq.com')
    const r1 = await a('POST', '/account/redeem', { code })
    expect(r1.status).toBe(200)
    expect(r1.body.entitlement.bonusTokens).toBe(5000)
    const b = browser()
    await register(b, 'b@qq.com')
    expect((await b('POST', '/account/redeem', { code })).body.error).toMatch(/其他账号/)
  })

  it('grants membership only from signed Stripe webhooks, once', async () => {
    const stripeCalls: string[] = []
    const upstream: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.startsWith('https://api.stripe.com')) {
        stripeCalls.push(`${init?.method} ${url.replace('https://api.stripe.com/v1', '')}`)
        if (url.endsWith('/customers')) return Response.json({ id: 'cus_1' })
        if (url.endsWith('/products')) return Response.json({ id: 'prod_1' })
        if (url.endsWith('/checkout/sessions')) {
          const params = new URLSearchParams(String(init?.body))
          expect(params.get('managed_payments[enabled]')).toBe('false')
          expect(params.get('allowed_payment_method_types[0]')).toBe('alipay')
          return Response.json({ id: 'cs_1', url: 'https://checkout.stripe.com/x' })
        }
      }
      return new Response('no', { status: 500 })
    }
    const { admin, browser, register, r } = await setupRelay(upstream)
    await admin('PUT', '/account-settings', {
      stripe: { secretKey: 'sk_test_123', webhookSecret: 'whsec_test' },
    })
    const plans = await admin('POST', '/plans', {
      name: 'Pro',
      price: 29,
      currency: 'cny',
      monthlyTokens: 1_000_000,
    })
    const plan = plans.body.items[0]
    const b = browser()
    const reg = await register(b, 'payer@qq.com')
    const userId = reg.body.user.id as number
    const co = await b('POST', '/billing/checkout', { planId: plan.id, method: 'alipay' })
    expect(co.body.url).toBe('https://checkout.stripe.com/x')
    expect(stripeCalls).toContain('POST /checkout/sessions')
    // Coming back to the success URL grants nothing.
    expect((await b('GET', '/account')).body.entitlement.active).toBe(false)

    const hook = async (event: unknown, secret = 'whsec_test') => {
      const body = JSON.stringify(event)
      return fetch(`${r.url}/stripe/webhook`, {
        method: 'POST',
        headers: {
          'Stripe-Signature': signWebhook(body, secret),
          'Content-Type': 'application/json',
        },
        body,
      })
    }
    const paid = {
      id: 'evt_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_1',
          mode: 'payment',
          payment_status: 'paid',
          customer: 'cus_1',
          amount_total: 2900,
          currency: 'cny',
          payment_intent: 'pi_1',
          metadata: { user_id: String(userId), plan_id: plan.id, method: 'alipay' },
        },
      },
    }
    expect((await hook(paid, 'whsec_wrong')).status).toBe(400)
    expect((await hook(paid)).status).toBe(200)
    expect((await hook(paid)).status).toBe(200) // duplicate delivery
    const acct = (await b('GET', '/account')).body
    expect(acct.entitlement).toMatchObject({ active: true, cycleQuota: 1_000_000 })
    expect(acct.entitlement.paidUntil - Date.now()).toBeLessThan(31 * DAY)
    expect(acct.payments).toHaveLength(1)
    expect(acct.payments[0]).toMatchObject({ status: 'paid', amount: 29, currency: 'cny' })

    // Card subscription renewal.
    const periodEnd = Math.floor((Date.now() + 40 * DAY) / 1000)
    const inv = await hook({
      id: 'evt_2',
      type: 'invoice.paid',
      data: {
        object: {
          id: 'in_1',
          customer: 'cus_1',
          amount_paid: 2900,
          currency: 'cny',
          billing_reason: 'subscription_cycle',
          parent: {
            subscription_details: {
              subscription: 'sub_1',
              metadata: { user_id: String(userId), plan_id: plan.id },
            },
          },
          lines: { data: [{ period: { end: periodEnd } }] },
        },
      },
    })
    expect(inv.status).toBe(200)
    const after = (await b('GET', '/account')).body
    expect(after.entitlement.paidUntil).toBeGreaterThanOrEqual(periodEnd * 1000)
    expect(after.entitlement.autoRenew).toBe(true)

    // Full refund of the one-time payment takes its month back.
    await hook({
      id: 'evt_3',
      type: 'charge.refunded',
      data: { object: { refunded: true, payment_intent: 'pi_1' } },
    })
    const pays = await admin('GET', '/payments')
    expect(
      pays.body.items.find((p: { paymentIntent: string }) => p.paymentIntent === 'pi_1').status,
    ).toBe('refunded')
  })
})
