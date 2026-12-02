import { useCallback, useEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { api, RELAY, type AccountConfig, type AccountView } from '../lib/api'
import { short } from '../lib/format'
import { errorText, useApp } from '../store'
import { Button, Input } from './ui'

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

/** A Turnstile widget; `token` is '' until solved. Reset after each use: tokens are single-use. */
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
          theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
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

type Mode = 'login' | 'register' | 'reset'

/** Login, registration (emailed code) and password reset, in the middle of the page. */
export function AuthCard({ config }: { config: AccountConfig | null }) {
  const [mode, setMode] = useState<Mode>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [cooldown, setCooldown] = useState(0)
  const [widget, t] = useTurnstile(config?.turnstileSiteKey ?? '', mode)
  const setAccount = useApp((s) => s.setAccount)
  const notify = useApp((s) => s.notify)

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

  async function sendCode() {
    setError('')
    setInfo('')
    if (!email.trim()) return setError('请先填写邮箱')
    if (t.needed && !t.token) return setError('请先完成下面的人机验证，再获取验证码')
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
      setError(errorText(err))
    } finally {
      t.reset()
      setBusy(false)
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    if (mode === 'login' && t.needed && !t.token) return setError('请先完成人机验证')
    setBusy(true)
    try {
      const data =
        mode === 'login'
          ? await api<AccountView>('POST', '/auth/login', { email, password, turnstile: t.token })
          : await api<AccountView>('POST', mode === 'register' ? '/auth/register' : '/auth/reset', {
              email,
              code,
              password,
            })
      setAccount(data)
      notify(mode === 'register' ? '注册成功' : '已登录')
    } catch (err) {
      setError(errorText(err))
      if (mode === 'login') t.reset()
    } finally {
      setBusy(false)
    }
  }

  const title = mode === 'login' ? '登录 AnyDot' : mode === 'register' ? '注册 AnyDot' : '找回密码'
  return (
    <div className="flex h-full items-center justify-center overflow-y-auto p-4">
      <form onSubmit={submit} className="w-full max-w-sm space-y-3 py-8">
        <div className="mb-2 text-center">
          <img src="logo-mark.svg" alt="" className="mx-auto mb-3 size-12" />
          <h1 className="text-xl font-semibold">{title}</h1>
          <p className="mt-1 text-sm text-fg-soft">对话、生图，数据保存在你的账号里</p>
        </div>
        {mode === 'register' && !!config?.trialTokens && (
          <p className="rounded-lg bg-accent/10 px-3 py-2 text-sm text-accent">
            新用户注册送 {short(config.trialTokens)} 点试用
            {config.trialDays ? `（${config.trialDays} 天内有效）` : ''}
          </p>
        )}
        {config?.google && mode !== 'reset' && (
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
        />
        {!!config?.allowedDomains.length && mode !== 'login' && (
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
              {config?.registration !== false && (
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
    </div>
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
