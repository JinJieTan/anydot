import { CircleUserRound, ExternalLink, Gift, LogOut } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { create } from 'zustand'
import type { AccountStatusDTO } from '../../../shared/ipc'
import { invoke } from '../lib/api'
import { useApp } from '../store/app'
import { Button, Input } from './ui'

/** The AnyDot account this desktop is signed in with; null until first read. */
export const useAccount = create<{
  status: AccountStatusDTO | null
  set: (s: AccountStatusDTO) => void
  refresh: () => Promise<void>
}>((set) => ({
  status: null,
  set: (status) => set({ status }),
  refresh: async () => {
    try {
      set({ status: await invoke('account.status') })
    } catch {
      set((s) => ({ status: s.status ?? { signedIn: false } }))
    }
  },
}))

const short = (n: number) =>
  n >= 100_000_000
    ? `${+(n / 100_000_000).toFixed(2)} 亿`
    : n >= 10_000
      ? `${+(n / 10_000).toFixed(1)} 万`
      : String(n)

/** Signs in through the browser; errors go to a toast. */
export function useLogin() {
  const [busy, setBusy] = useState(false)
  const notify = useApp((s) => s.notify)
  const set = useAccount((s) => s.set)
  const login = async () => {
    setBusy(true)
    try {
      set(await invoke('account.login'))
      notify('已登录')
      const app = useApp.getState()
      await Promise.all([app.loadProviders(), app.loadModels()])
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error')
    } finally {
      setBusy(false)
    }
  }
  return { busy, login }
}

/** Shown when the only provider is the built-in one and nobody is signed in. */
export function LoginNudge() {
  const status = useAccount((s) => s.status)
  const refresh = useAccount((s) => s.refresh)
  const onlyBuiltin = useApp((s) => s.providers.length > 0 && s.providers.every((p) => p.builtin))
  const { busy, login } = useLogin()
  useEffect(() => void refresh(), [refresh])
  if (!status || status.signedIn || !onlyBuiltin) return null
  return (
    <div className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-accent/30 bg-accent/10 px-4 py-3 text-sm">
      <span>AnyDot 默认服务需要登录账号，新用户有试用点数；对话仍只保存在本机。</span>
      <Button variant="primary" size="sm" loading={busy} onClick={() => void login()}>
        登录
      </Button>
    </div>
  )
}

/** The account card on the built-in provider's settings page. */
export function AccountPanel() {
  const status = useAccount((s) => s.status)
  const set = useAccount((s) => s.set)
  const refresh = useAccount((s) => s.refresh)
  const notify = useApp((s) => s.notify)
  const { busy, login } = useLogin()
  const [code, setCode] = useState('')
  const [working, setWorking] = useState<'redeem' | 'logout' | null>(null)

  useEffect(() => void refresh(), [refresh])

  const run = async (kind: 'redeem' | 'logout', fn: () => Promise<void>) => {
    setWorking(kind)
    try {
      await fn()
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error')
    } finally {
      setWorking(null)
    }
  }

  if (!status) return null
  if (!status.signedIn)
    return (
      <div className="mb-4 rounded-xl border border-line p-4">
        <div className="flex items-center gap-3">
          <CircleUserRound className="size-8 shrink-0 text-fg-faint" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium">还没有登录</div>
            <div className="text-xs text-fg-soft">
              在浏览器里登录 AnyDot 账号后，就能使用这个服务商；用量按账号的点数计算。
            </div>
          </div>
          <Button variant="primary" loading={busy} onClick={() => void login()}>
            登录
          </Button>
        </div>
      </div>
    )
  return (
    <div className="mb-4 space-y-3 rounded-xl border border-line p-4">
      <div className="flex items-center gap-3">
        <CircleUserRound className="size-8 shrink-0 text-fg-faint" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{status.email ?? '已登录'}</div>
          <div className="text-xs text-fg-soft">
            {status.offline
              ? '暂时连不上 AnyDot，登录状态已保留'
              : status.planName
                ? `${status.planName} · 到 ${new Date(status.paidUntil ?? 0).toLocaleDateString('zh-CN')}`
                : '未开通会员'}
          </div>
        </div>
        <Button
          variant="ghost"
          size="sm"
          loading={working === 'logout'}
          onClick={() =>
            void run('logout', async () => {
              set(await invoke('account.logout'))
              const app = useApp.getState()
              await Promise.all([app.loadProviders(), app.loadModels()])
            })
          }
        >
          <LogOut className="size-3.5" />
          退出登录
        </Button>
      </div>
      {status.available !== undefined && (
        <div className="flex items-baseline justify-between">
          <span className="text-sm text-fg-soft">可用点数</span>
          <span
            className={
              status.available <= 0 ? 'text-lg font-semibold text-red-600' : 'text-lg font-semibold'
            }
          >
            {status.available.toLocaleString()}
            <span className="ml-1 text-xs font-normal text-fg-soft">
              ≈ {short(status.available)}
            </span>
          </span>
        </div>
      )}
      <form
        className="flex gap-2"
        onSubmit={(e: FormEvent) => {
          e.preventDefault()
          void run('redeem', async () => {
            const r = await invoke('account.redeem', code)
            set(r)
            setCode('')
            notify(r.message)
          })
        }}
      >
        <Input
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="兑换码 XXXX-XXXX-XXXX-XXXX"
          autoComplete="off"
          spellCheck={false}
          className="font-mono"
        />
        <Button type="submit" loading={working === 'redeem'} disabled={!code.trim()}>
          <Gift className="size-3.5" />
          兑换
        </Button>
      </form>
      <button
        type="button"
        className="flex items-center gap-1 text-xs text-fg-soft hover:text-fg"
        onClick={() => void invoke('account.openWeb')}
      >
        <ExternalLink className="size-3" />
        在网页上购买套餐、管理账号
      </button>
    </div>
  )
}
