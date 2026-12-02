import clsx from 'clsx'
import { CircleUserRound, Gift, LogOut } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { create } from 'zustand'
import { PLACEHOLDER_KEY } from '../../../shared/default-provider-constants'
import type { AccountConfig, PublicPlan } from '../../../shared/ipc'
import { api as appApi } from '../lib/api'
import { useClientConfig } from '../lib/client-config'
import { useApp } from '../store/app'
import { applyKey, LLM_URL, readCode, RedeemButton, writeCode } from './Redeem'
import { Button, Input, Modal } from './ui'

/** The relay behind the default provider (…/ctl): accounts live there, same origin as the web app. */
const RELAY = LLM_URL.replace(/\/llm\/v1\/?$/, '')

type Method = 'card' | 'alipay' | 'wechat'

interface Entitlement {
  plan: { id: string; name: string } | null
  paidUntil: number
  active: boolean
  cycleEnd: number
  cycleQuota: number
  cycleUsed: number
  trialTokens: number
  trialExpiresAt: number
  bonusTokens: number
  available: number
  autoRenew: boolean
  subscriptionStatus: string | null
}

interface AccountView {
  user: {
    id: number
    email: string
    name: string
    hasPassword: boolean
    google: boolean
    hasStripe: boolean
  }
  entitlement: Entitlement
  payments: {
    id: number
    createdAt: number
    paidAt: number | null
    kind: string
    method: string
    amount: number
    currency: string
    status: string
    planName: string
  }[]
  plans: PublicPlan[]
  methods: Method[]
}

async function api<T = AccountView>(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<T> {
  const r = await fetch(`${RELAY}${path}`, {
    method,
    credentials: 'include',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const j = (await r.json().catch(() => ({}))) as T & { error?: string }
  if (!r.ok)
    throw Object.assign(new Error(j.error ?? `请求失败（${r.status}）`), { status: r.status })
  return j
}

/** The signed-in account; null when signed out, undefined while loading. */
const useAccount = create<{
  data: AccountView | null | undefined
  refresh: () => Promise<AccountView | null>
}>((set) => ({
  data: undefined,
  refresh: async () => {
    try {
      const data = await api('GET', '/account')
      set({ data })
      return data
    } catch (err) {
      if ((err as { status?: number }).status === 401) set({ data: null })
      else set((s) => ({ data: s.data ?? null }))
      return null
    }
  },
}))

/** After logging in: move a code redeemed the old way (browser-only) into the account. */
async function adoptLocalCode() {
  const code = readCode()
  if (!code) return
  try {
    const r = await api<{ message: string } & AccountView>('POST', '/account/redeem', { code })
    useAccount.setState({ data: r })
    useApp.getState().notify(`本机的兑换码已转入账号：${r.message}`)
  } catch {
    // Used up or already moved: nothing to carry over.
  }
  writeCode(null)
  await applyKey(PLACEHOLDER_KEY).catch(() => undefined)
}

export const short = (n: number) =>
  n >= 100_000_000
    ? `${+(n / 100_000_000).toFixed(2)} 亿`
    : n >= 10_000
      ? `${+(n / 10_000).toFixed(1)} 万`
      : String(n)
const day = (t: number) => new Date(t).toLocaleDateString('zh-CN')
const money = (amount: number, currency: string) => {
  try {
    return amount.toLocaleString('zh-CN', { style: 'currency', currency: currency.toUpperCase() })
  } catch {
    return `${amount} ${currency}`
  }
}
const METHOD: Record<Method, string> = { card: '银行卡', alipay: '支付宝', wechat: '微信支付' }

/**
 * The web app's account button. Falls back to the old redeem-code button when
 * the relay has no accounts (older relays).
 */
export function AccountButton({ className, cta }: { className?: string; cta?: boolean }) {
  const cfg = useClientConfig()
  const { data, refresh } = useAccount()
  const [open, setOpen] = useState(false)
  const notify = useApp((s) => s.notify)
  const handled = useRef(false)

  useEffect(() => {
    if (!cfg.account || cta) return
    void refresh().then((d) => d && adoptLocalCode())
  }, [cfg.account, cta, refresh])

  // Back from Google or Stripe.
  useEffect(() => {
    if (!cfg.account || cta || handled.current) return
    handled.current = true
    const params = new URLSearchParams(location.search)
    const clean = () => {
      for (const k of ['login', 'login_error', 'billing']) params.delete(k)
      const q = params.toString()
      history.replaceState(null, '', `${location.pathname}${q ? `?${q}` : ''}${location.hash}`)
    }
    const loginError = params.get('login_error')
    if (loginError) {
      notify(loginError, 'error')
      clean()
      setTimeout(() => setOpen(true))
    } else if (params.get('login') === 'ok') {
      clean()
      notify('已登录')
    } else if (params.get('billing') === 'success') {
      clean()
      notify('支付完成，正在确认…')
      // The webhook usually lands within seconds.
      let tries = 0
      const before = useAccount.getState().data?.payments[0]?.id
      const tick = () =>
        void refresh().then((d) => {
          if (d && d.payments[0]?.id !== before && d.payments[0]?.status === 'paid') {
            notify(`已开通：${d.entitlement.plan?.name ?? '会员'}`)
          } else if (++tries < 15) setTimeout(tick, 2000)
          else notify('支付结果还在确认中，稍后刷新看看；如已扣款未到账请联系客服', 'error')
        })
      tick()
    } else if (params.get('billing') === 'cancel') {
      clean()
    }
  }, [cfg.account, cta, notify, refresh])

  // Refresh the balance after each reply.
  useEffect(() => {
    if (!cfg.account || cta || !data) return
    const off = appApi.on('chat', (e) => {
      if (e.type === 'done') void refresh()
    })
    return off
  }, [cfg.account, cta, data, refresh])

  if (!cfg.loaded) return null
  if (!cfg.account) return <RedeemButton className={className} cta={cta} />
  const account = cfg.account
  const dialog =
    open &&
    (data ? (
      <AccountDialog data={data} config={account} onClose={() => setOpen(false)} />
    ) : (
      <LoginDialog config={account} onClose={() => setOpen(false)} />
    ))

  if (cta)
    return (
      <>
        <Button variant="primary" className={className} onClick={() => setOpen(true)}>
          <CircleUserRound className="size-4" />
          {data ? '我的账号' : account.trialTokens ? '登录领取试用' : '登录'}
        </Button>
        {dialog}
      </>
    )
  const e = data?.entitlement
  const low = e && e.available <= 0
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={
          data ? `${data.user.email} · 可用 ${e!.available.toLocaleString()} token` : '登录 / 注册'
        }
        className={clsx(
          'no-drag flex h-7 shrink-0 items-center gap-1.5 rounded-lg border border-line px-2.5 text-xs text-fg-soft hover:bg-muted hover:text-fg',
          low && 'text-red-600',
          !data && data !== undefined && 'border-accent/40 text-accent',
          className,
        )}
      >
        <CircleUserRound className="size-3.5" />
        {data === undefined
          ? '…'
          : data
            ? low
              ? '额度用完'
              : `剩 ${short(e!.available)}`
            : '登录'}
      </button>
      {dialog}
    </>
  )
}

// ── Turnstile ────────────────────────────────────────────────

declare global {
  interface Window {
    turnstile?: {
      render: (el: HTMLElement, opts: Record<string, unknown>) => string
      reset: (id: string) => void
      remove: (id: string) => void
    }
  }
}

let turnstileScript: Promise<void> | null = null
function loadTurnstile(): Promise<void> {
  turnstileScript ??= new Promise((resolve, reject) => {
    const s = document.createElement('script')
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
    s.async = true
    s.onload = () => resolve()
    s.onerror = () => {
      turnstileScript = null
      reject(new Error('人机验证加载失败，请检查网络后刷新'))
    }
    document.head.append(s)
  })
  return turnstileScript
}

/** A Turnstile widget; `token` is '' until solved. Call reset() after each use (tokens are single-use). */
function useTurnstile(siteKey: string, action: string) {
  const ref = useRef<HTMLDivElement>(null)
  const id = useRef<string | null>(null)
  const [token, setToken] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    if (!siteKey) return
    let cancelled = false
    loadTurnstile().then(
      () => {
        if (cancelled || !ref.current || !window.turnstile) return
        id.current = window.turnstile.render(ref.current, {
          sitekey: siteKey,
          action,
          theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
          language: 'zh-cn',
          callback: (t: string) => setToken(t),
          'expired-callback': () => setToken(''),
          'error-callback': () => setToken(''),
        })
      },
      (err: Error) => setError(err.message),
    )
    return () => {
      cancelled = true
      if (id.current) window.turnstile?.remove(id.current)
      id.current = null
      setToken('')
    }
  }, [siteKey, action])
  const reset = useCallback(() => {
    setToken('')
    if (id.current) window.turnstile?.reset(id.current)
  }, [])
  return [ref, { token, reset, needed: !!siteKey, error }] as const
}

function Turnstile({
  widget,
  needed,
  error,
}: {
  widget: RefObject<HTMLDivElement | null>
  needed: boolean
  error: string
}) {
  if (!needed) return null
  return (
    <div>
      <div ref={widget} className="min-h-[65px]" />
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  )
}

// ── login / register / reset ─────────────────────────────────

type Mode = 'login' | 'register' | 'reset'

function LoginDialog({ config, onClose }: { config: AccountConfig; onClose: () => void }) {
  const [mode, setMode] = useState<Mode>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [cooldown, setCooldown] = useState(0)
  // One widget per action: Cloudflare checks the action the token was made for.
  const action = mode === 'login' ? 'login' : mode
  const [widget, t] = useTurnstile(config.turnstileSiteKey, action)

  useEffect(() => {
    if (cooldown <= 0) return
    const id = setTimeout(() => setCooldown((c) => c - 1), 1000)
    return () => clearTimeout(id)
  }, [cooldown])

  const switchTo = (m: Mode) => {
    setMode(m)
    setError('')
    setInfo('')
    setCode('')
  }

  const ready = (msg: string) => {
    if (t.needed && !t.token) {
      setError(msg)
      return false
    }
    return true
  }

  async function sendCode() {
    setError('')
    setInfo('')
    if (!email.trim()) return setError('请先填写邮箱')
    if (!ready('请先完成下面的人机验证，再获取验证码')) return
    setBusy(true)
    try {
      const r = await api<{ message: string }>('POST', '/auth/send-code', {
        email,
        purpose: mode === 'reset' ? 'reset' : 'register',
        turnstile: t.token,
      })
      setInfo(r.message)
      setCooldown(60)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      t.reset()
      setBusy(false)
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    if (mode === 'login' && !ready('请先完成人机验证')) return
    setBusy(true)
    try {
      const data =
        mode === 'login'
          ? await api('POST', '/auth/login', { email, password, turnstile: t.token })
          : await api('POST', mode === 'register' ? '/auth/register' : '/auth/reset', {
              email,
              code,
              password,
            })
      useAccount.setState({ data })
      await adoptLocalCode()
      useApp.getState().notify(mode === 'register' ? '注册成功' : '已登录')
      onClose()
    } catch (err) {
      setError((err as Error).message)
      if (mode === 'login') t.reset()
    } finally {
      setBusy(false)
    }
  }

  const title = mode === 'login' ? '登录 AnyDot' : mode === 'register' ? '注册 AnyDot' : '找回密码'
  return (
    <Modal open onClose={onClose} title={title}>
      <form onSubmit={submit} className="space-y-3 p-5">
        {mode === 'register' && config.trialTokens > 0 && (
          <p className="rounded-lg bg-accent/10 px-3 py-2 text-sm text-accent">
            新用户注册送 {short(config.trialTokens)} token 试用额度
            {config.trialDays ? `（${config.trialDays} 天内有效）` : ''}
          </p>
        )}
        {config.google && mode !== 'reset' && (
          <>
            <a
              href={`${RELAY}/auth/google/start`}
              className="flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-line bg-surface text-sm font-medium hover:bg-muted"
            >
              <GoogleIcon />
              使用 Google {mode === 'register' ? '注册' : '登录'}
            </a>
            <div className="flex items-center gap-3 text-xs text-fg-faint">
              <span className="h-px flex-1 bg-line" />
              或用邮箱
              <span className="h-px flex-1 bg-line" />
            </div>
          </>
        )}
        <Input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="邮箱"
          autoComplete="email"
          required
          autoFocus
        />
        {config.allowedDomains.length > 0 && mode !== 'login' && (
          <p className="text-xs text-fg-faint">支持的邮箱：{config.allowedDomains.join('、')}</p>
        )}
        {mode !== 'login' && (
          <div className="flex gap-2">
            <Input
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="6 位验证码"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
            />
            <Button type="button" onClick={() => void sendCode()} disabled={busy || cooldown > 0}>
              {cooldown > 0 ? `${cooldown} 秒后重发` : '获取验证码'}
            </Button>
          </div>
        )}
        <Input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={mode === 'login' ? '密码' : '设置密码（至少 8 位）'}
          autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
          minLength={mode === 'login' ? undefined : 8}
          required
        />
        <Turnstile widget={widget} needed={t.needed} error={t.error} />
        {info && <p className="text-sm text-fg-soft">{info}</p>}
        {error && <p className="text-sm text-red-600">{error}</p>}
        <Button type="submit" variant="primary" className="w-full" loading={busy}>
          {mode === 'login' ? '登录' : mode === 'register' ? '注册并登录' : '重置密码并登录'}
        </Button>
        <div className="flex justify-between text-xs text-fg-soft">
          {mode === 'login' ? (
            <>
              <button type="button" className="hover:text-fg" onClick={() => switchTo('reset')}>
                忘记密码
              </button>
              {config.registration && (
                <button
                  type="button"
                  className="hover:text-fg"
                  onClick={() => switchTo('register')}
                >
                  没有账号？注册
                </button>
              )}
            </>
          ) : (
            <button type="button" className="hover:text-fg" onClick={() => switchTo('login')}>
              ← 返回登录
            </button>
          )}
        </div>
      </form>
    </Modal>
  )
}

function GoogleIcon() {
  return (
    <svg viewBox="0 0 48 48" className="size-4" aria-hidden>
      <path
        fill="#FFC107"
        d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"
      />
      <path
        fill="#FF3D00"
        d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"
      />
      <path
        fill="#4CAF50"
        d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"
      />
      <path
        fill="#1976D2"
        d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"
      />
    </svg>
  )
}

// ── signed in ────────────────────────────────────────────────

function AccountDialog({
  data,
  config,
  onClose,
}: {
  data: AccountView
  config: AccountConfig
  onClose: () => void
}) {
  const e = data.entitlement
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [code, setCode] = useState('')
  const notify = useApp((s) => s.notify)
  const plans = data.plans.length ? data.plans : config.plans
  const methods = data.methods

  async function go(key: string, fn: () => Promise<void>) {
    setBusy(key)
    setError('')
    try {
      await fn()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const buy = (planId: string, method: Method) =>
    go(`${planId}:${method}`, async () => {
      const r = await api<{ url: string }>('POST', '/billing/checkout', { planId, method })
      location.href = r.url
    })
  const portal = () =>
    go('portal', async () => {
      const r = await api<{ url: string }>('POST', '/billing/portal')
      location.href = r.url
    })
  const redeem = (ev: FormEvent) => {
    ev.preventDefault()
    void go('redeem', async () => {
      const r = await api<{ message: string } & AccountView>('POST', '/account/redeem', { code })
      useAccount.setState({ data: r })
      setCode('')
      notify(r.message)
    })
  }
  const logout = () =>
    go('logout', async () => {
      await api('POST', '/auth/logout')
      useAccount.setState({ data: null })
      onClose()
    })

  const [now] = useState(Date.now)
  const cyclePct = e.cycleQuota ? Math.min(100, (e.cycleUsed / e.cycleQuota) * 100) : 0
  const trialLeftDays = e.trialExpiresAt
    ? Math.max(0, Math.ceil((e.trialExpiresAt - now) / 86_400_000))
    : 0

  return (
    <Modal open onClose={onClose} title="我的账号">
      <div className="space-y-4 p-5">
        <div className="flex items-center gap-3">
          <CircleUserRound className="size-8 text-fg-faint" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium">{data.user.email}</div>
            <div className="text-xs text-fg-soft">
              {e.active
                ? `${e.plan?.name ?? '会员'} · ${e.autoRenew ? '自动续费，下次扣款' : '到期'} ${day(e.paidUntil)}`
                : '未开通会员'}
            </div>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void logout()}
            loading={busy === 'logout'}
          >
            <LogOut className="size-3.5" />
            退出
          </Button>
        </div>

        <div className="space-y-3 rounded-xl border border-line p-4">
          <div className="flex items-baseline justify-between">
            <span className="text-sm text-fg-soft">可用额度</span>
            <span className={clsx('text-lg font-semibold', e.available <= 0 && 'text-red-600')}>
              {e.available.toLocaleString()}{' '}
              <span className="text-xs font-normal text-fg-soft">token</span>
            </span>
          </div>
          {e.active && (
            <div>
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div className="h-full bg-accent" style={{ width: `${cyclePct}%` }} />
              </div>
              <div className="mt-1 flex justify-between text-xs text-fg-soft">
                <span>
                  本月已用 {short(e.cycleUsed)} / {short(e.cycleQuota)}
                </span>
                <span>{day(e.cycleEnd)} 重置</span>
              </div>
            </div>
          )}
          {(e.trialTokens > 0 || e.bonusTokens > 0) && (
            <div className="flex flex-wrap gap-x-4 text-xs text-fg-soft">
              {e.trialTokens > 0 && (
                <span>
                  试用 {short(e.trialTokens)}
                  {e.trialExpiresAt ? `（${trialLeftDays} 天后到期）` : ''}
                </span>
              )}
              {e.bonusTokens > 0 && <span>加油包 {short(e.bonusTokens)}</span>}
            </div>
          )}
        </div>

        {plans.length > 0 && (
          <div className="space-y-2">
            <div className="text-sm font-medium">{e.active ? '续费 / 更换套餐' : '开通会员'}</div>
            {!methods.length && (
              <p className="text-xs text-fg-soft">在线支付暂未开放，可以使用兑换码。</p>
            )}
            {plans.map((p) => (
              <div key={p.id} className="rounded-xl border border-line p-3">
                <div className="flex items-baseline justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium">{p.name}</div>
                    <div className="text-xs text-fg-soft">
                      每月 {short(p.monthlyTokens)} token
                      {p.description ? ` · ${p.description}` : ''}
                    </div>
                  </div>
                  <div className="shrink-0 text-sm font-semibold">
                    {money(p.price, p.currency)}
                    <span className="text-xs font-normal text-fg-soft"> / 月</span>
                  </div>
                </div>
                {methods.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {methods.map((m) => (
                      <Button
                        key={m}
                        size="sm"
                        variant={m === 'card' ? 'primary' : 'secondary'}
                        loading={busy === `${p.id}:${m}`}
                        disabled={!!busy || (m === 'card' && e.autoRenew)}
                        onClick={() => void buy(p.id, m)}
                        title={
                          m === 'card'
                            ? '每月自动扣款，可随时取消'
                            : '一次性购买 1 个月，到期需再次购买'
                        }
                      >
                        {m === 'card' ? '银行卡订阅（自动续费）' : `${METHOD[m]}买 1 个月`}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
            ))}
            {data.user.hasStripe && (
              <button
                type="button"
                className="text-xs text-fg-soft underline-offset-2 hover:text-fg hover:underline"
                onClick={() => void portal()}
                disabled={!!busy}
              >
                {busy === 'portal' ? '正在打开…' : '管理订阅（换卡、取消自动续费、发票）'}
              </button>
            )}
          </div>
        )}

        <form onSubmit={redeem} className="flex gap-2">
          <Input
            value={code}
            onChange={(ev) => setCode(ev.target.value)}
            placeholder="兑换码 XXXX-XXXX-XXXX-XXXX"
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
          />
          <Button type="submit" loading={busy === 'redeem'} disabled={!code.trim()}>
            <Gift className="size-3.5" />
            兑换
          </Button>
        </form>

        {error && <p className="text-sm text-red-600">{error}</p>}

        {data.payments.length > 0 && (
          <details className="text-xs text-fg-soft">
            <summary className="cursor-pointer">付款记录</summary>
            <div className="mt-2 space-y-1">
              {data.payments.map((p) => (
                <div key={p.id} className="flex justify-between gap-2">
                  <span>
                    {day(p.paidAt ?? p.createdAt)} {p.planName} ·{' '}
                    {METHOD[p.method as Method] ?? p.method}
                  </span>
                  <span>
                    {money(p.amount, p.currency)}{' '}
                    {p.status === 'paid' ? '' : p.status === 'refunded' ? '（已退款）' : '（失败）'}
                  </span>
                </div>
              ))}
            </div>
          </details>
        )}
      </div>
    </Modal>
  )
}
