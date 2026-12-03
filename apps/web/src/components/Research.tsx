import { SourceEvidence, evidenceText } from './SourceEvidence'
import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import { errorText } from '../store'
import type { ResearchDraft } from '../lib/drafts'
import { Button } from './ui'

type Step = ResearchDraft['steps'][number]
type Evidence = NonNullable<Step['sources']>[number]
export interface ResearchProps {
  conversationId?: string
  research?: ResearchDraft
  onResearch: (draft: ResearchDraft) => void
}
export function Research({
  insert,
  conversationId,
  research,
  onResearch,
}: ResearchProps & { insert: (text: string) => void }) {
  const { plan, steps, chosen } = research ?? { plan: '', steps: [], chosen: [] }
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  const queries = Array.from(
    new Set(
      plan
        .split('\n')
        .map((q) => q.trim())
        .filter(Boolean),
    ),
  )
  const valid = queries.length > 0 && queries.length <= 6 && queries.every((q) => q.length <= 400)
  const collect = async () => {
    if (!valid || active.current) return
    const ctl = new AbortController()
    active.current = ctl
    setBusy(true)
    const progress: Step[] = queries.map(
      (query) => steps.find((s) => s.query === query && s.sources?.length) ?? { query },
    )
    onResearch({ plan, steps: [...progress], chosen })
    try {
      for (const [index, step] of progress.entries()) {
        if (step.sources?.length) continue
        setStatus(`正在检索 ${index + 1} / ${progress.length}`)
        try {
          const result = await api<{ sources: Evidence[] }>(
            'POST',
            '/web/search',
            { query: step.query },
            ctl.signal,
          )
          if (ctl.signal.aborted) break
          progress[index] = {
            ...step,
            sources: result.sources,
            error: result.sources.length ? undefined : '未找到资料',
          }
        } catch (e) {
          if (ctl.signal.aborted) break
          progress[index] = { ...step, error: errorText(e) }
        }
        onResearch({ plan, steps: [...progress], chosen })
      }
    } finally {
      active.current = null
      setBusy(false)
      setStatus(
        ctl.signal.aborted ? '已停止，可继续未完成的步骤' : '检索已结束，请打开原文核对并选择来源',
      )
    }
  }
  const report = () => {
    const notes = steps
      .map((step) => {
        const evidence = step.sources?.filter((s) => chosen.includes(s.url)) ?? []
        return `${step.query}\n${evidence.length ? evidence.map((s) => `${s.title}\n${s.url}\n${evidenceText(s)}`).join('\n\n') : '此问题暂无选定来源'}`
      })
      .join('\n\n')
    insert(
      `请按以下子问题整理研究报告，区分证据与推断，标注来源链接，并说明哪些问题缺乏证据。\n\n${notes}`,
    )
  }
  return (
    <details className="space-y-3 rounded-lg border border-line p-3">
      <summary className="cursor-pointer">多步研究</summary>
      <label className="block text-sm">
        研究计划，每行一个子问题，最多六个
        <textarea
          className="mt-2 block min-h-24 w-full rounded-lg border border-line bg-surface p-2"
          disabled={busy}
          maxLength={2406}
          value={plan}
          onChange={(e) => {
            onResearch({ plan: e.target.value, steps: [], chosen: [] })
            setStatus('')
          }}
        />
      </label>
      <Button
        disabled={!valid}
        onClick={busy ? () => active.current?.abort() : () => void collect()}
      >
        {busy ? '停止检索' : steps.length ? '继续或重试检索' : '执行研究计划'}
      </Button>
      {conversationId && (
        <BackgroundResearch
          key={conversationId}
          id={conversationId}
          queries={queries}
          valid={valid && !busy}
          restore={(steps) => {
            onResearch({
              plan: steps.map((s) => s.query).join('\n'),
              steps,
              chosen: chosen.filter((url) =>
                steps.some((s) => s.sources?.some((source) => source.url === url)),
              ),
            })
          }}
        />
      )}
      {status && (
        <p role="status" className="text-sm text-fg-soft">
          {status}
        </p>
      )}
      {steps.map((s, i) => (
        <section key={s.query} className="space-y-2">
          <h3 className="break-words text-sm font-medium">
            {i + 1}. {s.query}
          </h3>
          {s.error && <p className="text-sm text-red-600">{s.error}</p>}
          {s.sources?.map((source) => (
            <div key={source.url} className="space-y-1 rounded bg-muted p-2 text-sm">
              <label className="flex gap-2">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={chosen.includes(source.url)}
                  onChange={(e) =>
                    onResearch({
                      plan,
                      steps,
                      chosen: e.target.checked
                        ? [...chosen, source.url]
                        : chosen.filter((url) => url !== source.url),
                    })
                  }
                />
                采用来源
              </label>
              <a className="underline" href={source.url} target="_blank" rel="noreferrer">
                {source.title}
              </a>
              <SourceEvidence source={source} />
            </div>
          ))}
        </section>
      ))}
      {!!chosen.length && (
        <Button disabled={busy} onClick={report}>
          将研究资料加入提问
        </Button>
      )}
    </details>
  )
}

type BackgroundTask = { status: 'running' | 'done' | 'stopped'; steps: Step[] }
function BackgroundResearch({
  id,
  queries,
  valid,
  restore,
}: {
  id: string
  queries: string[]
  valid: boolean
  restore: (steps: Step[]) => void
}) {
  const path = `/web/conversations/${id}/research`
  const [task, setTask] = useState<BackgroundTask | null>(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [revision, refresh] = useState(0)
  useEffect(() => {
    const ctl = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const result = await api<{ task: BackgroundTask | null }>(
          'GET',
          path,
          undefined,
          ctl.signal,
        )
        if (ctl.signal.aborted) return
        setTask(result.task ?? null)
        setError('')
        if (result.task?.status === 'running') timer = setTimeout(poll, 1000)
      } catch (e) {
        if (!ctl.signal.aborted) setError(errorText(e))
      }
    }
    void poll()
    return () => {
      ctl.abort()
      clearTimeout(timer)
    }
  }, [path, revision])
  const running = task?.status === 'running'
  const update = async (submitted = queries) => {
    setSaving(true)
    try {
      await api(running ? 'DELETE' : 'POST', path, running ? undefined : { queries: submitted })
      refresh((n) => n + 1)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <section className="space-y-2">
      <Button disabled={saving || (!running && !valid)} onClick={() => void update()}>
        {running ? '取消后台研究' : '在后台执行研究计划'}
      </Button>
      {task && (
        <p role="status" className="text-sm">
          {running ? '后台检索中' : task.status === 'done' ? '后台检索已结束' : '后台检索已停止'} ·
          已处理 {task.steps.filter((s) => s.error || s.sources).length} / {task.steps.length}
        </p>
      )}
      {task?.status === 'stopped' && task.steps.some((step) => !step.sources?.length) && (
        <Button disabled={saving} onClick={() => void update(task.steps.map((step) => step.query))}>
          继续后台未完成的步骤
        </Button>
      )}
      {task && !running && (
        <Button onClick={() => restore(task.steps)}>载入后台结果并核对来源</Button>
      )}
      {error && (
        <p role="alert">
          {error} <button onClick={() => refresh((n) => n + 1)}>刷新任务</button>
        </p>
      )}
    </section>
  )
}
