import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import { errorText } from '../store'
import { Button, Modal } from './ui'

import { CanvasData } from './CanvasData'
import { CanvasRunner } from './CanvasRunner'

type Version = { version: number; createdAt: number }
export function CanvasEditor({
  conversationId,
  messageId,
  original,
  onClose,
}: {
  conversationId: string
  messageId: string
  original: string
  onClose: () => void
}) {
  const base = `/web/conversations/${conversationId}/canvas/${messageId}`
  const [versions, setVersions] = useState<Version[]>([])
  const [selected, setSelected] = useState(0)
  const [draft, setDraft] = useState(original)
  const [saved, setSaved] = useState(original)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    const ctl = new AbortController()
    void (async () => {
      try {
        const list = await api<{ versions: Version[] }>('GET', base, undefined, ctl.signal)
        const latest = list.versions[0]?.version ?? 0
        const text = latest
          ? (
              await api<{ content: string }>(
                'GET',
                `${base}?version=${latest}`,
                undefined,
                ctl.signal,
              )
            ).content
          : original
        setVersions(list.versions)
        setSelected(latest)
        setDraft(text)
        setSaved(text)
        setLoaded(true)
      } catch (e) {
        if (!ctl.signal.aborted) setError(errorText(e))
      } finally {
        if (!ctl.signal.aborted) setBusy(false)
      }
    })()
    return () => ctl.abort()
  }, [base, original])
  const changeVersion = async (version: number) => {
    if (draft !== saved && !window.confirm('放弃未保存的修改并打开所选版本？')) return
    setBusy(true)
    setError('')
    try {
      const { content } = await api<{ content: string }>('GET', `${base}?version=${version}`)
      setSelected(version)
      setSaved(content)
      setDraft(content)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const save = async () => {
    setBusy(true)
    setError('')
    try {
      const v = await api<Version>('POST', base, {
        content: draft,
        baseVersion: versions[0]?.version ?? 0,
      })
      setVersions((list) => [v, ...list])
      setSelected(v.version)
      setSaved(draft)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const download = () => {
    const url = URL.createObjectURL(new Blob([draft], { type: 'text/markdown;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = '画布.md'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return (
    <Modal
      title="编辑画布"
      wide
      onClose={() => {
        if (draft === saved || window.confirm('放弃未保存的修改？')) onClose()
      }}
    >
      <div className="space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <select
            className="rounded bg-muted p-2 text-sm"
            aria-label="画布版本"
            value={selected}
            disabled={busy}
            onChange={(e) => void changeVersion(Number(e.target.value))}
          >
            {versions.map((v) => (
              <option key={v.version} value={v.version}>
                版本 {v.version}
              </option>
            ))}
            <option value={0}>原始回答</option>
          </select>
          <Button onClick={download}>导出 Markdown</Button>
        </div>
        <textarea
          aria-label="画布内容"
          className="block h-[48dvh] w-full resize-y rounded-xl border border-line bg-surface p-3 font-mono text-base"
          value={draft}
          maxLength={300000}
          disabled={busy || !loaded}
          onChange={(e) => setDraft(e.target.value)}
        />
        {loaded && <CanvasData append={(text) => setDraft((current) => current + text)} />}
        {loaded && <CanvasRunner draft={draft} />}
        {error && <p role="alert">{error}</p>}
        <Button
          disabled={
            !loaded || busy || (draft === saved && selected === (versions[0]?.version ?? 0))
          }
          onClick={() => void save()}
        >
          保存为新版本
        </Button>
      </div>
    </Modal>
  )
}
