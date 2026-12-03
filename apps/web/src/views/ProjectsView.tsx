import { useEffect, useState } from 'react'
import { api, type Conversation } from '../lib/api'
import { chatPath } from '../lib/route'
import { errorText, useApp } from '../store'
import { Button, Input, Modal } from '../components/ui'

import { ConversationDocuments } from '../components/ConversationDocuments'

type Project = { id: string; name: string; instructions: string }
const blank: Project = { id: '', name: '', instructions: '' }
export function ProjectsView() {
  const [projects, setProjects] = useState<Project[]>([])
  const [library, setLibrary] = useState<string | null>(null)
  const [editing, setEditing] = useState<Project | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  const conversations = useApp((s) => s.conversations)
  const upsert = useApp((s) => s.upsertConversation)
  useEffect(() => {
    const ctl = new AbortController()
    void api<{ projects: Project[] }>('GET', '/web/projects', undefined, ctl.signal)
      .then((r) => setProjects(r.projects))
      .catch((e) => {
        if (!ctl.signal.aborted) setError(errorText(e))
      })
    return () => ctl.abort()
  }, [attempt])
  const act = async (fn: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const save = () =>
    void act(async () => {
      if (!editing) return
      const saved = await api<Project>(
        editing.id ? 'PATCH' : 'POST',
        editing.id ? `/web/projects/${editing.id}` : '/web/projects',
        editing,
      )
      setProjects((list) => [saved, ...list.filter((p) => p.id !== saved.id)])
      setEditing(null)
    })
  const createChat = (project: Project) =>
    void act(async () => {
      const { conversation } = await api<{ conversation: Conversation }>(
        'POST',
        '/web/conversations',
        { projectId: project.id },
      )
      upsert(conversation)
      location.hash = chatPath(conversation.id)
    })
  return (
    <section className="h-full overflow-auto">
      <header className="flex h-12 items-center gap-3 px-3 max-md:pl-14">
        <h1 className="flex-1 font-semibold">项目</h1>
        <Button onClick={() => setEditing(blank)}>新建项目</Button>
      </header>
      <div className="mx-auto max-w-3xl space-y-4 p-4">
        {error && !editing && (
          <p role="alert">
            {error}{' '}
            <button
              onClick={() => {
                setError('')
                retry((a) => a + 1)
              }}
            >
              重试
            </button>
          </p>
        )}
        {projects.map((p) => (
          <section key={p.id} className="space-y-3 rounded-xl border border-line p-4">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="min-w-0 flex-1 break-words font-semibold">{p.name}</h2>
              <Button onClick={() => setLibrary(p.id)}>资料</Button>
              <Button onClick={() => setEditing(p)}>设置</Button>
              <Button disabled={busy} onClick={() => createChat(p)}>
                开始对话
              </Button>
            </div>
            {conversations
              .filter((c) => c.projectId === p.id && !c.archived)
              .map((c) => (
                <a
                  className="block truncate rounded p-2 text-sm hover:bg-muted"
                  key={c.id}
                  href={chatPath(c.id)}
                >
                  {c.title || '新对话'}
                </a>
              ))}
          </section>
        ))}
        {library && (
          <ConversationDocuments
            id={library}
            projectId={library}
            projectOnly
            onClose={() => setLibrary(null)}
          />
        )}
        {editing && (
          <Modal title={editing.id ? '项目设置' : '新建项目'} onClose={() => setEditing(null)}>
            <form
              className="space-y-3 p-4"
              onSubmit={(e) => {
                e.preventDefault()
                save()
              }}
            >
              <label className="block">
                名称
                <Input
                  autoFocus
                  value={editing.name}
                  maxLength={100}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                />
              </label>
              <label className="block">
                项目指令
                <textarea
                  className="mt-1 block min-h-28 w-full rounded-lg border border-line bg-surface p-2"
                  value={editing.instructions}
                  maxLength={8000}
                  onChange={(e) => setEditing({ ...editing, instructions: e.target.value })}
                />
              </label>
              {error && <p role="alert">{error}</p>}
              <Button type="submit" disabled={busy || !editing.name.trim()}>
                保存
              </Button>
              {editing.id && (
                <Button
                  disabled={busy}
                  onClick={() => {
                    if (!window.confirm('删除项目和共享资料？其中的对话会保留在历史记录中。'))
                      return
                    void act(async () => {
                      await api('DELETE', `/web/projects/${editing.id}`)
                      setProjects((list) => list.filter((p) => p.id !== editing.id))
                      setEditing(null)
                      void useApp.getState().loadConversations()
                    })
                  }}
                >
                  删除项目
                </Button>
              )}
            </form>
          </Modal>
        )}
      </div>
    </section>
  )
}
