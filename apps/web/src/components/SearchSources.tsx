import { SourceEvidence, evidenceText } from './SourceEvidence'
import { Globe } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import { errorText } from '../store'
import { Button, Input, Modal } from './ui'

import { Research, type ResearchProps } from './Research'

import type { WebSource as Source } from '../lib/api'
export function SearchSources({
  onInsert,
  online,
  onOnline,
  ...researchProps
}: ResearchProps & {
  onInsert: (text: string) => void
  online: boolean
  onOnline: (v: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        title="搜索资料"
        aria-label="搜索资料"
        onClick={() => setOpen(true)}
        className="rounded-lg p-2 text-fg-soft hover:bg-muted"
      >
        <Globe className="size-4" />
      </button>
      {open && (
        <SourceDialog
          {...researchProps}
          onClose={() => setOpen(false)}
          onInsert={onInsert}
          online={online}
          onOnline={onOnline}
        />
      )}
    </>
  )
}
function SourceDialog({
  onClose,
  onInsert,
  online,
  onOnline,
  ...researchProps
}: ResearchProps & {
  online: boolean
  onOnline: (v: boolean) => void
  onClose: () => void
  onInsert: (text: string) => void
}) {
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<{ provider: string; sources: Source[] } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const ctl = useRef<AbortController | null>(null)
  useEffect(() => () => ctl.current?.abort(), [])
  const search = async () => {
    if (!query.trim() || busy) return
    const request = new AbortController()
    ctl.current = request
    setBusy(true)
    setError('')
    setResult(null)
    try {
      setResult(await api('POST', '/web/search', { query }, request.signal))
    } catch (err) {
      if (!request.signal.aborted) setError(errorText(err))
    } finally {
      if (!request.signal.aborted) setBusy(false)
    }
  }
  return (
    <Modal title="搜索资料" onClose={onClose}>
      <div className="space-y-3 p-4">
        <button
          type="button"
          className="rounded-lg border border-line px-3 py-2 text-sm"
          onClick={() => {
            onOnline(!online)
            onClose()
          }}
        >
          {online ? '关闭联网提问' : '启用联网提问'}
        </button>
        <p className="text-xs text-fg-soft">
          联网提问会将问题发送给搜索服务，结合检索摘要生成回答。
        </p>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            void search()
          }}
        >
          <Input
            autoFocus
            aria-label="资料关键词"
            placeholder="输入要查证的关键词"
            maxLength={400}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <Button type="submit" disabled={!query.trim()} loading={busy}>
            搜索
          </Button>
        </form>
        <Research
          {...researchProps}
          insert={(text) => {
            onInsert(text)
            onClose()
          }}
        />
        {error && <p role="alert">{error}</p>}
        {result && (
          <>
            <p role="status" className="text-xs text-fg-soft">
              {result.provider} · {result.sources.length} 条结果
            </p>
            {result.sources.map((source, i) => (
              <div key={source.url} className="space-y-1 rounded-lg border border-line p-3">
                <a
                  href={source.url}
                  rel="noreferrer"
                  target="_blank"
                  className="font-medium underline"
                >
                  {i + 1}. {source.title}
                </a>
                <SourceEvidence source={source} />
              </div>
            ))}
            {!!result.sources.length && (
              <Button
                onClick={() => {
                  onInsert(
                    `请结合以下资料回答，并在引用处标注原文链接。\n\n${result.sources.map((s, i) => `[${i + 1}] ${s.title}\n${s.url}\n${evidenceText(s)}`).join('\n\n')}`,
                  )
                  onClose()
                }}
              >
                将来源加入提问
              </Button>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
