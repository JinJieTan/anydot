import clsx from 'clsx'
import { Ticket } from 'lucide-react'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import {
  DEFAULT_PROVIDER_NAME,
  DEFAULT_PROVIDER_URL,
  PLACEHOLDER_KEY,
} from '../../../shared/default-provider-constants'
import { api, invoke } from '../lib/api'
import { useApp } from '../store/app'
import { Button, Input, Modal } from './ui'

/** VITE_DEFAULT_LLM_URL points at a local relay in dev, as in the web worker. */
export const LLM_URL = (import.meta.env.VITE_DEFAULT_LLM_URL as string | undefined) ?? DEFAULT_PROVIDER_URL
const REDEEM_URL = LLM_URL.replace(/\/v1\/?$/, '/redeem')
const STORE_KEY = 'anydot.redeemCode'
/** Tells every redeem button on the page that the code changed. */
const CHANGED = 'anydot:redeem'

interface Status {
  code: string
  quota: number
  used: number
  remaining: number
  enabled: boolean
}

export const readCode = () => {
  try {
    return localStorage.getItem(STORE_KEY)
  } catch {
    return null
  }
}
export const writeCode = (code: string | null) => {
  try {
    if (code) localStorage.setItem(STORE_KEY, code)
    else localStorage.removeItem(STORE_KEY)
  } catch {
    // Private mode: the code still works as the provider key, only the badge forgets it.
  }
  window.dispatchEvent(new Event(CHANGED))
}

const dash = (c: string) => c.replace(/(.{4})(?=.)/g, '$1-')
function short(n: number): string {
  if (n >= 100_000_000) return `${+(n / 100_000_000).toFixed(2)} 亿`
  if (n >= 10_000) return `${+(n / 10_000).toFixed(1)} 万`
  return String(n)
}

async function check(code: string): Promise<Status> {
  const r = await fetch(REDEEM_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  })
  const j = (await r.json().catch(() => null)) as (Status & { error?: { message?: string } }) | null
  if (!r.ok || !j) throw new Error(j?.error?.message ?? `兑换失败（${r.status}）`)
  return j
}

/** Puts the code (or the placeholder) on the default provider, creating it if the user deleted it. */
export async function applyKey(apiKey: string) {
  const providers = await invoke('providers.list')
  const p = providers.find((x) => x.baseUrl.replace(/\/+$/, '') === LLM_URL)
  if (p) {
    await invoke('providers.update', p.id, { apiKey, enabled: true })
  } else if (apiKey !== PLACEHOLDER_KEY) {
    const created = await invoke('providers.create', {
      name: DEFAULT_PROVIDER_NAME,
      baseUrl: LLM_URL,
      type: 'auto',
      apiKey,
    })
    await invoke('providers.syncModels', created.id).catch(() => undefined)
  }
  const app = useApp.getState()
  await Promise.all([app.loadProviders(), app.loadModels()])
}

/**
 * A redeemed code lives in this browser's localStorage; the provider holding
 * it can go missing (deleted, site data partly cleared). Put it back.
 */
async function ensureProvider(code: string) {
  const providers = await invoke('providers.list')
  if (!providers.some((x) => x.baseUrl.replace(/\/+$/, '') === LLM_URL)) await applyKey(code)
}

/**
 * The web app's "兑换码" button: redeem a code for the default provider and
 * see what's left. `cta` is the large variant for the no-provider screen.
 */
export function RedeemButton({ className, cta }: { className?: string; cta?: boolean }) {
  const [status, setStatus] = useState<Status | null>(null)
  const [open, setOpen] = useState(false)

  const refresh = useCallback(async () => {
    const code = readCode()
    if (!code) return
    // Keep showing the last known state when the check fails.
    return check(code).then(
      (s) => {
        setStatus(s)
        return s
      },
      () => null,
    )
  }, [])

  useEffect(() => {
    if (cta) return
    void refresh().then((s) => {
      if (s?.enabled && s.remaining > 0) void ensureProvider(s.code).catch(() => undefined)
    })
    const onChanged = () => (readCode() ? void refresh() : setStatus(null))
    window.addEventListener(CHANGED, onChanged)
    const off = api.on('chat', (e) => {
      if (e.type === 'done') void refresh()
    })
    return () => {
      window.removeEventListener(CHANGED, onChanged)
      off()
    }
  }, [refresh, cta])

  const low = status && (!status.enabled || status.remaining <= 0)
  const dialog = open && (
    <RedeemDialog
      status={status}
      onClose={() => setOpen(false)}
      onChange={setStatus}
      refresh={refresh}
    />
  )
  if (cta)
    return (
      <>
        <Button variant="primary" className={className} onClick={() => setOpen(true)}>
          <Ticket className="size-4" />
          输入兑换码
        </Button>
        {dialog}
      </>
    )
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={status ? `兑换码剩余 ${status.remaining.toLocaleString()} token` : '输入兑换码'}
        className={clsx(
          'no-drag flex h-7 shrink-0 items-center gap-1.5 rounded-lg border border-line px-2.5 text-xs text-fg-soft hover:bg-muted hover:text-fg',
          low && 'text-red-600',
          className,
        )}
      >
        <Ticket className="size-3.5" />
        {status ? (status.enabled ? `剩 ${short(status.remaining)}` : '已停用') : '兑换码'}
      </button>
      {dialog}
    </>
  )
}

/** Mounted only while open, so each opening starts with an empty form. */
function RedeemDialog({
  status,
  onClose,
  onChange,
  refresh,
}: {
  status: Status | null
  onClose: () => void
  onChange: (s: Status | null) => void
  refresh: () => Promise<unknown>
}) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    void refresh()
  }, [refresh])

  async function redeem(e: FormEvent) {
    e.preventDefault()
    if (!code.trim()) return
    setBusy(true)
    setError('')
    try {
      const s = await check(code)
      if (!s.enabled) throw new Error('这个兑换码已被停用')
      if (s.remaining <= 0) throw new Error('这个兑换码的额度已用完')
      await applyKey(s.code)
      writeCode(s.code)
      onChange(s)
      onClose()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    setBusy(true)
    try {
      await applyKey(PLACEHOLDER_KEY)
      writeCode(null)
      onChange(null)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const pct = status ? Math.min(100, (status.used / Math.max(1, status.quota)) * 100) : 0
  return (
    <Modal open onClose={onClose} title="兑换码">
      <div className="space-y-4 p-5">
        {status && (
          <div className="rounded-xl border border-line p-4">
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-mono text-sm">{dash(status.code)}</span>
              <span className={clsx('text-xs', status.enabled ? 'text-fg-soft' : 'text-red-600')}>
                {status.enabled ? (status.remaining > 0 ? '使用中' : '额度已用完') : '已停用'}
              </span>
            </div>
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-muted">
              <div className="h-full bg-accent" style={{ width: `${pct}%` }} />
            </div>
            <div className="mt-2 flex justify-between text-xs text-fg-soft">
              <span>已用 {status.used.toLocaleString()} token</span>
              <span>
                剩余 {status.remaining.toLocaleString()} / {status.quota.toLocaleString()}
              </span>
            </div>
          </div>
        )}
        <p className="text-sm text-fg-soft">
          {status
            ? '输入新的兑换码可以替换当前的码。'
            : `输入兑换码后，就可以用「${DEFAULT_PROVIDER_NAME}」服务商聊天，用量从兑换码的额度里扣。`}
        </p>
        <form onSubmit={redeem} className="flex gap-2">
          <Input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="XXXX-XXXX-XXXX-XXXX"
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
            autoFocus
          />
          <Button type="submit" variant="primary" loading={busy} disabled={!code.trim()}>
            兑换
          </Button>
        </form>
        {error && <p className="text-sm text-red-600">{error}</p>}
        {status && (
          <div className="flex justify-end">
            <Button variant="ghost" size="sm" onClick={() => void remove()} disabled={busy}>
              移除兑换码
            </Button>
          </div>
        )}
      </div>
    </Modal>
  )
}
