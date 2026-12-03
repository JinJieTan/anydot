import clsx from 'clsx'
import { Check, Sparkles } from 'lucide-react'
import { useState } from 'react'
import { api, type AccountView, type Method, type PublicPlan } from '../lib/api'
import { day, money, short } from '../lib/format'
import { errorText, useApp } from '../store'
import { Button, Modal } from './ui'

const METHOD: Record<Method, { label: string; hint: string }> = {
  card: { label: '银行卡', hint: '每月自动扣款，可随时取消' },
  alipay: { label: '支付宝', hint: '一次购买 1 个月，到期需再次购买' },
  wechat: { label: '微信支付', hint: '一次购买 1 个月，到期需再次购买' },
}

/** The top-right button: "升级" for free accounts, the plan's name for members. */
export function UpgradeButton({ onOpen }: { onOpen?: () => void }) {
  const account = useApp((s) => s.account)
  const config = useApp((s) => s.config)
  const open = useApp((s) => s.setUpgradeOpen)
  const hasPlans = (account?.plans.length ?? config?.plans.length ?? 0) > 0
  if (!account || !hasPlans) return null
  const e = account.entitlement
  return (
    <button
      type="button"
      onClick={() => {
        onOpen?.()
        open(true)
      }}
      className={clsx(
        'ml-auto flex min-w-0 max-w-36 h-11 items-center gap-1.5 rounded-full px-3.5 text-sm font-medium transition-colors',
        e.active
          ? 'border border-line bg-surface text-fg hover:bg-muted'
          : 'bg-accent text-white hover:bg-accent-strong',
      )}
    >
      <Sparkles className="size-3.5" />
      <span className="truncate">{e.active ? (e.plan?.name ?? '会员') : '升级'}</span>
    </button>
  )
}

/** Plan picker in the style of Claude's upgrade screen: cards side by side, one clear action each. */
export function UpgradeDialog({ onClose }: { onClose: () => void }) {
  const data = useApp((s) => s.account) as AccountView
  const config = useApp((s) => s.config)
  const e = data.entitlement
  const plans = data.plans.length ? data.plans : (config?.plans ?? [])
  const methods = data.methods
  const [method, setMethod] = useState<Method>(methods[0] ?? 'card')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')

  const go = async (key: string, path: string, body?: unknown) => {
    setBusy(key)
    setError('')
    try {
      const r = await api<{ url: string }>('POST', path, body)
      location.href = r.url
    } catch (err) {
      setError(errorText(err))
      setBusy(null)
    }
  }
  const buy = (p: PublicPlan) => go(p.id, '/billing/checkout', { planId: p.id, method })
  const portal = () => go('portal', '/billing/portal')

  const cols = Math.min(plans.length + 1, 3)
  const trial = config?.trialTokens ?? 0

  return (
    <Modal title="升级套餐" onClose={onClose} wide>
      <div className="space-y-5 p-5 sm:p-6">
        <div className="text-center">
          <h3 className="text-xl font-semibold">选择适合你的套餐</h3>
          <p className="mt-1 text-sm text-fg-soft">
            {e.active
              ? `当前：${e.plan?.name ?? '会员'} · ${e.autoRenew ? '下次扣款' : '到期'} ${day(e.paidUntil)}`
              : '每月固定点数，用完即止，不会额外扣费'}
          </p>
        </div>

        {methods.length > 0 && (
          <div className="mx-auto flex w-fit rounded-full border border-line bg-muted p-0.5 text-sm">
            {methods.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMethod(m)}
                className={clsx(
                  'rounded-full px-3.5 py-1 transition-colors',
                  method === m ? 'bg-surface font-medium shadow-sm' : 'text-fg-soft hover:text-fg',
                )}
              >
                {METHOD[m].label}
              </button>
            ))}
          </div>
        )}
        {methods.length > 0 && (
          <p className="-mt-3 text-center text-xs text-fg-faint">{METHOD[method].hint}</p>
        )}

        <div
          className={clsx(
            'grid gap-3',
            cols === 3 ? 'md:grid-cols-3' : cols === 2 ? 'md:grid-cols-2' : '',
          )}
        >
          <Card
            name="免费"
            price="0"
            currency="cny"
            free
            current={!e.active}
            features={[
              trial > 0 ? `注册赠送 ${short(trial)} 点试用` : '基础功能',
              '对话、生图按点数计费',
            ]}
            action={
              <Button disabled className="w-full">
                {!e.active ? '当前套餐' : '免费使用'}
              </Button>
            }
          />
          {plans.map((p) => {
            const current = e.active && e.plan?.id === p.id
            const viaPortal = e.autoRenew && method === 'card'
            let label = e.active ? `更换为 ${p.name}` : `升级到 ${p.name}`
            if (current) label = e.autoRenew ? '当前套餐' : '续费 1 个月'
            const disabled = !methods.length || (current && e.autoRenew)
            return (
              <Card
                key={p.id}
                name={p.name}
                price={String(p.price)}
                currency={p.currency}
                current={current}
                features={[
                  `每月 ${short(p.monthlyTokens)} 点`,
                  ...p.description
                    .split('\n')
                    .map((l) => l.trim())
                    .filter(Boolean),
                ]}
                action={
                  <Button
                    variant="primary"
                    className="w-full"
                    loading={busy === p.id}
                    disabled={disabled || (!!busy && busy !== p.id)}
                    onClick={() => void (viaPortal && !current ? portal() : buy(p))}
                  >
                    {label}
                  </Button>
                }
              />
            )
          })}
        </div>

        {!methods.length && (
          <p className="text-center text-xs text-fg-soft">在线支付暂未开放，可以使用兑换码开通。</p>
        )}
        {error && <p className="text-center text-sm text-red-600">{error}</p>}
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-fg-faint">
          {data.user.hasStripe && (
            <button
              type="button"
              className="underline-offset-2 hover:text-fg hover:underline"
              onClick={() => void portal()}
              disabled={!!busy}
            >
              {busy === 'portal' ? '正在打开…' : '管理订阅（换卡、取消续费、发票）'}
            </button>
          )}
          <span>点数每个周期重置，不结转；支付由 Stripe 安全处理</span>
        </div>
      </div>
    </Modal>
  )
}

function Card({
  name,
  price,
  currency,
  features,
  current,
  free,
  action,
}: {
  name: string
  price: string
  currency: string
  features: string[]
  current: boolean
  free?: boolean
  action: React.ReactNode
}) {
  return (
    <div
      className={clsx(
        'flex flex-col rounded-2xl border p-5',
        current ? 'border-accent ring-1 ring-accent' : 'border-line',
      )}
    >
      <div className="flex items-center justify-between">
        <span className="text-base font-semibold">{name}</span>
        {current && (
          <span className="rounded-full bg-accent/10 px-2 py-0.5 text-xs text-accent">当前</span>
        )}
      </div>
      <div className="mt-3 flex items-baseline gap-1">
        <span className="text-3xl font-semibold tracking-tight">
          {free ? '¥0' : money(Number(price), currency)}
        </span>
        <span className="text-sm text-fg-soft">/ 月</span>
      </div>
      <div className="my-4">{action}</div>
      <ul className="space-y-2 text-sm">
        {features.map((f) => (
          <li key={f} className="flex gap-2">
            <Check className="mt-0.5 size-4 shrink-0 text-accent" />
            <span className="min-w-0 break-words">{f}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
