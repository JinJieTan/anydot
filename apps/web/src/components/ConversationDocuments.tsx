import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../lib/api'
import { readDocument } from '../lib/import-document'
import { errorText } from '../store'
import { Button, Input, Modal } from './ui'

type Entry = { id: string; name: string }

function passages(content: string) {
  let page = ''
  const result: { text: string; page: string }[] = []
  for (const paragraph of content.split(/\n+/)) {
    if (/^(第 \d+ (?:页|张幻灯片)|工作表「.+」)$/.test(paragraph)) {
      page = paragraph
      continue
    }
    for (let offset = 0; offset < paragraph.length; offset += 900) {
      result.push({ text: paragraph.slice(offset, offset + 900), page })
    }
  }
  return result
}

export function ConversationDocuments({
  id,
  projectId,
  projectOnly = false,
  onClose,
  onQuote,
}: {
  id: string
  projectId?: string | null
  projectOnly?: boolean
  onClose: () => void
  onQuote?: (text: string) => void
}) {
  const [project, setProject] = useState(projectOnly)
  const base = project
    ? `/web/projects/${projectId}/documents`
    : `/web/conversations/${id}/documents`
  const [docs, setDocs] = useState<Entry[]>([])
  const [selected, select] = useState('')
  const [content, setContent] = useState('')
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(12)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const reader = useRef<AbortController | null>(null)
  const [retryFile, setRetryFile] = useState<File | null>(null)
  const [progress, setProgress] = useState('')
  useEffect(() => () => reader.current?.abort(), [])
  useEffect(() => {
    const ctl = new AbortController()
    void api<{ documents: Entry[] }>('GET', base, undefined, ctl.signal)
      .then((r) => {
        setDocs(r.documents)
        select(r.documents[0]?.id ?? '')
      })
      .catch((e) => {
        if (!ctl.signal.aborted) setError(errorText(e))
      })
    return () => ctl.abort()
  }, [base])
  useEffect(() => {
    setContent('')
    setQuery('')
    setLimit(12)
    if (!selected) return
    const ctl = new AbortController()
    void api<{ content: string }>('GET', `${base}/${selected}`, undefined, ctl.signal)
      .then((r) => setContent(r.content))
      .catch((e) => {
        if (!ctl.signal.aborted) setError(errorText(e))
      })
    return () => ctl.abort()
  }, [base, selected])
  const rows = useMemo(() => passages(content).map((r, i) => ({ ...r, number: i + 1 })), [content])
  const matches = rows.filter((r) => r.text.toLowerCase().includes(query.trim().toLowerCase()))
  const upload = async (file: File) => {
    const ctl = new AbortController()
    reader.current = ctl
    setBusy(true)
    setRetryFile(null)
    setProgress(`正在读取 ${file.name}`)
    setError('')
    try {
      const text = await readDocument(file, ctl.signal, (page, total) =>
        setProgress(`正在读取第 ${page} / ${total} 页`),
      )
      ctl.signal.throwIfAborted()
      reader.current = null
      setProgress('正在保存文档…')
      const doc = await api<Entry>('POST', base, {
        name: file.name,
        content: text.slice(text.indexOf('\n') + 1),
      })
      setDocs((list) => [doc, ...list])
      select(doc.id)
    } catch (e) {
      if (!ctl.signal.aborted) {
        setError(errorText(e))
        setRetryFile(file)
      }
    } finally {
      reader.current = null
      setProgress('')
      setBusy(false)
    }
  }
  const remove = async () => {
    if (
      !selected ||
      !window.confirm(project ? '从项目及其所有对话中删除该文档？' : '从这段对话中删除该文档？')
    )
      return
    setBusy(true)
    setError('')
    try {
      await api('DELETE', `${base}/${selected}`)
      const remaining = docs.filter((d) => d.id !== selected)
      setDocs(remaining)
      select(remaining[0]?.id ?? '')
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title={projectOnly ? '项目资料' : '对话资料'} wide onClose={onClose}>
      <div className="space-y-3 p-4">
        {projectId && !projectOnly && (
          <div className="flex gap-2" aria-label="资料范围">
            {[false, true].map((value) => (
              <Button
                key={String(value)}
                aria-pressed={project === value}
                disabled={busy}
                onClick={() => {
                  if (value === project) return
                  setRetryFile(null)
                  setDocs([])
                  select('')
                  setContent('')
                  setError('')
                  setProject(value)
                }}
              >
                {value ? '整个项目' : '本次对话'}
              </Button>
            ))}
          </div>
        )}
        <label className="block text-sm">
          添加文档
          <input
            className="mt-2 block w-full text-sm"
            type="file"
            accept=".pdf,.pptx,.docx,.txt,.md,.xlsx,.csv,.tsv,.log,.json"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void upload(file)
            }}
          />
        </label>
        {busy && (
          <div className="flex items-center gap-2">
            <p role="status">{progress || '处理中…'}</p>
            {reader.current && <Button onClick={() => reader.current?.abort()}>取消读取</Button>}
          </div>
        )}
        {retryFile && (
          <Button disabled={busy} onClick={() => void upload(retryFile)}>
            重试导入 {retryFile.name}
          </Button>
        )}
        {error && <p role="alert">{error}</p>}
        {!!docs.length && (
          <>
            <div className="flex items-center gap-2">
              <select
                aria-label="选择文档"
                className="min-w-0 flex-1 rounded bg-muted p-2"
                value={selected}
                onChange={(e) => select(e.target.value)}
              >
                {docs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
              <Button disabled={busy} onClick={() => void remove()}>
                删除
              </Button>
            </div>
            <Input
              aria-label="搜索原文"
              placeholder="搜索原文"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setLimit(12)
              }}
            />
            <p className="text-xs text-fg-soft">{matches.length} 个段落</p>
            {matches.slice(0, limit).map((r) => (
              <section key={r.number} className="space-y-2 rounded-xl border border-line p-3">
                <p className="text-xs text-fg-soft">
                  {r.page} §{r.number}
                </p>
                <p className="whitespace-pre-wrap break-words text-sm">{r.text}</p>
                {onQuote && (
                  <Button
                    onClick={() => {
                      onQuote(
                        `【${docs.find((d) => d.id === selected)?.name} ${r.page} §${r.number}】\n${r.text}`,
                      )
                      onClose()
                    }}
                  >
                    引用到提问
                  </Button>
                )}
              </section>
            ))}
            {matches.length > limit && (
              <Button onClick={() => setLimit(limit + 12)}>更多段落</Button>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
