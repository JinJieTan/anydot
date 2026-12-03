import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import { errorText } from '../store'
import { Button, Input, Modal } from '../components/ui'
import { Markdown } from '../components/Markdown'

export function ShareDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const [token, setToken] = useState<string | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const path = `/web/conversations/${id}/share`
  const link = token ? `${location.origin}${location.pathname}#/share/${token}` : ''
  useEffect(() => {
    const ctl = new AbortController()
    void api<{ token: string | null }>('GET', path, undefined, ctl.signal)
      .then((r) => setToken(r.token))
      .catch((err) => {
        if (!ctl.signal.aborted) setError(errorText(err))
      })
      .finally(() => {
        if (!ctl.signal.aborted) setBusy(false)
      })
    return () => ctl.abort()
  }, [path])
  const change = async () => {
    setBusy(true)
    setError('')
    try {
      const r = await api<{ token?: string }>(token ? 'DELETE' : 'POST', path)
      setToken(r.token ?? null)
      setCopied(false)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title="分享对话" onClose={onClose}>
      <div className="space-y-4 p-5 text-sm">
        <p>任何拿到链接的人都可以查看创建时的文字记录。附件、思考过程和后续消息仅自己可见。</p>
        {link && (
          <Input aria-label="分享链接" value={link} readOnly onFocus={(e) => e.target.select()} />
        )}
        {error && (
          <p role="alert" className="text-red-600">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button loading={busy} onClick={() => void change()}>
            {token ? '撤销链接' : '创建分享链接'}
          </Button>
          {link && (
            <Button
              variant="primary"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(link)
                  setCopied(true)
                } catch {
                  setError('请选中链接后复制')
                }
              }}
            >
              {copied ? '已复制' : '复制链接'}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  )
}

export function SharedChat({ token }: { token: string }) {
  const [data, setData] = useState<{
    title: string
    messages: { role: string; text: string }[]
  } | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    const ctl = new AbortController()
    void api<NonNullable<typeof data>>('GET', `/web/shared/${token}`, undefined, ctl.signal)
      .then(setData)
      .catch((err) => {
        if (!ctl.signal.aborted) setError(errorText(err))
      })
    return () => ctl.abort()
  }, [token])
  return (
    <main className="h-full overflow-auto">
      <article className="mx-auto max-w-3xl space-y-6 px-4 py-8">
        <a href="#/" className="text-sm text-fg-soft">
          返回 AnyDot
        </a>
        <h1 className="break-words text-2xl font-semibold">{data?.title || '分享的对话'}</h1>
        {error ? (
          <p role="alert">{error}</p>
        ) : !data ? (
          <p role="status">正在加载…</p>
        ) : (
          data.messages.map((m, i) => (
            <section key={i}>
              <h2 className="mb-1 text-sm text-fg-soft">{m.role === 'user' ? '用户' : '助手'}</h2>
              <div className="whitespace-pre-wrap break-words">
                {m.role === 'user' ? m.text : <Markdown text={m.text} shared />}
              </div>
            </section>
          ))
        )}
      </article>
    </main>
  )
}
