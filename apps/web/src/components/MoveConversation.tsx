import { useEffect, useState } from 'react'
import { api, type Conversation } from '../lib/api'
import { errorText, useApp } from '../store'
import { Button, Modal } from './ui'

export function MoveConversation({
  conversation,
  close,
}: {
  conversation: Conversation
  close: () => void
}) {
  const [projects, setProjects] = useState<{ id: string; name: string }[]>()
  const [target, setTarget] = useState(conversation.projectId ?? '')
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    const ctl = new AbortController()
    setError('')
    void api<{ projects: { id: string; name: string }[] }>(
      'GET',
      '/web/projects',
      undefined,
      ctl.signal,
    )
      .then(({ projects }) => setProjects(projects))
      .catch((err) => {
        if (!ctl.signal.aborted) setError(errorText(err))
      })
    return () => ctl.abort()
  }, [attempt])
  async function move() {
    setSaving(true)
    setError('')
    try {
      const result = await api<{ conversation: Conversation }>(
        'PATCH',
        `/web/conversations/${conversation.id}`,
        { projectId: target || null },
      )
      useApp.getState().upsertConversation(result.conversation)
      useApp.getState().notify(target ? '已移入项目' : '已移出项目')
      close()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal title="移动对话" onClose={() => !saving && close()}>
      <div className="space-y-4 p-4">
        {projects ? (
          <label className="block text-sm">
            所属项目
            <select
              className="mt-2 block min-h-11 w-full rounded-lg border border-line bg-surface px-3"
              value={target}
              disabled={saving}
              onChange={(e) => setTarget(e.target.value)}
            >
              <option value="">不属于项目</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          !error && <p role="status">正在加载项目…</p>
        )}
        {projects?.length === 0 && (
          <p className="text-sm text-fg-soft">可以在侧栏的「项目」中新建项目。</p>
        )}
        {error && (
          <p role="alert">
            {error} {!projects && <Button onClick={() => retry((n) => n + 1)}>重新加载项目</Button>}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button disabled={saving} onClick={close}>
            取消
          </Button>
          <Button
            variant="primary"
            loading={saving}
            disabled={!projects || target === (conversation.projectId ?? '')}
            onClick={() => void move()}
          >
            保存
          </Button>
        </div>
      </div>
    </Modal>
  )
}
