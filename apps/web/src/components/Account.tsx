import clsx from 'clsx'
import { CircleUserRound, Gift, LogOut } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { api, type AccountView, type Method } from '../lib/api'
import { day, money, short } from '../lib/format'
import { errorText, useApp } from '../store'
import { Button, Input, Modal } from './ui'

const METHOD: Record<Method, string> = { card: '银行卡', alipay: '支付宝', wechat: '微信支付' }

/** The sidebar's account button: balance when signed in. */
export function AccountButton({ onOpen }: { onOpen: () => void }) {
  const account = useApp((s) => s.account)
  const e = account?.entitlement
  const low = !!e && e.available <= 0
  return (
    <button
      type="button"
      onClick={onOpen}
      className={clsx(
        'flex h-10 w-full items-center gap-2 rounded-lg px-2.5 text-left text-sm hover:bg-muted',
        low && 'text-red-600',
      )}
    >
      <CircleUserRound className="size-5 shrink-0 text-fg-faint" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm">{account?.user.email ?? '…'}</span>
        <span className="block text-xs text-fg-soft">
          {e ? (low ? '点数用完了' : `剩余 ${short(e.available)} 点`) : ''}
        </span>
      </span>
    </button>
  )
}

export function AccountDialog({ onClose }: { onClose: () => void }) {
  const data = useApp((s) => s.account) as AccountView
  const config = useApp((s) => s.config)
  const setAccount = useApp((s) => s.setAccount)
  const notify = useApp((s) => s.notify)
  const e = data.entitlement
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [code, setCode] = useState('')
  const plans = data.plans.length ? data.plans : (config?.plans ?? [])
  const methods = data.methods

  async function go(key: string, fn: () => Promise<void>) {
    setBusy(key)
    setError('')
    try {
      await fn()
    } catch (err) {
      setError(errorText(err))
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
      setAccount(r)
      setCode('')
      notify(r.message)
    })
  }
  const logout = () =>
    go('logout', async () => {
      await api('POST', '/auth/logout')
      setAccount(null)
      onClose()
    })

  const [now] = useState(Date.now)
  const cyclePct = e.cycleQuota ? Math.min(100, (e.cycleUsed / e.cycleQuota) * 100) : 0
  const trialLeftDays = e.trialExpiresAt
    ? Math.max(0, Math.ceil((e.trialExpiresAt - now) / 86_400_000))
    : 0

  return (
    <Modal title="我的账号" onClose={onClose}>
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
            <span className="text-sm text-fg-soft">可用点数</span>
            <span className={clsx('text-lg font-semibold', e.available <= 0 && 'text-red-600')}>
              {e.available.toLocaleString()}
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
                      每月 {short(p.monthlyTokens)} 点{p.description ? ` · ${p.description}` : ''}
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
