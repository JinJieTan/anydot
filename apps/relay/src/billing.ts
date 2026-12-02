import { randomBytes } from 'node:crypto'
import type { UserRow } from './accounts'
import type { Db } from './db'
import { tx } from './db'

export interface Plan {
  id: string
  name: string
  description: string
  /** Minor units (分 / cents). */
  price: number
  currency: string
  monthlyTokens: number
  /** Models this plan may call; empty = the default provider's list. */
  models: string[]
  active: boolean
  sort: number
  stripeProduct: string | null
  stripePrice: string | null
  stripePriceKey: string | null
  createdAt: number
}

interface PlanRow {
  id: string
  name: string
  description: string
  price: number
  currency: string
  monthly_tokens: number
  models: string
  active: number
  sort: number
  stripe_product: string | null
  stripe_price: string | null
  stripe_price_key: string | null
  created_at: number
}

/** What a user has right now. */
export interface Entitlement {
  plan: { id: string; name: string } | null
  /** Membership end; 0 = none. */
  paidUntil: number
  active: boolean
  cycleEnd: number
  cycleQuota: number
  cycleUsed: number
  trialTokens: number
  trialExpiresAt: number
  bonusTokens: number
  /** Tokens usable now across all pools. */
  available: number
  /** A card subscription that renews by itself. */
  autoRenew: boolean
  subscriptionStatus: string | null
}

export const DAY = 86_400_000
export const MONTH = 30 * DAY
/** Zero-decimal currencies Stripe takes in whole units. */
const ZERO_DECIMAL = new Set([
  'jpy',
  'krw',
  'vnd',
  'clp',
  'pyg',
  'ugx',
  'xaf',
  'xof',
  'bif',
  'djf',
  'gnf',
  'kmf',
  'mga',
  'rwf',
  'vuv',
  'xpf',
])

export const toMinor = (amount: number, currency: string) =>
  ZERO_DECIMAL.has(currency) ? Math.round(amount) : Math.round(amount * 100)
export const fromMinor = (minor: number, currency: string) =>
  ZERO_DECIMAL.has(currency) ? minor : minor / 100

const toPlan = (r: PlanRow): Plan => ({
  id: r.id,
  name: r.name,
  description: r.description,
  price: r.price,
  currency: r.currency,
  monthlyTokens: r.monthly_tokens,
  models: JSON.parse(r.models) as string[],
  active: !!r.active,
  sort: r.sort,
  stripeProduct: r.stripe_product,
  stripePrice: r.stripe_price,
  stripePriceKey: r.stripe_price_key,
  createdAt: r.created_at,
})

export class Billing {
  constructor(private readonly db: Db) {}

  // ── plans ──────────────────────────────────────────────────

  plans(onlyActive = false): Plan[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM plans ${onlyActive ? 'WHERE active = 1' : ''} ORDER BY sort, created_at`,
      )
      .all() as unknown as PlanRow[]
    return rows.map(toPlan)
  }

  plan(id: string | null | undefined): Plan | undefined {
    if (!id) return undefined
    const r = this.db.prepare('SELECT * FROM plans WHERE id = ?').get(id) as PlanRow | undefined
    return r && toPlan(r)
  }

  planByPrice(price: string): Plan | undefined {
    const r = this.db.prepare('SELECT * FROM plans WHERE stripe_price = ?').get(price) as
      PlanRow | undefined
    return r && toPlan(r)
  }

  /** Creates or updates a plan from admin input; throws with a user-facing message. */
  savePlan(id: string | null, input: Record<string, unknown>): Plan {
    const cur = id ? this.plan(id) : undefined
    if (id && !cur) throw new Error('套餐不存在')
    const name = String(input.name ?? cur?.name ?? '')
      .trim()
      .slice(0, 40)
    if (!name) throw new Error('请填写套餐名称')
    const currency = String(input.currency ?? cur?.currency ?? 'cny')
      .trim()
      .toLowerCase()
    if (!/^[a-z]{3}$/.test(currency)) throw new Error('币种应该是 3 个字母，比如 cny、usd')
    let price = cur?.price ?? 0
    if (input.price !== undefined) {
      const n = Number(input.price)
      if (!Number.isFinite(n) || n <= 0 || n > 1_000_000) throw new Error('价格必须大于 0')
      price = toMinor(n, currency)
    }
    if (!price) throw new Error('请填写价格')
    let monthlyTokens = cur?.monthlyTokens ?? 0
    if (input.monthlyTokens !== undefined) {
      const n = Number(input.monthlyTokens)
      if (!Number.isInteger(n) || n < 1 || n > 1e13)
        throw new Error('每月额度必须是正整数（token）')
      monthlyTokens = n
    }
    if (!monthlyTokens) throw new Error('请填写每月额度')
    const models =
      input.models === undefined
        ? (cur?.models ?? [])
        : [
            ...new Set(
              (Array.isArray(input.models) ? input.models : String(input.models).split(/[\s,]+/))
                .map((m) => String(m).trim())
                .filter(Boolean),
            ),
          ].slice(0, 200)
    const description = String(input.description ?? cur?.description ?? '')
      .trim()
      .slice(0, 300)
    const active = input.active === undefined ? (cur?.active ?? true) : !!input.active
    const sort = input.sort === undefined ? (cur?.sort ?? 0) : Number(input.sort) || 0
    if (cur) {
      this.db
        .prepare(
          `UPDATE plans SET name = ?, description = ?, price = ?, currency = ?, monthly_tokens = ?,
             models = ?, active = ?, sort = ? WHERE id = ?`,
        )
        .run(
          name,
          description,
          price,
          currency,
          monthlyTokens,
          JSON.stringify(models),
          active ? 1 : 0,
          sort,
          cur.id,
        )
      return this.plan(cur.id)!
    }
    const newId = `p_${randomBytes(6).toString('hex')}`
    this.db
      .prepare(
        `INSERT INTO plans (id, name, description, price, currency, monthly_tokens, models, active, sort, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        newId,
        name,
        description,
        price,
        currency,
        monthlyTokens,
        JSON.stringify(models),
        active ? 1 : 0,
        sort,
        Date.now(),
      )
    return this.plan(newId)!
  }

  /** Plans that anyone bought are hidden instead of deleted. */
  deletePlan(id: string): 'deleted' | 'hidden' | 'missing' {
    const used = this.db
      .prepare(
        'SELECT 1 FROM payments WHERE plan_id = ? UNION SELECT 1 FROM users WHERE plan_id = ? LIMIT 1',
      )
      .get(id, id)
    if (used) {
      const r = this.db.prepare('UPDATE plans SET active = 0 WHERE id = ?').run(id)
      return r.changes ? 'hidden' : 'missing'
    }
    return this.db.prepare('DELETE FROM plans WHERE id = ?').run(id).changes ? 'deleted' : 'missing'
  }

  setStripeIds(planId: string, product: string, price: string, key: string) {
    this.db
      .prepare(
        'UPDATE plans SET stripe_product = ?, stripe_price = ?, stripe_price_key = ? WHERE id = ?',
      )
      .run(product, price, key, planId)
  }

  // ── entitlement ────────────────────────────────────────────

  /** Starts a new monthly quota cycle when the last one ended and membership continues. */
  private roll(u: UserRow, now = Date.now()): UserRow {
    if (u.paid_until <= now || u.cycle_end > now) return u
    let end = u.cycle_end || now
    while (end <= now) end += MONTH
    end = Math.min(end, u.paid_until)
    const quota = this.plan(u.plan_id)?.monthlyTokens ?? u.cycle_quota
    this.db
      .prepare('UPDATE users SET cycle_end = ?, cycle_used = 0, cycle_quota = ? WHERE id = ?')
      .run(end, quota, u.id)
    return { ...u, cycle_end: end, cycle_used: 0, cycle_quota: quota }
  }

  subscription(userId: number) {
    return this.db
      .prepare(
        `SELECT * FROM subscriptions WHERE user_id = ? AND status IN ('active', 'trialing', 'past_due', 'incomplete')
         ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(userId) as
      | {
          id: string
          plan_id: string | null
          status: string
          current_period_end: number
          cancel_at_period_end: number
        }
      | undefined
  }

  entitlement(user: UserRow, now = Date.now()): Entitlement {
    const u = this.roll(user, now)
    const active = u.paid_until > now
    const cycleLeft = active ? Math.max(0, u.cycle_quota - u.cycle_used) : 0
    const trialLive = u.trial_tokens > 0 && (!u.trial_expires_at || u.trial_expires_at > now)
    const plan = this.plan(u.plan_id)
    const sub = this.subscription(u.id)
    return {
      plan: active && u.plan_id ? { id: u.plan_id, name: plan?.name ?? '已下架套餐' } : null,
      paidUntil: u.paid_until,
      active,
      cycleEnd: active ? u.cycle_end : 0,
      cycleQuota: active ? u.cycle_quota : 0,
      cycleUsed: active ? u.cycle_used : 0,
      trialTokens: trialLive ? u.trial_tokens : 0,
      trialExpiresAt: u.trial_expires_at,
      bonusTokens: Math.max(0, u.bonus_tokens),
      available: cycleLeft + (trialLive ? u.trial_tokens : 0) + Math.max(0, u.bonus_tokens),
      autoRenew: !!sub && !sub.cancel_at_period_end,
      subscriptionStatus: sub?.status ?? null,
    }
  }

  /** Models this user may call; empty = whatever the default provider allows. */
  models(user: UserRow): string[] {
    if (user.paid_until <= Date.now()) return []
    return this.plan(user.plan_id)?.models ?? []
  }

  /** Charges tokens: this cycle's quota first, then trial, then bonus (which may go slightly negative). */
  charge(userId: number, tokens: number, usage = true) {
    tokens = Math.max(0, Math.round(tokens))
    tx(this.db, () => {
      const u = this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as
        UserRow | undefined
      if (!u) return
      const now = Date.now()
      const r = this.roll(u, now)
      let left = tokens
      let cycleUsed = r.cycle_used
      let trial = r.trial_tokens
      let bonus = r.bonus_tokens
      if (r.paid_until > now) {
        const take = Math.min(left, Math.max(0, r.cycle_quota - cycleUsed))
        cycleUsed += take
        left -= take
      }
      if (left && trial > 0 && (!r.trial_expires_at || r.trial_expires_at > now)) {
        const take = Math.min(left, trial)
        trial -= take
        left -= take
      }
      // A request may overrun what remained (one response at most): bonus first, else the cycle.
      if (left) {
        if (bonus > 0 || r.paid_until <= now) bonus -= left
        else cycleUsed += left
      }
      this.db
        .prepare(
          `UPDATE users SET cycle_used = ?, trial_tokens = ?, bonus_tokens = ?,
             total_tokens = total_tokens + ?, total_requests = total_requests + ? WHERE id = ?`,
        )
        .run(cycleUsed, trial, bonus, usage ? tokens : 0, usage ? 1 : 0, userId)
    })
  }

  private ledger(userId: number, kind: string, tokens: number, days: number, note: string) {
    this.db
      .prepare(
        'INSERT INTO ledger (user_id, at, kind, tokens, days, note) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(userId, Date.now(), kind, tokens, days, note.slice(0, 200))
  }

  /** Takes tokens away (admin), from the same pools in the same order as usage. */
  deduct(userId: number, tokens: number, note: string) {
    tx(this.db, () => {
      this.charge(userId, tokens, false)
      this.ledger(userId, 'admin', -tokens, 0, note)
    })
  }

  /** Adds permanent bonus tokens. */
  addBonus(userId: number, tokens: number, kind: string, note: string) {
    tx(this.db, () => {
      this.db
        .prepare('UPDATE users SET bonus_tokens = bonus_tokens + ? WHERE id = ?')
        .run(tokens, userId)
      this.ledger(userId, kind, tokens, 0, note)
    })
  }

  /**
   * Extends membership of `planId` by `days` (one-time payments, redeem codes,
   * admin grants). Already a member of the same plan: added on top; another
   * plan or none: switches now with a fresh cycle.
   */
  extend(userId: number, planId: string, days: number, kind: string, note: string) {
    const plan = this.plan(planId)
    if (!plan) throw new Error('套餐不存在')
    tx(this.db, () => {
      const u = this.db
        .prepare('SELECT * FROM users WHERE id = ?')
        .get(userId) as unknown as UserRow
      const now = Date.now()
      const ms = days * DAY
      if (u.paid_until > now && u.plan_id === planId) {
        this.db.prepare('UPDATE users SET paid_until = paid_until + ? WHERE id = ?').run(ms, userId)
      } else {
        const until = (u.paid_until > now ? u.paid_until : now) + ms
        this.db
          .prepare(
            `UPDATE users SET plan_id = ?, paid_until = ?, cycle_end = ?, cycle_quota = ?, cycle_used = 0 WHERE id = ?`,
          )
          .run(planId, until, Math.min(until, now + MONTH), plan.monthlyTokens, userId)
      }
      this.ledger(userId, kind, 0, days, `${plan.name}：${note}`)
    })
  }

  /** A paid subscription period: membership through `periodEnd`, fresh quota. */
  renew(userId: number, planId: string, periodEnd: number, note: string) {
    const plan = this.plan(planId)
    if (!plan) throw new Error('套餐不存在')
    tx(this.db, () => {
      // A day of grace for renewals that land a little late.
      const until = periodEnd + DAY
      this.db
        .prepare(
          `UPDATE users SET plan_id = ?, paid_until = MAX(paid_until, ?), cycle_end = ?, cycle_quota = ?, cycle_used = 0
           WHERE id = ?`,
        )
        .run(planId, until, until, plan.monthlyTokens, userId)
      this.ledger(
        userId,
        'subscription',
        0,
        Math.round((periodEnd - Date.now()) / DAY),
        `${plan.name}：${note}`,
      )
    })
  }

  /** Takes back `days` of membership (refunds, admin); never earlier than now. */
  shorten(userId: number, days: number, kind: string, note: string) {
    tx(this.db, () => {
      const now = Date.now()
      this.db
        .prepare(
          'UPDATE users SET paid_until = MAX(?, paid_until - ?), cycle_end = MIN(cycle_end, MAX(?, paid_until - ?)) WHERE id = ?',
        )
        .run(now, days * DAY, now, days * DAY, userId)
      this.ledger(userId, kind, 0, -days, note)
    })
  }

  ledgerOf(userId: number) {
    return this.db
      .prepare(
        'SELECT at, kind, tokens, days, note FROM ledger WHERE user_id = ? ORDER BY at DESC LIMIT 200',
      )
      .all(userId)
  }
}
