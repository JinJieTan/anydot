import { advancedTools } from '../lib/advanced-tools'
import clsx from 'clsx'
import { CircleUserRound, Gift, LogOut } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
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

function Preferences() {
  const [value, setValue] = useState<{
    enabled: boolean
    notes: string
    remember: boolean
    autoRemember: boolean
    memories: { id: string; note: string; inferred?: number }[]
  } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const notify = useApp((s) => s.notify)
  useEffect(() => {
    const ctl = new AbortController()
    void api<NonNullable<typeof value>>('GET', '/web/preferences', undefined, ctl.signal)
      .then(setValue)
      .catch((e) => {
        if (!ctl.signal.aborted) setError(errorText(e))
      })
    return () => ctl.abort()
  }, [attempt])
  const save = async (clear: boolean) => {
    if (!value || busy) return
    setBusy(true)
    setError('')
    try {
      if (clear) {
        await api('DELETE', '/web/preferences')
        setValue({ enabled: false, notes: '', remember: false, autoRemember: false, memories: [] })
      } else await api('PATCH', '/web/preferences', value)
      notify(clear ? '已清除偏好' : '偏好已保存')
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <details className="rounded-xl border border-line p-4">
      <summary className="cursor-pointer text-sm font-medium">个性化偏好</summary>
      <div className="mt-3 space-y-3">
        {error && (
          <p role="alert">
            {error}{' '}
            <button
              onClick={() => {
                setError('')
                setAttempt((n) => n + 1)
              }}
            >
              重新读取
            </button>
          </p>
        )}
        {value && (
          <>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={!!value.enabled}
                onChange={(e) => setValue({ ...value, enabled: e.target.checked })}
              />
              在普通对话中使用我的偏好
            </label>
            <textarea
              aria-label="我的偏好"
              className="w-full rounded border border-line bg-surface p-2"
              rows={3}
              maxLength={4000}
              placeholder="例如，用中文回答，代码示例使用 TypeScript"
              value={value.notes ?? ''}
              onChange={(e) => setValue({ ...value, notes: e.target.value })}
            />
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={!!value.remember}
                onChange={(e) => setValue({ ...value, remember: e.target.checked, autoRemember: e.target.checked && value.autoRemember })}
              />
              跨对话记忆
            </label>
            <p className="text-xs text-fg-soft">
              开启并保存后，在普通对话中输入“记住：我喜欢简洁的回答”。最多保存 12 条，每条 200 字。
            </p>
            {advancedTools && value.remember && <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={!!value.autoRemember} onChange={(e) => setValue({ ...value, autoRemember: e.target.checked })} />
              自动记住我在普通对话中表达的语言、详略和单位偏好
            </label>}
            {value.memories?.map((memory) => (
              <div key={memory.id} className="flex items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 break-words">{memory.note}{!!memory.inferred && <small className="ml-2 text-fg-soft">自动记住</small>}</span>
                <Button
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true)
                    try {
                      await api('DELETE', `/web/memories/${memory.id}`)
                      setValue(
                        (v) =>
                          v && { ...v, memories: v.memories.filter((m) => m.id !== memory.id) },
                      )
                    } catch (e) {
                      setError(errorText(e))
                    } finally {
                      setBusy(false)
                    }
                  }}
                >
                  忘记
                </Button>
              </div>
            ))}
            <div className="flex gap-2">
              <Button disabled={busy} onClick={() => void save(false)}>
                保存偏好
              </Button>
              <Button
                disabled={
                  busy ||
                  !(value.notes || value.memories?.length || value.remember || value.enabled)
                }
                onClick={() => void save(true)}
              >
                清除偏好
              </Button>
            </div>
          </>
        )}
      </div>
    </details>
  )
}

export function AccountDialog({ onClose }: { onClose: () => void }) {
  const data = useApp((s) => s.account) as AccountView
  const config = useApp((s) => s.config)
  const setAccount = useApp((s) => s.setAccount)
  const notify = useApp((s) => s.notify)
  const openUpgrade = useApp((s) => s.setUpgradeOpen)
  const e = data.entitlement
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [code, setCode] = useState('')
  const plans = data.plans.length ? data.plans : (config?.plans ?? [])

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

        <Preferences />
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
          <Button
            variant="primary"
            className="w-full"
            onClick={() => {
              onClose()
              openUpgrade(true)
            }}
          >
            {e.active ? '续费 / 更换套餐' : '升级套餐'}
          </Button>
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
