import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AccountSettingsStore } from './account-settings'
import {
  Accounts,
  DEVICE_DAYS,
  hashPassword,
  weakPassword,
  type CodePurpose,
  type UserRow,
} from './accounts'
import { readJson } from './admin'
import type { Billing, Plan } from './billing'
import { fromMinor } from './billing'
import type { Db } from './db'
import { checkEmail, parseEmail, type ParsedEmail } from './email-rules'
import { GoogleOAuth } from './google-oauth'
import type { Mailer } from './mailer'
import { PAY_METHODS, type PayMethod, type Payments } from './payments'
import { Limiter } from './rate-limit'
import type { RedeemCodes } from './redeem-codes'
import { verifyTurnstile, type TurnstileAction } from './turnstile'

export const SESSION_COOKIE = 'anydot_session'
const OAUTH_COOKIE = 'anydot_oauth'
/** Distinct accounts one IP may fail to log into per hour before it's banned (credential stuffing). */
const STUFFING_ACCOUNTS = 8
const BAN_MS = 24 * 60 * 60_000
const MAX_WEBHOOK = 1024 * 1024

export interface UserRoutesDeps {
  db: Db
  accounts: Accounts
  billing: Billing
  payments: Payments
  codes: RedeemCodes
  settings: AccountSettingsStore
  /** The relay's public URL ('' when unknown), e.g. https://anydot.app/ctl. */
  publicUrl: () => string
  /** Where the web app lives, ending in /. */
  appUrl: () => string
  mailer: Mailer
  fetch?: typeof fetch
  log: (...a: unknown[]) => void
}

export function cookies(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    const k = part.slice(0, i).trim()
    if (k && !(k in out)) {
      try {
        out[k] = decodeURIComponent(part.slice(i + 1).trim())
      } catch {
        // ignore malformed cookies
      }
    }
  }
  return out
}

/** What a user sees about a plan. */
export function publicPlan(p: Plan) {
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    price: fromMinor(p.price, p.currency),
    currency: p.currency,
    monthlyTokens: p.monthlyTokens,
  }
}

const mask = (email: string) =>
  email.replace(
    /^(.)(.*)(.@)/,
    (_, a: string, b: string, c: string) => a + '*'.repeat(Math.min(b.length, 6)) + c,
  )

export function createUserRoutes(d: UserRoutesDeps) {
  const { accounts, billing } = d
  const google = new GoogleOAuth(d.fetch)

  // ── limits (memory; account lockouts and IP bans are in the db) ──
  const sendPerEmail = new Limiter(1, 60_000)
  const sendPerEmailDay = new Limiter(10, 86_400_000)
  const sendPerIp = new Limiter(20, 86_400_000)
  const sendGlobal = new Limiter(300, 60 * 60_000)
  const loginIpFails = new Limiter(10, 15 * 60_000)
  const codeAttemptsIp = new Limiter(30, 60 * 60_000)
  const registerPerIp = new Limiter(5, 86_400_000)
  const redeemFails = new Limiter(10, 10 * 60_000)
  const failedAccounts = new Map<string, Map<string, number>>()

  const cfg = () => d.settings.get()

  /** Cookie scope: the relay's path under its public URL, Secure on https. */
  function cookieAttrs(maxAge: number, path?: string): string {
    let base = '/'
    let secure = false
    try {
      const u = new URL(d.publicUrl())
      base = u.pathname.replace(/\/+$/, '') || '/'
      secure = u.protocol === 'https:'
    } catch {
      // no public URL yet (development): host-wide, not Secure
    }
    const p = path ? `${base === '/' ? '' : base}${path}` : base
    return `Path=${p}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`
  }

  function setSession(res: ServerResponse, token: string | null) {
    const days = cfg().auth.sessionDays
    const v = token
      ? `${SESSION_COOKIE}=${token}; ${cookieAttrs(days * 86_400)}`
      : `${SESSION_COOKIE}=; ${cookieAttrs(0)}`
    appendCookie(res, v)
  }

  function appendCookie(res: ServerResponse, v: string) {
    const prev = res.getHeader('Set-Cookie')
    const list = Array.isArray(prev) ? prev : prev ? [String(prev)] : []
    res.setHeader('Set-Cookie', [...list, v])
  }

  function origins(): string[] {
    const out: string[] = []
    for (const u of [d.publicUrl(), d.appUrl()])
      try {
        out.push(new URL(u).origin)
      } catch {
        // not set
      }
    return out
  }

  /**
   * Whether a cookie-authenticated request comes from our own pages. Browsers
   * send Origin on every cross-site POST, and Sec-Fetch-Site when they know.
   */
  function sameOrigin(req: IncomingMessage): boolean {
    const site = req.headers['sec-fetch-site']
    if (site === 'cross-site' || site === 'same-site') return false
    const origin = req.headers.origin
    // No Origin: not a browser making a cross-site request. "null" (sandboxed frames): only if same-origin.
    if (!origin) return true
    if (origin === 'null') return site === 'same-origin'
    const ours = origins()
    if (ours.includes(origin)) return true
    // Development without a public URL: the Vite dev server.
    const local = (o: string) => /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o)
    return local(origin) && (!ours.length || ours.every(local))
  }

  /** The token of a desktop login (`Authorization: Bearer adt_…`), without its prefix. */
  function deviceToken(req: IncomingMessage): string | null {
    const m = /^Bearer adt_([\w-]{20,80})$/.exec(req.headers.authorization ?? '')
    return m ? m[1]! : null
  }

  function currentUser(req: IncomingMessage): UserRow | null {
    const device = deviceToken(req)
    if (device) return accounts.session(device, DEVICE_DAYS)
    return accounts.session(cookies(req)[SESSION_COOKIE] ?? null, cfg().auth.sessionDays)
  }

  function login(
    req: IncomingMessage,
    res: ServerResponse,
    user: UserRow,
    ip: string,
    method: string,
  ) {
    const token = accounts.startSession(user.id, cfg().auth.sessionDays, {
      ip,
      ua: String(req.headers['user-agent'] ?? ''),
      method,
    })
    accounts.loggedIn(user.id)
    setSession(res, token)
    accounts.event('login', true, { userId: user.id, email: user.email, ip, detail: method })
    return token
  }

  function view(user: UserRow) {
    const payments = d.db
      .prepare(
        `SELECT p.id, p.created_at AS createdAt, p.paid_at AS paidAt, p.kind, p.method, p.amount, p.currency, p.status,
           COALESCE(pl.name, '') AS planName
         FROM payments p LEFT JOIN plans pl ON pl.id = p.plan_id
         WHERE p.user_id = ? AND p.status != 'pending' AND p.status != 'expired'
         ORDER BY p.created_at DESC LIMIT 20`,
      )
      .all(user.id)
      .map((p) => {
        const r = p as { amount: number; currency: string }
        return { ...r, amount: fromMinor(r.amount, r.currency) }
      })
    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        createdAt: user.created_at,
        hasPassword: !!user.password_hash,
        google: !!user.google_sub,
        hasStripe: !!user.stripe_customer,
      },
      entitlement: billing.entitlement(user),
      payments,
      plans: billing.plans(true).map(publicPlan),
      methods: d.payments.methods(),
    }
  }

  async function sendCode(p: ParsedEmail, purpose: CodePurpose): Promise<void> {
    const existing = accounts.byKey(p.key)
    if (purpose === 'register' && existing) {
      await d.mailer({
        to: p.email,
        subject: 'AnyDot：这个邮箱已经注册过了',
        text: `你好，\n\n有人（可能是你自己）正在用 ${p.email} 注册 AnyDot，但这个邮箱已经有账号了。\n\n请直接登录；忘记密码可以在登录页点「忘记密码」重置。\n\n如果不是你本人操作，请忽略这封邮件，你的账号是安全的。\n`,
      })
      return
    }
    if (purpose === 'reset' && !existing) return
    const code = accounts.issueCode(p.key, purpose)
    const what = purpose === 'register' ? '注册' : '重置密码'
    await d.mailer({
      to: p.email,
      subject: `AnyDot ${what}验证码：${code}`,
      text: `你好，\n\n你的 AnyDot ${what}验证码是：\n\n    ${code}\n\n10 分钟内有效。不要把验证码告诉任何人，AnyDot 的工作人员不会向你索要验证码。\n\n如果不是你本人操作，请忽略这封邮件。\n`,
    })
  }

  /** Remembers a failed login; bans the IP once it has failed on many different accounts. */
  function noteFailure(ip: string, key: string) {
    loginIpFails.add(ip)
    const now = Date.now()
    if (failedAccounts.size > 20_000) failedAccounts.clear()
    const seen = failedAccounts.get(ip) ?? new Map<string, number>()
    for (const [k, t] of seen) if (t < now - 60 * 60_000) seen.delete(k)
    seen.set(key, now)
    failedAccounts.set(ip, seen)
    if (seen.size >= STUFFING_ACCOUNTS) {
      accounts.ban(ip, BAN_MS, `1 小时内登录 ${seen.size} 个不同账号失败（疑似撞库）`)
      accounts.event('ip-ban', true, { ip, detail: `${seen.size} 个账号登录失败` })
      failedAccounts.delete(ip)
      d.log(`banned ${ip} for 24h: failed logins on ${seen.size} accounts`)
    }
  }

  async function turnstile(
    token: unknown,
    ip: string,
    action: TurnstileAction,
  ): Promise<string | null> {
    const t = cfg().turnstile
    let hostnames: string[] = []
    try {
      hostnames = [...new Set(origins().map((o) => new URL(o).hostname))]
    } catch {
      // fine
    }
    return verifyTurnstile({ ...t, hostnames }, token, ip, action, d.fetch)
  }

  async function handle(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    ip: string,
  ): Promise<boolean> {
    const path = url.pathname
    const scoped = ['/auth/', '/account', '/billing/', '/stripe/'].some(
      (p) => path === p || path.startsWith(p),
    )
    if (!scoped) return false
    // Credentialed endpoints: never readable cross-origin.
    res.removeHeader('Access-Control-Allow-Origin')
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(body))
      return true
    }
    const error = (status: number, message: string) => json(status, { error: message })
    const redirect = (to: string) => {
      res.writeHead(302, { Location: to, 'Cache-Control': 'no-store' })
      res.end()
      return true
    }
    const route = `${req.method} ${path}`

    // ── Stripe webhook: raw body, its own signature ──
    if (route === 'POST /stripe/webhook') {
      const chunks: Buffer[] = []
      let size = 0
      for await (const c of req) {
        size += (c as Buffer).length
        if (size > MAX_WEBHOOK) return error(413, 'too large')
        chunks.push(c as Buffer)
      }
      const sig = req.headers['stripe-signature']
      const r = await d.payments.webhook(
        Buffer.concat(chunks),
        typeof sig === 'string' ? sig : undefined,
      )
      return json(r.status, { message: r.message })
    }

    // ── Google ──
    if (route === 'GET /auth/google/start' || route === 'GET /auth/google/callback') {
      const app = d.appUrl()
      const fail = (msg: string) => redirect(`${app}?login_error=${encodeURIComponent(msg)}`)
      const g = cfg().google
      if (!g.clientId || !g.clientSecret) return fail('暂未开放 Google 登录')
      if (!d.publicUrl()) return fail('服务器还没有配置公开地址，无法使用 Google 登录')
      const redirectUri = `${d.publicUrl()}/auth/google/callback`
      if (accounts.bannedUntil(ip)) return fail('当前网络暂时无法登录，请稍后再试')
      if (route === 'GET /auth/google/start') {
        const { url: to, state } = google.start(g.clientId, redirectUri, '/')
        appendCookie(res, `${OAUTH_COOKIE}=${state}; ${cookieAttrs(600, '/auth/google')}`)
        return redirect(to)
      }
      appendCookie(res, `${OAUTH_COOKIE}=; ${cookieAttrs(0, '/auth/google')}`)
      let id: Awaited<ReturnType<GoogleOAuth['finish']>>
      try {
        id = await google.finish(
          g,
          redirectUri,
          url.searchParams,
          cookies(req)[OAUTH_COOKIE] ?? null,
        )
      } catch (err) {
        accounts.event('google', false, { ip, detail: (err as Error).message })
        return fail((err as Error).message)
      }
      const p = parseEmail(id.email)
      if (!p) return fail('Google 账号的邮箱无效')
      const rules = cfg().auth
      let user = accounts.byGoogle(id.sub)
      if (!user) {
        const ruleError = checkEmail({ ...p, alias: false }, rules)
        if (ruleError) {
          accounts.event('google', false, { email: p.email, ip, detail: ruleError })
          return fail(ruleError)
        }
        user = accounts.byKey(p.key)
        if (user) {
          accounts.linkGoogle(user.id, id.sub)
          accounts.event('google-link', true, { userId: user.id, email: p.email, ip })
        } else {
          if (!rules.registration) return fail('暂不开放新用户注册')
          if (!registerPerIp.hit(ip)) return fail('这个网络今天注册的账号太多了，请明天再试')
          user = accounts.create({
            email: p.email,
            key: p.key,
            googleSub: id.sub,
            name: id.name,
            ip,
            trialTokens: rules.trialTokens,
            trialDays: rules.trialDays,
          })
          accounts.event('register', true, {
            userId: user.id,
            email: p.email,
            ip,
            detail: 'google',
          })
        }
      }
      if (user.status !== 'active') return fail('账号已被停用，如有疑问请联系客服')
      login(req, res, user, ip, 'google')
      return redirect(`${app}?login=ok`)
    }

    // ── everything else is JSON from our own pages ──
    if (req.method !== 'GET' && !sameOrigin(req)) return error(403, '请求来源不被允许')
    let body: Record<string, unknown>
    try {
      body = await readJson(req)
    } catch {
      return error(400, '请求格式错误')
    }
    const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string) : '')
    const bannedUntil = accounts.bannedUntil(ip)

    if (route === 'POST /auth/send-code') {
      if (bannedUntil) return error(429, '当前网络暂时无法操作，请稍后再试')
      const purpose: CodePurpose = str('purpose') === 'reset' ? 'reset' : 'register'
      const p = parseEmail(str('email'))
      if (!p) return error(400, '邮箱格式不对')
      const ruleError = checkEmail(p, cfg().auth)
      if (ruleError) return error(400, ruleError)
      if (purpose === 'register' && !cfg().auth.registration)
        return error(403, '暂不开放新用户注册')
      const human = await turnstile(body.turnstile, ip, purpose)
      if (human) return error(400, human)
      if (!sendPerEmail.allowed(p.key)) return error(429, '发送太频繁，请 1 分钟后再试')
      if (!sendPerEmailDay.allowed(p.key))
        return error(429, '这个邮箱今天收到的验证码太多了，请明天再试')
      if (!sendPerIp.allowed(ip)) return error(429, '当前网络今天发送的验证码太多了，请明天再试')
      if (!sendGlobal.allowed('all')) return error(429, '系统繁忙，请稍后再试')
      sendPerEmail.add(p.key)
      sendPerEmailDay.add(p.key)
      sendPerIp.add(ip)
      sendGlobal.add('all')
      try {
        await sendCode(p, purpose)
      } catch (err) {
        d.log('send code failed:', (err as Error).message)
        accounts.event('send-code', false, { email: p.email, ip, detail: (err as Error).message })
        return error(502, '邮件发送失败，请稍后再试')
      }
      accounts.event('send-code', true, { email: p.email, ip, detail: purpose })
      return json(200, { message: `如果邮箱可用，验证码已发送到 ${mask(p.email)}，10 分钟内有效` })
    }

    if (route === 'POST /auth/register' || route === 'POST /auth/reset') {
      const reset = route === 'POST /auth/reset'
      if (bannedUntil) return error(429, '当前网络暂时无法操作，请稍后再试')
      if (!codeAttemptsIp.hit(ip)) return error(429, '尝试次数太多，请稍后再试')
      const p = parseEmail(str('email'))
      if (!p) return error(400, '邮箱格式不对')
      const rules = cfg().auth
      const ruleError = checkEmail(p, rules)
      if (ruleError) return error(400, ruleError)
      if (!reset && !rules.registration) return error(403, '暂不开放新用户注册')
      const password = str('password')
      const weak = weakPassword(password, p.key)
      if (weak) return error(400, weak)
      if (!reset && !registerPerIp.allowed(ip))
        return error(429, '这个网络今天注册的账号太多了，请明天再试')
      if (!accounts.useCode(p.key, reset ? 'reset' : 'register', str('code'))) {
        accounts.event(reset ? 'reset' : 'register', false, {
          email: p.email,
          ip,
          detail: '验证码错误',
        })
        return error(400, '验证码不正确或已过期')
      }
      const hash = await hashPassword(password)
      let user: UserRow
      if (reset) {
        const u = accounts.byKey(p.key)
        if (!u) return error(400, '验证码不正确或已过期')
        accounts.setPassword(u.id, hash)
        accounts.endAllSessions(u.id)
        accounts.event('reset', true, { userId: u.id, email: p.email, ip })
        if (u.status !== 'active') return error(403, '账号已被停用，如有疑问请联系客服')
        user = u
      } else {
        if (accounts.byKey(p.key)) return error(400, '验证码不正确或已过期')
        registerPerIp.add(ip)
        user = accounts.create({
          email: p.email,
          key: p.key,
          passwordHash: hash,
          ip,
          trialTokens: rules.trialTokens,
          trialDays: rules.trialDays,
        })
        accounts.event('register', true, { userId: user.id, email: p.email, ip, detail: 'email' })
      }
      login(req, res, user, ip, 'email')
      return json(200, view(accounts.byId(user.id)!))
    }

    if (route === 'POST /auth/login') {
      if (bannedUntil) return error(429, '当前网络暂时无法登录，请稍后再试')
      if (!loginIpFails.allowed(ip)) return error(429, '登录失败次数太多，请 15 分钟后再试')
      const human = await turnstile(body.turnstile, ip, 'login')
      if (human) return error(400, human)
      const p = parseEmail(str('email'))
      const password = str('password')
      const BAD = '邮箱或密码不正确（用 Google 注册的账号请点「使用 Google 登录」）'
      if (!p || !password || password.length > 200) {
        loginIpFails.add(ip)
        return error(401, BAD)
      }
      const r = await accounts.login(p.key, password)
      if (!r.ok) {
        accounts.event('login', false, { userId: r.user?.id, email: p.email, ip, detail: r.reason })
        if (r.reason === 'disabled') return error(403, '账号已被停用，如有疑问请联系客服')
        noteFailure(ip, p.key)
        if (r.reason === 'locked') {
          const min = Math.max(1, Math.ceil(((r.until ?? 0) - Date.now()) / 60_000))
          return error(
            429,
            `密码错误次数太多，账号已临时锁定，请 ${min} 分钟后再试，或用「忘记密码」重置`,
          )
        }
        return error(401, BAD)
      }
      const rules = checkEmail(p, { ...cfg().auth, blockAliases: false })
      if (rules) return error(403, rules)
      login(req, res, r.user, ip, 'password')
      return json(200, view(r.user))
    }

    if (route === 'POST /auth/logout') {
      const token = cookies(req)[SESSION_COOKIE]
      if (token) accounts.endSession(token)
      setSession(res, null)
      return json(200, {})
    }

    // ── signed in ──
    const user = currentUser(req)
    if (!user) {
      if (cookies(req)[SESSION_COOKIE]) setSession(res, null)
      return error(401, '请先登录')
    }

    if (route === 'GET /account') return json(200, view(user))

    // A desktop logs in through the browser: the signed-in web page hands it a token.
    if (route === 'POST /account/device-token') {
      if (deviceToken(req)) return error(403, '请在网页上登录后再授权桌面端')
      const name = str('name').trim().slice(0, 40) || '桌面端'
      const token = accounts.startDevice(user.id, {
        ip,
        ua: String(req.headers['user-agent'] ?? ''),
        name,
      })
      accounts.event('device-login', true, { userId: user.id, email: user.email, ip, detail: name })
      return json(200, { token: `adt_${token}` })
    }
    if (route === 'DELETE /account/device-token') {
      const t = deviceToken(req)
      if (!t) return error(400, '没有可注销的桌面端登录')
      accounts.endSession(t)
      return json(200, {})
    }

    if (route === 'POST /account/logout-all') {
      accounts.endAllSessions(user.id, cookies(req)[SESSION_COOKIE])
      accounts.event('logout-all', true, { userId: user.id, email: user.email, ip })
      return json(200, {})
    }

    if (route === 'POST /account/password') {
      if (user.password_hash) {
        const r = await accounts.login(user.email_key, str('current'))
        if (!r.ok) {
          accounts.event('password', false, {
            userId: user.id,
            email: user.email,
            ip,
            detail: r.reason,
          })
          return error(
            r.reason === 'locked' ? 429 : 403,
            r.reason === 'locked' ? '尝试次数太多，请稍后再试' : '当前密码不正确',
          )
        }
      }
      const weak = weakPassword(str('password'), user.email_key)
      if (weak) return error(400, weak)
      accounts.setPassword(user.id, await hashPassword(str('password')))
      accounts.endAllSessions(user.id, cookies(req)[SESSION_COOKIE])
      accounts.event('password', true, { userId: user.id, email: user.email, ip })
      return json(200, view(accounts.byId(user.id)!))
    }

    if (route === 'POST /account/redeem') {
      const key = `${user.id}|${ip}`
      if (!redeemFails.allowed(key)) return error(429, '输错次数太多，请 10 分钟后再试')
      const code = d.codes.get(str('code'))
      const failRedeem = (msg: string) => {
        redeemFails.add(key)
        return error(400, msg)
      }
      if (!code) return failRedeem('兑换码无效，请检查后重新输入')
      if (!code.enabled) return failRedeem('这个兑换码已被停用')
      if (code.redeemedBy && code.redeemedBy !== user.id)
        return failRedeem('这个兑换码已经被其他账号使用了')
      if (code.redeemedBy === user.id) return error(400, '你已经兑换过这个码了')
      const taken = d.db.prepare('SELECT user_id FROM redemptions WHERE code = ?').get(code.code)
      if (taken) return failRedeem('这个兑换码已经被其他账号使用了')
      let message: string
      if (code.kind === 'days') {
        if (!code.planId || !billing.plan(code.planId))
          return error(400, '这个兑换码对应的套餐已不存在，请联系客服')
        billing.extend(user.id, code.planId, code.days ?? 0, 'redeem', `兑换码 ${code.code}`)
        message = `已兑换 ${code.days} 天 ${billing.plan(code.planId)!.name}`
      } else {
        const left = Math.max(0, code.quota - code.used)
        if (!left) return failRedeem('兑换码的额度已用完')
        billing.addBonus(user.id, left, 'redeem', `兑换码 ${code.code}`)
        message = `已兑换 ${left.toLocaleString('zh-CN')} token`
      }
      d.db
        .prepare('INSERT INTO redemptions (code, user_id, at) VALUES (?, ?, ?)')
        .run(code.code, user.id, Date.now())
      d.codes.claimed(code, user.id)
      accounts.event('redeem', true, { userId: user.id, email: user.email, ip, detail: code.code })
      return json(200, { message, ...view(accounts.byId(user.id)!) })
    }

    if (route === 'POST /billing/checkout') {
      const method = str('method') as PayMethod
      if (!PAY_METHODS.includes(method)) return error(400, '不支持的支付方式')
      try {
        return json(200, { url: await d.payments.checkout(user, str('planId'), method) })
      } catch (err) {
        d.log('checkout failed:', (err as Error).message)
        return error(400, (err as Error).message)
      }
    }

    if (route === 'POST /billing/portal') {
      try {
        return json(200, { url: await d.payments.portal(user) })
      } catch (err) {
        return error(400, (err as Error).message)
      }
    }

    return error(404, 'not found')
  }

  return { handle, currentUser, sameOrigin }
}
