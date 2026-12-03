import type { AccountSettings } from './account-settings'
import type { UserRow } from './accounts'
import type { Billing, Plan } from './billing'
import type { Db } from './db'
import { tx } from './db'
import { StripeApi, verifyWebhook, type StripeEvent } from './stripe'

export type PayMethod = 'card' | 'alipay' | 'wechat'
export const PAY_METHODS: PayMethod[] = ['card', 'alipay', 'wechat']

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {})
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const idOf = (v: unknown): string | null => str(v) ?? str(obj(v).id)
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

/**
 * Stripe checkout and its webhooks. Membership is only ever granted from a
 * verified webhook, never from the browser coming back to the success URL.
 */
export class Payments {
  constructor(
    private readonly db: Db,
    private readonly billing: Billing,
    private readonly settings: () => AccountSettings,
    /** Where the web app lives (ends in /). */
    private readonly appUrl: () => string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly log: (...a: unknown[]) => void = () => {},
  ) {}

  private api(): StripeApi {
    const key = this.settings().stripe.secretKey
    if (!key) throw new Error('暂未开通在线支付')
    return new StripeApi(key, this.fetchImpl)
  }

  methods(): PayMethod[] {
    const s = this.settings().stripe
    if (!s.secretKey || !s.webhookSecret) return []
    return PAY_METHODS.filter((m) => s[m])
  }

  /** Account info for the admin page's connection test. */
  async test(): Promise<string> {
    const acct = await this.api().call<Obj>('GET', '/account')
    const live = this.settings().stripe.secretKey.includes('_live_')
    const name =
      str(obj(obj(acct.settings).dashboard).display_name) ?? str(acct.email) ?? str(acct.id)
    return `连接成功：${name}（${live ? '正式' : '测试'}模式，国家 ${String(acct.country ?? '?')}，默认币种 ${String(acct.default_currency ?? '?')}）`
  }

  private async customer(user: UserRow): Promise<string> {
    if (user.stripe_customer) return user.stripe_customer
    const c = await this.api().call<Obj>(
      'POST',
      '/customers',
      { email: user.email, metadata: { user_id: user.id } },
      `customer-${user.id}`,
    )
    const id = String(c.id)
    this.db.prepare('UPDATE users SET stripe_customer = ? WHERE id = ?').run(id, user.id)
    return id
  }

  private async product(plan: Plan): Promise<string> {
    if (plan.stripeProduct) return plan.stripeProduct
    const p = await this.api().call<Obj>(
      'POST',
      '/products',
      { name: `AnyDot ${plan.name}`, metadata: { plan_id: plan.id } },
      `product-${plan.id}`,
    )
    this.billing.setStripeIds(
      plan.id,
      String(p.id),
      plan.stripePrice ?? '',
      plan.stripePriceKey ?? '',
    )
    return String(p.id)
  }

  /** The monthly recurring price for the plan's current amount, made on first use. */
  private async recurringPrice(plan: Plan): Promise<string> {
    const key = `${plan.price}:${plan.currency}`
    if (plan.stripePrice && plan.stripePriceKey === key) return plan.stripePrice
    const product = await this.product(plan)
    const price = await this.api().call<Obj>(
      'POST',
      '/prices',
      {
        product,
        currency: plan.currency,
        unit_amount: plan.price,
        recurring: { interval: 'month' },
        metadata: { plan_id: plan.id },
      },
      `price-${plan.id}-${key}`,
    )
    this.billing.setStripeIds(plan.id, product, String(price.id), key)
    return String(price.id)
  }

  /** A Stripe Checkout URL for this plan and method; throws with a user-facing message. */
  async checkout(user: UserRow, planId: string, method: PayMethod): Promise<string> {
    if (!this.methods().includes(method)) throw new Error('这种支付方式暂未开放')
    const plan = this.billing.plan(planId)
    if (!plan || !plan.active) throw new Error('套餐不存在或已下架')
    const sub = this.billing.subscription(user.id)
    if (method === 'card' && sub)
      throw new Error('你已经有一个银行卡自动续费订阅，可以在「管理订阅」里更换或取消')
    if (method !== 'card' && sub && !sub.cancel_at_period_end)
      throw new Error(
        '你开着银行卡自动续费，不需要再单独购买；如需改用支付宝/微信，请先在「管理订阅」里取消自动续费',
      )
    const customer = await this.customer(user)
    const app = this.appUrl()
    const metadata = { user_id: user.id, plan_id: plan.id, method }
    const common = {
      customer,
      // Upgrade sessions restrict payment methods to the one selected in the app.
      managed_payments: { enabled: false },
      client_reference_id: String(user.id),
      metadata,
      locale: 'auto',
      success_url: `${app}?billing=success`,
      cancel_url: `${app}?billing=cancel`,
    }
    let session: Obj
    if (method === 'card') {
      session = await this.api().call<Obj>('POST', '/checkout/sessions', {
        ...common,
        mode: 'subscription',
        allowed_payment_method_types: ['card'],
        line_items: [{ price: await this.recurringPrice(plan), quantity: 1 }],
        subscription_data: { metadata },
      })
    } else {
      session = await this.api().call<Obj>('POST', '/checkout/sessions', {
        ...common,
        mode: 'payment',
        allowed_payment_method_types: [method === 'wechat' ? 'wechat_pay' : 'alipay'],
        ...(method === 'wechat'
          ? { payment_method_options: { wechat_pay: { client: 'web' } } }
          : {}),
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: plan.currency,
              unit_amount: plan.price,
              product: await this.product(plan),
            },
          },
        ],
        payment_intent_data: { metadata, description: `AnyDot ${plan.name}（1 个月）` },
      })
      this.db
        .prepare(
          `INSERT INTO payments (user_id, plan_id, kind, method, amount, currency, status, months, stripe_session, created_at)
           VALUES (?, ?, 'one_time', ?, ?, ?, 'pending', 1, ?, ?)`,
        )
        .run(user.id, plan.id, method, plan.price, plan.currency, String(session.id), Date.now())
    }
    const url = str(session.url)
    if (!url) throw new Error('Stripe 没有返回支付链接')
    return url
  }

  /** Stripe's Customer Portal, for changing the card or cancelling auto-renewal. */
  async portal(user: UserRow): Promise<string> {
    if (!user.stripe_customer) throw new Error('还没有付款记录')
    const s = await this.api().call<Obj>('POST', '/billing_portal/sessions', {
      customer: user.stripe_customer,
      return_url: this.appUrl(),
    })
    return String(s.url)
  }

  // ── webhook ────────────────────────────────────────────────

  /** Handles a webhook request body; returns the HTTP status to answer. */
  async webhook(
    raw: Buffer,
    signature: string | undefined,
  ): Promise<{ status: number; message: string }> {
    const secret = this.settings().stripe.webhookSecret
    if (!secret) return { status: 503, message: 'webhook not configured' }
    let event: StripeEvent
    try {
      event = verifyWebhook(raw, signature, secret)
    } catch (err) {
      this.log('stripe webhook rejected:', (err as Error).message)
      return { status: 400, message: 'invalid signature' }
    }
    const fresh = this.db
      .prepare('INSERT OR IGNORE INTO stripe_events (id, type, at) VALUES (?, ?, ?)')
      .run(event.id, event.type, Date.now())
    if (!fresh.changes) return { status: 200, message: 'duplicate' }
    try {
      await this.handle(event)
      return { status: 200, message: 'ok' }
    } catch (err) {
      // Let Stripe retry it.
      this.db.prepare('DELETE FROM stripe_events WHERE id = ?').run(event.id)
      this.log(`stripe webhook ${event.type} ${event.id} failed:`, (err as Error).message)
      return { status: 500, message: 'error' }
    }
  }

  private userFor(customer: string | null, meta: Obj): UserRow | undefined {
    if (customer) {
      const u = this.db.prepare('SELECT * FROM users WHERE stripe_customer = ?').get(customer) as
        UserRow | undefined
      if (u) return u
    }
    const id = Number(meta.user_id)
    return id
      ? (this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined)
      : undefined
  }

  private async handle(event: StripeEvent) {
    const o = event.data.object
    switch (event.type) {
      case 'checkout.session.completed':
        if (o.mode === 'payment' && o.payment_status === 'paid') this.oneTimePaid(o)
        else if (o.mode === 'subscription') this.subscriptionStarted(o)
        return
      case 'checkout.session.async_payment_succeeded':
        return this.oneTimePaid(o)
      case 'checkout.session.async_payment_failed':
      case 'checkout.session.expired':
        this.db
          .prepare(`UPDATE payments SET status = ? WHERE stripe_session = ? AND status = 'pending'`)
          .run(event.type.endsWith('expired') ? 'expired' : 'failed', String(o.id))
        return
      case 'invoice.paid':
        return this.invoicePaid(o)
      case 'invoice.payment_failed':
        return this.invoiceFailed(o)
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
        return this.subscriptionChanged(o)
      case 'charge.refunded':
        return this.refunded(o)
    }
  }

  private oneTimePaid(s: Obj) {
    const meta = obj(s.metadata)
    const user = this.userFor(idOf(s.customer), meta)
    const planId = str(meta.plan_id)
    if (!user || !planId) throw new Error(`checkout ${String(s.id)}: unknown user or plan`)
    const intent = idOf(s.payment_intent)
    tx(this.db, () => {
      const now = Date.now()
      const existing = this.db
        .prepare('SELECT status, months FROM payments WHERE stripe_session = ?')
        .get(String(s.id)) as { status: string; months: number } | undefined
      if (existing?.status === 'paid') return
      if (existing) {
        this.db
          .prepare(
            `UPDATE payments SET status = 'paid', paid_at = ?, stripe_payment_intent = ?, amount = ?, currency = ? WHERE stripe_session = ?`,
          )
          .run(now, intent, num(s.amount_total), String(s.currency ?? ''), String(s.id))
      } else {
        this.db
          .prepare(
            `INSERT INTO payments (user_id, plan_id, kind, method, amount, currency, status, months, stripe_session,
               stripe_payment_intent, created_at, paid_at)
             VALUES (?, ?, 'one_time', ?, ?, ?, 'paid', 1, ?, ?, ?, ?)`,
          )
          .run(
            user.id,
            planId,
            String(meta.method ?? ''),
            num(s.amount_total),
            String(s.currency ?? ''),
            String(s.id),
            intent,
            now,
            now,
          )
      }
      this.billing.extend(
        user.id,
        planId,
        30 * (existing?.months ?? 1),
        'payment',
        '支付宝/微信购买 1 个月',
      )
    })
  }

  private subscriptionStarted(s: Obj) {
    const meta = obj(s.metadata)
    const user = this.userFor(idOf(s.customer), meta)
    const subId = idOf(s.subscription)
    if (!user || !subId) return
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO subscriptions (id, user_id, plan_id, status, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?)
         ON CONFLICT (id) DO NOTHING`,
      )
      .run(subId, user.id, str(meta.plan_id), now, now)
  }

  private invoiceParts(inv: Obj) {
    const parent = obj(obj(inv.parent).subscription_details)
    const legacy = obj(inv.subscription_details)
    const subId = idOf(parent.subscription) ?? idOf(inv.subscription)
    const meta = { ...obj(legacy.metadata), ...obj(parent.metadata) }
    const line = obj((obj(inv.lines).data as unknown[] | undefined)?.[0])
    const price = str(obj(obj(line.pricing).price_details).price) ?? idOf(line.price)
    const planId =
      str(meta.plan_id) ?? (price ? this.billing.planByPrice(price)?.id : undefined) ?? null
    const periodEnd = num(obj(line.period).end) * 1000
    const intent = idOf(inv.payment_intent)
    return { subId, meta, planId, periodEnd, intent }
  }

  private invoicePaid(inv: Obj) {
    const { subId, meta, planId, periodEnd, intent } = this.invoiceParts(inv)
    if (!subId) return
    const user = this.userFor(idOf(inv.customer), meta)
    if (!user || !planId || !periodEnd)
      throw new Error(`invoice ${String(inv.id)}: unknown user, plan or period`)
    tx(this.db, () => {
      const now = Date.now()
      const prev = this.db
        .prepare('SELECT status FROM payments WHERE stripe_invoice = ?')
        .get(String(inv.id)) as { status: string } | undefined
      if (prev?.status === 'paid') return
      this.db
        .prepare(
          `INSERT INTO payments (user_id, plan_id, kind, method, amount, currency, status, months, stripe_invoice,
             stripe_payment_intent, stripe_subscription, created_at, paid_at)
           VALUES (?, ?, 'subscription', 'card', ?, ?, 'paid', 1, ?, ?, ?, ?, ?)
           ON CONFLICT (stripe_invoice) DO UPDATE SET status = 'paid', paid_at = excluded.paid_at,
             amount = excluded.amount, stripe_payment_intent = excluded.stripe_payment_intent`,
        )
        .run(
          user.id,
          planId,
          num(inv.amount_paid),
          String(inv.currency ?? ''),
          String(inv.id),
          intent,
          subId,
          now,
          now,
        )
      this.billing.renew(
        user.id,
        planId,
        periodEnd,
        inv.billing_reason === 'subscription_create' ? '开通自动续费' : '自动续费',
      )
      this.db
        .prepare(
          `INSERT INTO subscriptions (id, user_id, plan_id, status, current_period_end, created_at, updated_at)
           VALUES (?, ?, ?, 'active', ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET plan_id = excluded.plan_id, current_period_end = excluded.current_period_end,
             status = CASE WHEN status IN ('canceled', 'incomplete_expired') THEN status ELSE 'active' END,
             updated_at = excluded.updated_at`,
        )
        .run(subId, user.id, planId, periodEnd, now, now)
    })
  }

  private invoiceFailed(inv: Obj) {
    const { subId, meta, planId } = this.invoiceParts(inv)
    if (!subId) return
    const user = this.userFor(idOf(inv.customer), meta)
    if (!user) return
    this.db
      .prepare(
        `INSERT INTO payments (user_id, plan_id, kind, method, amount, currency, status, stripe_invoice, stripe_subscription, created_at)
         VALUES (?, ?, 'subscription', 'card', ?, ?, 'failed', ?, ?, ?)
         ON CONFLICT (stripe_invoice) DO UPDATE SET status = CASE WHEN status = 'paid' THEN 'paid' ELSE 'failed' END`,
      )
      .run(
        user.id,
        planId,
        num(inv.amount_due),
        String(inv.currency ?? ''),
        String(inv.id),
        subId,
        Date.now(),
      )
  }

  private subscriptionChanged(s: Obj) {
    const meta = obj(s.metadata)
    const user = this.userFor(idOf(s.customer), meta)
    if (!user) return
    const item = obj((obj(s.items).data as unknown[] | undefined)?.[0])
    const price = idOf(item.price)
    const planId =
      str(meta.plan_id) ?? (price ? this.billing.planByPrice(price)?.id : undefined) ?? null
    const periodEnd = (num(s.current_period_end) || num(item.current_period_end)) * 1000
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO subscriptions (id, user_id, plan_id, status, current_period_end, cancel_at_period_end, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET plan_id = COALESCE(excluded.plan_id, plan_id), status = excluded.status,
           current_period_end = MAX(current_period_end, excluded.current_period_end),
           cancel_at_period_end = excluded.cancel_at_period_end, updated_at = excluded.updated_at`,
      )
      .run(
        String(s.id),
        user.id,
        planId,
        String(s.status ?? ''),
        periodEnd,
        s.cancel_at_period_end ? 1 : 0,
        now,
        now,
      )
  }

  private refunded(charge: Obj) {
    if (!charge.refunded) return // partial refunds are left to the admin
    const intent = idOf(charge.payment_intent)
    if (!intent) return
    const p = this.db
      .prepare(
        `SELECT id, user_id, kind, months, status FROM payments WHERE stripe_payment_intent = ?`,
      )
      .get(intent) as
      | { id: number; user_id: number | null; kind: string; months: number; status: string }
      | undefined
    if (!p) {
      this.log(
        `stripe refund for unknown payment intent ${intent}; adjust the user by hand if needed`,
      )
      return
    }
    if (p.status === 'refunded') return
    tx(this.db, () => {
      this.db.prepare(`UPDATE payments SET status = 'refunded' WHERE id = ?`).run(p.id)
      if (p.user_id)
        this.billing.shorten(p.user_id, 30 * p.months, 'refund', `退款（订单 #${p.id}）`)
    })
  }
}
