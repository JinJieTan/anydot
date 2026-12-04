import type { AccountSettingsStore } from './account-settings'
import type { Accounts, UserRow } from './accounts'
import { fromMinor, type Billing, type Plan } from './billing'
import type { Db } from './db'
import { tx } from './db'
import type { Mailer } from './mailer'
import type { Payments } from './payments'
import { testS3 } from './storage'
import type { UsageLog } from './usage-log'

export interface AdminUsersDeps {
  db: Db
  accounts: Accounts
  billing: Billing
  payments: Payments
  usage: UsageLog
  accountSettings: AccountSettingsStore
  mailer: Mailer
  publicUrl: () => string
  appUrl: () => string
  /** For tests; defaults to global fetch. */
  fetchImpl?: typeof fetch
}

type Json = (status: number, body: unknown) => boolean

const PAGE = 50
const page = (url: URL) => Math.max(1, Number(url.searchParams.get('page')) || 1)
const startOfDay = () => {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}
const startOfMonth = () => {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  d.setDate(1)
  return d.getTime()
}

const adminPlan = (p: Plan) => ({ ...p, price: fromMinor(p.price, p.currency) })

/** The admin API for users, requests, payments, plans and account settings. */
export function createAdminUsers(d: AdminUsersDeps) {
  const { db, accounts, billing } = d
  const one = <T>(sql: string, ...args: (string | number | null)[]) =>
    db.prepare(sql).get(...args) as T
  const all = (sql: string, ...args: (string | number | null)[]) => db.prepare(sql).all(...args)

  function userSummary(u: UserRow) {
    const e = billing.entitlement(u)
    return {
      id: u.id,
      email: u.email,
      name: u.name,
      status: u.status,
      note: u.note,
      createdAt: u.created_at,
      createdIp: u.created_ip,
      lastLoginAt: u.last_login_at,
      lastSeenAt: u.last_seen_at,
      lockedUntil: u.locked_until,
      hasPassword: !!u.password_hash,
      google: !!u.google_sub,
      stripeCustomer: u.stripe_customer,
      totalTokens: u.total_tokens,
      totalRequests: u.total_requests,
      entitlement: e,
    }
  }

  function overview() {
    const today = startOfDay()
    const month = startOfMonth()
    const now = Date.now()
    const revenue = all(
      `SELECT currency, SUM(amount) AS amount, COUNT(*) AS n FROM payments
       WHERE status = 'paid' AND paid_at >= ? GROUP BY currency`,
      month,
    ).map((r) => {
      const x = r as { currency: string; amount: number; n: number }
      return { currency: x.currency, amount: fromMinor(x.amount, x.currency), count: x.n }
    })
    const usageToday = one<{ requests: number; tokens: number; users: number }>(
      `SELECT COUNT(*) AS requests, COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens,
         COUNT(DISTINCT user_id) AS users FROM usage_log WHERE at >= ?`,
      today,
    )
    return {
      users: one<{ n: number }>('SELECT COUNT(*) AS n FROM users').n,
      newToday: one<{ n: number }>('SELECT COUNT(*) AS n FROM users WHERE created_at >= ?', today)
        .n,
      activeToday: usageToday.users,
      paying: one<{ n: number }>('SELECT COUNT(*) AS n FROM users WHERE paid_until > ?', now).n,
      autoRenew: one<{ n: number }>(
        `SELECT COUNT(DISTINCT user_id) AS n FROM subscriptions WHERE status IN ('active', 'trialing', 'past_due') AND cancel_at_period_end = 0`,
      ).n,
      revenueMonth: revenue,
      requestsToday: usageToday.requests,
      tokensToday: usageToday.tokens,
      loginFailsToday: one<{ n: number }>(
        `SELECT COUNT(*) AS n FROM auth_events WHERE type = 'login' AND ok = 0 AND at >= ?`,
        today,
      ).n,
      bans: (accounts.bans() as unknown[]).length,
    }
  }

  function listUsers(url: URL) {
    const q = (url.searchParams.get('q') ?? '').trim().toLowerCase()
    const status = url.searchParams.get('status') ?? ''
    const w: string[] = []
    const args: (string | number)[] = []
    if (q) {
      if (/^\d+$/.test(q)) {
        w.push('(id = ? OR email LIKE ?)')
        args.push(Number(q), `%${q}%`)
      } else {
        w.push('(email LIKE ? OR name LIKE ? OR note LIKE ?)')
        args.push(`%${q}%`, `%${q}%`, `%${q}%`)
      }
    }
    const now = Date.now()
    if (status === 'paying') {
      w.push('paid_until > ?')
      args.push(now)
    }
    if (status === 'free') {
      w.push('paid_until <= ?')
      args.push(now)
    }
    if (status === 'disabled') w.push(`status = 'disabled'`)
    if (status === 'locked') {
      w.push('locked_until > ?')
      args.push(now)
    }
    if (status === 'google') w.push('google_sub IS NOT NULL')
    const where = w.length ? `WHERE ${w.join(' AND ')}` : ''
    const p = page(url)
    const rows = all(
      `SELECT * FROM users ${where} ORDER BY id DESC LIMIT ? OFFSET ?`,
      ...args,
      PAGE,
      (p - 1) * PAGE,
    )
    const total = one<{ n: number }>(`SELECT COUNT(*) AS n FROM users ${where}`, ...args).n
    return {
      items: (rows as unknown as UserRow[]).map(userSummary),
      total,
      page: p,
      pageSize: PAGE,
    }
  }

  function userDetail(id: number) {
    const u = accounts.byId(id)
    if (!u) return null
    return {
      user: userSummary(u),
      sessions: accounts.sessions(id),
      ledger: billing.ledgerOf(id),
      payments: payments(new URL(`http://x/?user=${id}`)).items,
      subscriptions: all(
        'SELECT * FROM subscriptions WHERE user_id = ? ORDER BY updated_at DESC',
        id,
      ),
      usage: d.usage.list({ userId: id, pageSize: 50 }).items,
      usageSummary: d.usage.list({ userId: id, pageSize: 1 }).summary,
      events: all(
        'SELECT at, type, ok, ip, detail FROM auth_events WHERE user_id = ? ORDER BY at DESC LIMIT 50',
        id,
      ),
    }
  }

  function payments(url: URL) {
    const w: string[] = []
    const args: (string | number)[] = []
    const status = url.searchParams.get('status')
    const user = Number(url.searchParams.get('user'))
    if (status) {
      w.push('p.status = ?')
      args.push(status)
    } else w.push(`p.status != 'expired'`)
    if (user) {
      w.push('p.user_id = ?')
      args.push(user)
    }
    const where = w.length ? `WHERE ${w.join(' AND ')}` : ''
    const p = page(url)
    const items = all(
      `SELECT p.id, p.user_id AS userId, u.email, p.plan_id AS planId, COALESCE(pl.name, '') AS planName, p.kind, p.method,
         p.amount, p.currency, p.status, p.months, p.stripe_session AS session, p.stripe_invoice AS invoice,
         p.stripe_payment_intent AS paymentIntent, p.stripe_subscription AS subscription, p.created_at AS createdAt, p.paid_at AS paidAt
       FROM payments p LEFT JOIN users u ON u.id = p.user_id LEFT JOIN plans pl ON pl.id = p.plan_id
       ${where} ORDER BY p.created_at DESC LIMIT ? OFFSET ?`,
      ...args,
      PAGE,
      (p - 1) * PAGE,
    ).map((r) => {
      const x = r as { amount: number; currency: string }
      return { ...x, amount: fromMinor(x.amount, x.currency) }
    })
    const total = one<{ n: number }>(`SELECT COUNT(*) AS n FROM payments p ${where}`, ...args).n
    return {
      items,
      total,
      page: p,
      pageSize: PAGE,
      live: d.accountSettings.get().stripe.secretKey.includes('_live_'),
    }
  }

  function events(url: URL) {
    const w: string[] = []
    const args: (string | number)[] = []
    const type = url.searchParams.get('type')
    const ip = url.searchParams.get('ip')
    const ok = url.searchParams.get('ok')
    if (type) {
      w.push('type = ?')
      args.push(type)
    }
    if (ip) {
      w.push('ip = ?')
      args.push(ip)
    }
    if (ok === '0' || ok === '1') {
      w.push('ok = ?')
      args.push(Number(ok))
    }
    const where = w.length ? `WHERE ${w.join(' AND ')}` : ''
    const p = page(url)
    return {
      items: all(
        `SELECT * FROM auth_events ${where} ORDER BY at DESC LIMIT ? OFFSET ?`,
        ...args,
        PAGE,
        (p - 1) * PAGE,
      ),
      total: one<{ n: number }>(`SELECT COUNT(*) AS n FROM auth_events ${where}`, ...args).n,
      page: p,
      pageSize: PAGE,
      bans: accounts.bans(),
      topIps: all(
        `SELECT ip, COUNT(*) AS fails, COUNT(DISTINCT email) AS emails FROM auth_events
         WHERE type = 'login' AND ok = 0 AND at > ? GROUP BY ip ORDER BY fails DESC LIMIT 10`,
        Date.now() - 86_400_000,
      ),
    }
  }

  function settingsState() {
    let webhookUrl = ''
    let googleRedirect = ''
    if (d.publicUrl()) {
      webhookUrl = `${d.publicUrl()}/stripe/webhook`
      googleRedirect = `${d.publicUrl()}/auth/google/callback`
    }
    return {
      settings: d.accountSettings.view(),
      webhookUrl,
      googleRedirect,
      appUrl: d.appUrl(),
      methods: d.payments.methods(),
    }
  }

  /** Handles admin routes ("METHOD /path" below /admin/api); false when not one of ours. */
  return async function handle(
    route: string,
    body: Record<string, unknown>,
    url: URL,
    json: Json,
  ): Promise<boolean> {
    const err = (status: number, message: string) => json(status, { error: message })
    const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string) : '')
    const m = (re: RegExp) => re.exec(route)

    if (route === 'GET /overview2') return json(200, overview())
    if (route === 'GET /users') return json(200, listUsers(url))

    let r = m(/^(GET|PUT|DELETE) \/users\/(\d+)$/)
    if (r) {
      const id = Number(r[2])
      const u = accounts.byId(id)
      if (!u) return err(404, '用户不存在')
      if (r[1] === 'PUT') {
        const status =
          body.status === undefined ? u.status : body.status === 'disabled' ? 'disabled' : 'active'
        const note = body.note === undefined ? u.note : String(body.note).slice(0, 300)
        db.prepare(
          'UPDATE users SET status = ?, note = ?, locked_until = CASE WHEN ? THEN 0 ELSE locked_until END, failed_logins = CASE WHEN ? THEN 0 ELSE failed_logins END WHERE id = ?',
        ).run(status, note, body.unlock ? 1 : 0, body.unlock ? 1 : 0, id)
        if (status === 'disabled') accounts.endAllSessions(id)
        accounts.event('admin', true, {
          userId: id,
          email: u.email,
          detail: `状态 ${status}${body.unlock ? '，解除锁定' : ''}`,
        })
      }
      if (r[1] === 'DELETE') {
        if (billing.subscription(id))
          return err(400, '这个用户还有生效中的自动续费订阅，请先在 Stripe 后台取消')
        tx(db, () => {
          db.prepare('UPDATE usage_log SET user_id = NULL WHERE user_id = ?').run(id)
          db.prepare('DELETE FROM users WHERE id = ?').run(id)
        })
        accounts.event('admin', true, { email: u.email, detail: `删除用户 #${id}` })
        return json(200, {})
      }
      return json(200, userDetail(id))
    }

    r = m(/^POST \/users\/(\d+)\/(grant|logout-all)$/)
    if (r) {
      const id = Number(r[1])
      const u = accounts.byId(id)
      if (!u) return err(404, '用户不存在')
      if (r[2] === 'logout-all') {
        accounts.endAllSessions(id)
        return json(200, userDetail(id))
      }
      const note = str('note').trim().slice(0, 100) || '后台调整'
      const tokens = Number(body.tokens || 0)
      const days = Number(body.days || 0)
      if (!Number.isInteger(tokens) || Math.abs(tokens) > 1e12)
        return err(400, 'token 数量必须是整数')
      if (!Number.isInteger(days) || Math.abs(days) > 3650) return err(400, '天数必须是整数')
      if (!tokens && !days) return err(400, '请填写要调整的 token 或天数')
      try {
        if (tokens > 0) billing.addBonus(id, tokens, 'admin', note)
        if (tokens < 0) billing.deduct(id, -tokens, note)
        if (days > 0) {
          const planId = str('planId') || u.plan_id
          if (!planId) return err(400, '请选择套餐')
          billing.extend(id, planId, days, 'admin', note)
        }
        if (days < 0) billing.shorten(id, -days, 'admin', note)
      } catch (e) {
        return err(400, (e as Error).message)
      }
      accounts.event('admin', true, {
        userId: id,
        email: u.email,
        detail: `调整：${tokens} token，${days} 天（${note}）`,
      })
      return json(200, userDetail(id))
    }

    if (route === 'GET /usage') {
      const sp = url.searchParams
      const n = (k: string) => Number(sp.get(k)) || undefined
      let userId = n('user')
      const email = sp.get('email')?.trim().toLowerCase()
      if (email && !userId) {
        const u = one<{ id: number } | undefined>(
          'SELECT id FROM users WHERE email = ? OR email_key = ?',
          email,
          email,
        )
        if (!u)
          return json(200, {
            items: [],
            summary: { requests: 0, inputTokens: 0, outputTokens: 0, users: 0, errors: 0 },
            models: [],
            page: 1,
            pageSize: 50,
          })
        userId = u.id
      }
      return json(
        200,
        d.usage.list({
          userId,
          model: sp.get('model') || undefined,
          kind: sp.get('kind') || undefined,
          status: sp.get('status') || undefined,
          from: n('from'),
          to: n('to'),
          page: n('page'),
        }),
      )
    }

    if (route === 'GET /payments') return json(200, payments(url))

    if (route === 'GET /plans') return json(200, { items: billing.plans().map(adminPlan) })
    if (route === 'POST /plans') {
      try {
        billing.savePlan(null, body)
      } catch (e) {
        return err(400, (e as Error).message)
      }
      return json(200, { items: billing.plans().map(adminPlan) })
    }
    r = m(/^(PUT|DELETE) \/plans\/([\w-]+)$/)
    if (r) {
      if (r[1] === 'PUT') {
        try {
          billing.savePlan(r[2]!, body)
        } catch (e) {
          return err(400, (e as Error).message)
        }
        return json(200, { items: billing.plans().map(adminPlan) })
      }
      const out = billing.deletePlan(r[2]!)
      if (out === 'missing') return err(404, '套餐不存在')
      return json(200, { items: billing.plans().map(adminPlan), hidden: out === 'hidden' })
    }

    if (route === 'GET /auth-events') return json(200, events(url))
    if (route === 'POST /ip-bans') {
      const ip = str('ip').trim()
      const hours = Number(body.hours || 24)
      if (!ip || ip.length > 64) return err(400, '请填写 IP')
      if (!(hours > 0 && hours <= 24 * 365)) return err(400, '封禁时长不对')
      accounts.ban(ip, hours * 60 * 60_000, str('reason').slice(0, 100) || '后台手动封禁')
      return json(200, events(url))
    }
    r = m(/^DELETE \/ip-bans\/(.+)$/)
    if (r) {
      accounts.unban(decodeURIComponent(r[1]!))
      return json(200, events(url))
    }

    if (route === 'GET /account-settings') return json(200, settingsState())
    if (route === 'PUT /account-settings') {
      try {
        d.accountSettings.update(body)
      } catch (e) {
        return err(400, (e as Error).message)
      }
      return json(200, settingsState())
    }
    if (route === 'POST /smtp-test') {
      const to = str('to').trim()
      if (!/^[^@\s]+@[^@\s]+$/.test(to)) return err(400, '请填写收件邮箱')
      try {
        await d.mailer({
          to,
          subject: 'AnyDot 测试邮件',
          text: '这是一封来自 AnyDot 管理后台的测试邮件，收到说明发信配置正确。',
        })
      } catch (e) {
        return err(400, (e as Error).message)
      }
      return json(200, { message: `已发送到 ${to}` })
    }
    if (route === 'POST /media-test') {
      // Tests what the form holds, unsaved; a blank secret means the saved one.
      const saved = d.accountSettings.get().media
      const pick = (k: 'endpoint' | 'bucket' | 'accessKeyId' | 'secretAccessKey') => {
        const v = body[k]
        return typeof v === 'string' && v.trim() ? v.trim() : saved[k]
      }
      const cfg = {
        endpoint: pick('endpoint').replace(/\/+$/, ''),
        bucket: pick('bucket'),
        accessKeyId: pick('accessKeyId'),
        secretAccessKey: pick('secretAccessKey'),
      }
      if (!/^https:\/\//.test(cfg.endpoint)) return err(400, 'Endpoint 必须是 https 地址')
      if (!cfg.bucket || !cfg.accessKeyId || !cfg.secretAccessKey)
        return err(400, '请先填写 Bucket、Access Key ID 和 Secret Access Key')
      const r = await testS3(cfg, d.fetchImpl)
      const NAMES = { put: '写入', get: '读取', delete: '删除' } as const
      const detail = r.steps
        .map((s) => `${NAMES[s.step]}${s.ok ? `成功（${s.ms} ms）` : `失败：${s.error}`}`)
        .join('；')
      if (!r.ok) return json(400, { error: detail, steps: r.steps })
      return json(200, { message: `R2 可用：${detail}`, steps: r.steps })
    }
    if (route === 'POST /stripe-test') {
      try {
        return json(200, { message: await d.payments.test() })
      } catch (e) {
        return err(400, (e as Error).message)
      }
    }
    return false
  }
}
