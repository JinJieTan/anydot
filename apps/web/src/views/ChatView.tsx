import clsx from 'clsx'
import { create } from 'zustand'
import {
  ArrowDown,
  ArrowUp,
  Brain,
  ImagePlus,
  Loader2,
  Pencil,
  RefreshCw,
  Square,
  X,
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
} from 'react'
import { CopyButton, Markdown } from '../components/Markdown'
import { UpgradeButton } from '../components/Upgrade'
import { ModelPicker } from '../components/ModelPicker'
import {
  api,
  ApiError,
  mediaUrl,
  streamChat,
  uploadImage,
  type ChatEvent,
  type Conversation,
  type Message,
} from '../lib/api'
import { chatPath } from '../lib/route'
import { errorText, useApp } from '../store'

const MODEL_KEY = 'anydot.model'

/**
 * Messages and running streams live outside the component, keyed by conversation, so a reply
 * keeps streaming (and stays on screen) while the user looks at another conversation.
 */
interface ChatState {
  msgs: Record<string, Message[]>
  running: Record<string, AbortController>
}
const useChat = create<ChatState>(() => ({ msgs: {}, running: {} }))
const EMPTY: Message[] = []

/** How long a reply thought, for replies seen streaming in this tab (the server does not keep it). */
const thinkMs = new Map<string, number>()

const setMsgs = (convId: string, fn: (list: Message[]) => Message[]) =>
  useChat.setState((s) => ({ msgs: { ...s.msgs, [convId]: fn(s.msgs[convId] ?? EMPTY) } }))

const setRunning = (convId: string, ctl: AbortController | null) =>
  useChat.setState((s) => {
    const running = { ...s.running }
    if (ctl) running[convId] = ctl
    else delete running[convId]
    return { running }
  })

/** Takes the server's copy of a conversation, unless a reply is streaming into it. */
const reloadMsgs = (convId: string) =>
  api<{ messages: Message[] }>('GET', `/web/conversations/${convId}`)
    .then((r) => {
      if (!useChat.getState().running[convId]) setMsgs(convId, () => r.messages)
    })
    .catch(() => undefined)

export function ChatView({ id }: { id: string | null }) {
  const models = useApp((s) => s.models).filter((m) => m.kind === 'chat')
  const upsert = useApp((s) => s.upsertConversation)
  const notify = useApp((s) => s.notify)
  const setBalance = useApp((s) => s.setBalance)
  const refreshAccount = useApp((s) => s.refreshAccount)
  const onApiError = useApp((s) => s.onApiError)
  const title = useApp((s) => (id ? s.conversations.find((c) => c.id === id)?.title : ''))

  const messages = useChat((s) => (id ? s.msgs[id] : undefined)) ?? EMPTY
  const streaming = useChat((s) => !!id && !!s.running[id])
  const [loading, setLoading] = useState(false)
  const [modelId, setModelId] = useState<string | null>(() => localStorage.getItem(MODEL_KEY))
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const [away, setAway] = useState(false)
  const idRef = useRef(id)
  idRef.current = id
  const [prefill, setPrefill] = useState<{ text: string; n: number } | null>(null)

  const model = models.find((m) => m.id === modelId) ?? models[0]

  // Load a conversation when it is selected.
  useEffect(() => {
    if (!id) return
    // A reply is streaming into this conversation: what is on screen is newer than the server's copy.
    if (useChat.getState().running[id]) {
      stick.current = true
      return
    }
    let cancelled = false
    setLoading(true)
    api<{ conversation: Conversation; messages: Message[] }>('GET', `/web/conversations/${id}`)
      .then((r) => {
        if (cancelled || useChat.getState().running[id]) return
        setMsgs(id, () => r.messages)
        if (r.conversation.modelId) setModelId(r.conversation.modelId)
        stick.current = true
      })
      .catch((err: unknown) => {
        if (cancelled) return
        onApiError(err)
        if (err instanceof ApiError && err.status === 404) location.hash = chatPath(null)
        else notify(errorText(err), true)
      })
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
    }
  }, [id, notify, onApiError])

  // Follow the reply while it streams, unless the reader scrolled up.
  useEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [messages])

  const jumpToEnd = () => {
    const el = scroller.current
    if (!el) return
    stick.current = true
    setAway(false)
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }

  const pick = (m: string) => {
    setModelId(m)
    localStorage.setItem(MODEL_KEY, m)
  }

  const patchLast = useCallback((convId: string, fn: (m: Message) => Message) => {
    setMsgs(convId, (list) => {
      const i = list.length - 1
      return i >= 0 ? [...list.slice(0, i), fn(list[i]!)] : list
    })
  }, [])

  const run = useCallback(
    async (
      convId: string,
      body: { text?: string; mediaIds?: string[]; regenerate?: boolean },
      mid: string,
      opts: { created?: boolean; onFail?: () => void } = {},
    ) => {
      const ctl = new AbortController()
      setRunning(convId, ctl)
      stick.current = true
      // Once the server acknowledged the message it is saved; before that a failure leaves no trace.
      let started = false
      let botId = ''
      let thinkStart = 0
      const stopThinking = () => {
        if (thinkStart && botId) thinkMs.set(botId, Date.now() - thinkStart)
        thinkStart = 0
      }
      const onEvent = (e: ChatEvent) => {
        if (e.type === 'start') {
          started = true
          botId = e.assistantMessageId
          setMsgs(convId, (list) =>
            list.map((m) =>
              m.id === 'pending-user'
                ? { ...m, id: e.userMessageId }
                : m.id === 'pending-bot'
                  ? { ...m, id: e.assistantMessageId }
                  : m,
            ),
          )
        } else if (e.type === 'delta') {
          stopThinking()
          patchLast(convId, (m) => ({ ...m, text: m.text + e.text }))
        } else if (e.type === 'thinking') {
          thinkStart ||= Date.now()
          patchLast(convId, (m) => ({ ...m, thinking: m.thinking + e.text }))
        } else if (e.type === 'error') patchLast(convId, (m) => ({ ...m, error: e.message }))
        else if (e.type === 'done') {
          stopThinking()
          patchLast(convId, (m) => ({ ...m, status: e.status, points: e.points }))
          setBalance(e.balance)
          const now = Date.now()
          upsert({
            id: convId,
            title: e.title,
            modelId: mid,
            pinned: useApp.getState().conversations.find((c) => c.id === convId)?.pinned ?? false,
            createdAt: now,
            updatedAt: now,
          })
        }
      }
      try {
        await streamChat(convId, { ...body, modelId: mid }, onEvent, ctl.signal)
      } catch (err) {
        if (!ctl.signal.aborted) {
          onApiError(err)
          // Nothing was saved: take back the placeholders.
          setMsgs(convId, (list) =>
            list.filter((m) => m.id !== 'pending-user' && m.id !== 'pending-bot'),
          )
          notify(errorText(err), true)
          if (err instanceof ApiError && err.status === 402) void refreshAccount()
          if (!started) {
            // A conversation made just for this message would stay behind empty: drop it.
            if (opts.created) {
              void api('DELETE', `/web/conversations/${convId}`).catch(() => undefined)
              useApp.getState().removeConversation(convId)
              useChat.setState((s) => {
                const msgs = { ...s.msgs }
                delete msgs[convId]
                return { msgs }
              })
              if (location.hash === chatPath(convId)) location.hash = chatPath(null)
            }
            opts.onFail?.()
          }
        }
      } finally {
        if (useChat.getState().running[convId] === ctl) setRunning(convId, null)
      }
    },
    [notify, onApiError, patchLast, refreshAccount, setBalance, upsert],
  )

  const send = async (text: string, mediaIds: string[], restore: () => void) => {
    if (!model || streaming) return false
    let convId = id
    const created = !convId
    if (!convId) {
      try {
        const r = await api<{ conversation: Conversation }>('POST', '/web/conversations', {
          modelId: model.id,
        })
        convId = r.conversation.id
        upsert(r.conversation)
        location.hash = chatPath(convId)
      } catch (err) {
        onApiError(err)
        notify(errorText(err), true)
        return false
      }
    }
    const now = Date.now()
    setMsgs(convId, (list) => [
      ...list,
      blank('pending-user', 'user', now, { text, media: mediaIds, status: 'done' }),
      blank('pending-bot', 'assistant', now + 1, { modelId: model.id }),
    ])
    const target = convId
    void run(convId, { text, mediaIds }, model.id, {
      created,
      // Give the words back, unless the reader has moved on to another conversation.
      onFail: () => {
        if (created || idRef.current === target) restore()
      },
    })
    return true
  }

  /** Answers the last user turn again, with its words changed when `text` is given. */
  const redo = (text?: string) => {
    if (!model || !id || streaming) return
    const convId = id
    setMsgs(convId, (list) => {
      const end = list.findLastIndex((m) => m.role === 'user')
      const user = list[end]
      return [
        ...list.slice(0, end),
        ...(user ? [text === undefined ? user : { ...user, text }] : []),
        blank('pending-bot', 'assistant', Date.now(), { modelId: model.id }),
      ]
    })
    // Nothing changed on the server when this fails: show what it still holds.
    void run(convId, { regenerate: true, ...(text === undefined ? {} : { text }) }, model.id, {
      onFail: () => void reloadMsgs(convId),
    })
  }

  const lastBot = messages.findLast((m) => m.role === 'assistant')
  const lastUser = messages.findLast((m) => m.role === 'user')
  const empty = !loading && messages.length === 0

  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-3 px-3 max-md:pl-14 md:pl-[var(--top-pad,0.75rem)]">
        <span className="min-w-0 flex-1 truncate text-sm text-fg-soft">{title}</span>
        <UpgradeButton />
      </div>
      <div className={clsx('flex min-h-0 flex-1 flex-col', empty && 'justify-center pb-[12vh]')}>
        <div className={clsx('relative min-h-0', empty ? 'shrink-0' : 'flex-1')}>
          <div
            ref={scroller}
            className={clsx(!empty && 'h-full overflow-y-auto')}
            onScroll={(e) => {
              const el = e.currentTarget
              stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
              setAway(!stick.current)
            }}
          >
            {loading && (
              <div className="flex justify-center pt-20 text-fg-faint">
                <Loader2 className="spin size-5" />
              </div>
            )}
            {empty && (
              <div className="mx-auto flex max-w-md flex-col items-center gap-3 px-6 pb-6 text-center">
                <img src="logo-mark.svg" alt="" className="size-12" />
                <h1 className="text-2xl font-semibold">今天想聊点什么？</h1>
                {!models.length && (
                  <p className="text-sm text-fg-soft">暂时没有可用的模型，请稍后再来。</p>
                )}
              </div>
            )}
            <div className="mx-auto max-w-3xl space-y-6 px-4 py-4">
              {messages.map((m) => (
                <MessageItem
                  key={m.id}
                  m={m}
                  last={m === lastBot}
                  editable={m === lastUser && !streaming && !m.id.startsWith('pending')}
                  busy={streaming}
                  onRegenerate={() => redo()}
                  onEdit={(text) => redo(text)}
                />
              ))}
            </div>
          </div>
          {away && !empty && (
            <button
              type="button"
              aria-label="回到底部"
              title="回到底部"
              onClick={jumpToEnd}
              className="absolute bottom-3 left-1/2 flex size-8 -translate-x-1/2 items-center justify-center rounded-full border border-line bg-surface text-fg-soft shadow-md hover:bg-muted hover:text-fg"
            >
              <ArrowDown className="size-4" />
            </button>
          )}
        </div>
        <Composer
          convKey={id ?? 'new'}
          models={models}
          model={model?.id ?? null}
          streaming={streaming}
          vision={!!model?.vision}
          onSend={send}
          onStop={() => id && useChat.getState().running[id]?.abort()}
          onPick={pick}
          prefill={prefill}
          suggestions={empty && !!model}
          onSuggest={(text) => setPrefill({ text, n: Date.now() })}
        />
      </div>
    </div>
  )
}

const blank = (
  id: string,
  role: Message['role'],
  createdAt: number,
  extra: Partial<Message>,
): Message => ({
  id,
  role,
  text: '',
  thinking: '',
  media: [],
  modelId: '',
  points: 0,
  status: 'streaming',
  error: '',
  createdAt,
  ...extra,
})

const actionButton = 'rounded p-1.5 hover:bg-muted hover:text-fg'

function MessageItem({
  m,
  last,
  editable,
  busy,
  onRegenerate,
  onEdit,
}: {
  m: Message
  last: boolean
  editable: boolean
  busy: boolean
  onRegenerate: () => void
  onEdit: (text: string) => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')

  if (m.role === 'user')
    return (
      <div className="group flex flex-col items-end gap-2">
        {m.media.length > 0 && (
          <div className="flex flex-wrap justify-end gap-2">
            {m.media.map((id) => (
              <a key={id} href={mediaUrl(id)} target="_blank" rel="noreferrer">
                <img
                  src={mediaUrl(id)}
                  alt="附件"
                  className="max-h-48 max-w-full rounded-xl border border-line object-cover"
                />
              </a>
            ))}
          </div>
        )}
        {editing ? (
          <div className="w-full rounded-2xl border border-line-strong bg-surface p-2">
            <textarea
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onFocus={(e) => e.currentTarget.setSelectionRange(draft.length, draft.length)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setEditing(false)
              }}
              aria-label="编辑消息"
              className="block max-h-64 min-h-16 w-full resize-none bg-transparent px-2 py-1.5 text-[15px] leading-relaxed outline-none"
            />
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="h-8 rounded-lg border border-line px-3 text-sm hover:bg-muted"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!draft.trim() && !m.media.length}
                onClick={() => {
                  setEditing(false)
                  if (draft.trim() !== m.text) onEdit(draft.trim())
                }}
                className="h-8 rounded-lg bg-accent px-3 text-sm font-medium text-white hover:bg-accent-strong disabled:opacity-40"
              >
                重新发送
              </button>
            </div>
          </div>
        ) : (
          <>
            {m.text && (
              <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl bg-muted px-4 py-2.5 text-[15px] leading-relaxed">
                {m.text}
              </div>
            )}
            {m.text && !m.id.startsWith('pending') && (
              <div className="-mt-1 flex items-center gap-1 text-xs text-fg-faint transition-opacity md:opacity-0 md:focus-within:opacity-100 md:group-hover:opacity-100">
                <CopyButton text={m.text} className={actionButton} />
                {editable && (
                  <button
                    type="button"
                    title="编辑后重新发送"
                    aria-label="编辑后重新发送"
                    onClick={() => {
                      setDraft(m.text)
                      setEditing(true)
                    }}
                    className={actionButton}
                  >
                    <Pencil className="size-3.5" />
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    )

  const streaming = m.status === 'streaming'
  return (
    <div className={clsx('group min-w-0', streaming && 'streaming')}>
      {m.thinking && <Thinking m={m} live={streaming && !m.text} />}
      {m.text ? (
        <Markdown text={m.text} />
      ) : (
        streaming && <span className="pulse-soft text-sm text-fg-faint">正在回复…</span>
      )}
      {m.error && (
        <p className="mt-2 flex flex-wrap items-center gap-x-3 text-sm text-red-600">
          <span>{m.error}</span>
          {last && !busy && (
            <button
              type="button"
              onClick={onRegenerate}
              className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-0.5 text-xs text-fg-soft hover:bg-muted hover:text-fg"
            >
              <RefreshCw className="size-3" />
              重试
            </button>
          )}
        </p>
      )}
      {m.status === 'stopped' && <p className="mt-1 text-xs text-fg-faint">已停止</p>}
      {!streaming && (
        <div className="mt-1.5 flex items-center gap-1 text-xs text-fg-faint">
          {m.text && <CopyButton text={m.text} className={actionButton} />}
          {last && !busy && (
            <button type="button" title="重新生成" onClick={onRegenerate} className={actionButton}>
              <RefreshCw className="size-3.5" />
            </button>
          )}
          {m.points > 0 && (
            <span className="ml-1 transition-opacity md:opacity-0 md:group-hover:opacity-100">
              消耗 {m.points} 点
            </span>
          )}
        </div>
      )}
    </div>
  )
}

/** The model's reasoning: open while it is all there is, folded once the answer starts. */
function Thinking({ m, live }: { m: Message; live: boolean }) {
  const [open, setOpen] = useState(live)
  const touched = useRef(false)
  useEffect(() => {
    if (!touched.current) setOpen(live)
  }, [live])
  const ms = thinkMs.get(m.id)
  return (
    <details
      className="mb-2 text-sm text-fg-soft"
      open={open}
      onToggle={(e) => {
        const now = e.currentTarget.open
        if (now !== open) {
          touched.current = true
          setOpen(now)
        }
      }}
    >
      <summary className="flex cursor-pointer items-center gap-1.5">
        <Brain className="size-3.5" />
        {live
          ? '思考中…'
          : ms !== undefined
            ? `思考了 ${Math.max(1, Math.round(ms / 1000))} 秒`
            : '思考过程'}
      </summary>
      <div className="mt-1 whitespace-pre-wrap border-l-2 border-line pl-3 text-xs leading-relaxed">
        {m.thinking}
      </div>
    </details>
  )
}

interface Attachment {
  id: string
  preview: string
}

function Composer({
  convKey,
  models,
  model,
  streaming,
  vision,
  onSend,
  onStop,
  onPick,
  prefill,
  suggestions,
  onSuggest,
}: {
  convKey: string
  models: ReturnType<typeof useApp.getState>['models']
  model: string | null
  streaming: boolean
  vision: boolean
  onSend: (text: string, mediaIds: string[], restore: () => void) => Promise<boolean>
  onStop: () => void
  onPick: (id: string) => void
  prefill: { text: string; n: number } | null
  suggestions: boolean
  onSuggest: (text: string) => void
}) {
  const [text, setText] = useState('')
  const [files, setFiles] = useState<Attachment[]>([])
  const [uploading, setUploading] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [nudge, setNudge] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const notify = useApp((s) => s.notify)
  const area = useRef<HTMLTextAreaElement>(null)
  // On a phone Enter is a line break; sending is the button's job.
  const touch = useRef(matchMedia('(pointer: coarse)').matches).current
  const outOfPoints = useApp((s) => !!s.account && s.account.entitlement.available <= 0)
  const hasPlans = useApp((s) => (s.account?.plans.length ?? s.config?.plans.length ?? 0) > 0)
  const openUpgrade = useApp((s) => s.setUpgradeOpen)
  const focusTick = useApp((s) => s.focusTick)

  // Grow with the text, up to the max height.
  useLayoutEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 224)}px`
  }, [text])

  // Ready to type when a conversation opens or a new chat starts (not on phones: no keyboard pop-up).
  useEffect(() => {
    if (!touch) area.current?.focus()
  }, [convKey, focusTick, touch])

  useEffect(() => {
    if (!prefill) return
    setText(prefill.text)
    area.current?.focus()
  }, [prefill])

  // Pictures cannot follow the reader to a model that cannot see them.
  useEffect(() => {
    if (vision || !files.length) return
    setFiles([])
    notify('当前模型不支持图片，已移除附件', true)
  }, [vision, files.length, notify])

  // Hint for Enter pressed while a reply is still coming.
  useEffect(() => {
    if (!nudge) return
    const t = setTimeout(() => setNudge(false), 2500)
    return () => clearTimeout(t)
  }, [nudge])

  const add = async (list: File[]) => {
    const imgs = list.filter((f) => f.type.startsWith('image/'))
    if (list.length && !imgs.length) notify('只能添加图片', true)
    for (const f of imgs.slice(0, 8 - files.length)) {
      setUploading((n) => n + 1)
      try {
        const up = await uploadImage(f)
        setFiles((cur) => [...cur, { id: up.id, preview: mediaUrl(up.id) }])
      } catch (err) {
        notify(errorText(err), true)
      } finally {
        setUploading((n) => n - 1)
      }
    }
  }

  const submit = async () => {
    const t = text.trim()
    if ((!t && !files.length) || uploading) return
    if (streaming) return setNudge(true)
    const sent = files
    const ok = await onSend(
      t,
      sent.map((f) => f.id),
      () => {
        setText((cur) => cur || t)
        setFiles((cur) => (cur.length ? cur : sent))
      },
    )
    if (ok) {
      setText('')
      setFiles([])
    }
  }

  const onPaste = (e: ClipboardEvent) => {
    const imgs = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'))
    if (imgs.length && vision) {
      e.preventDefault()
      void add(imgs)
    }
  }

  const hasFiles = (e: DragEvent) => [...e.dataTransfer.types].includes('Files')
  const onDrop = (e: DragEvent) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    setDragging(false)
    if (!vision) return notify('这个模型不支持图片，请换一个支持看图的模型', true)
    void add([...e.dataTransfer.files])
  }

  return (
    <div className="shrink-0 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      {outOfPoints && (
        <div className="mx-auto mb-2 flex max-w-3xl items-center justify-between gap-3 rounded-xl border border-line bg-muted px-3.5 py-2 text-sm">
          <span className="text-red-600">点数用完了，发送消息前请先充值或升级。</span>
          {hasPlans && (
            <button
              type="button"
              onClick={() => openUpgrade(true)}
              className="shrink-0 rounded-full bg-accent px-3 py-1 text-xs font-medium text-white hover:bg-accent-strong"
            >
              升级
            </button>
          )}
        </div>
      )}
      <div
        onDragOver={(e) => {
          if (!hasFiles(e)) return
          e.preventDefault()
          setDragging(true)
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false)
        }}
        onDrop={onDrop}
        className={clsx(
          'mx-auto max-w-3xl rounded-2xl border bg-surface p-2 shadow-sm focus-within:border-line-strong',
          dragging ? 'border-accent ring-2 ring-accent/30' : 'border-line',
        )}
      >
        {(files.length > 0 || uploading > 0) && (
          <div className="flex flex-wrap gap-2 p-1.5">
            {files.map((f) => (
              <div key={f.id} className="relative">
                <img
                  src={f.preview}
                  alt=""
                  className="size-16 rounded-lg border border-line object-cover"
                />
                <button
                  type="button"
                  aria-label="移除"
                  onClick={() => setFiles((cur) => cur.filter((x) => x.id !== f.id))}
                  className="absolute -right-1.5 -top-1.5 rounded-full bg-fg p-0.5 text-surface"
                >
                  <X className="size-3" />
                </button>
              </div>
            ))}
            {uploading > 0 && (
              <div className="flex size-16 items-center justify-center rounded-lg border border-dashed border-line text-fg-faint">
                <Loader2 className="spin size-4" />
              </div>
            )}
          </div>
        )}
        <textarea
          ref={area}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onPaste={onPaste}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !touch && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void submit()
            }
          }}
          rows={1}
          placeholder={touch ? '输入消息' : '输入消息，Enter 发送，Shift+Enter 换行'}
          aria-label="输入消息"
          className="block max-h-56 min-h-10 w-full resize-none bg-transparent px-2 py-2 text-[15px] outline-none placeholder:text-fg-faint"
        />
        <div className="flex items-center justify-between pt-1">
          <div className="flex items-center gap-1">
            <input
              ref={input}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              multiple
              hidden
              onChange={(e) => {
                void add([...(e.target.files ?? [])])
                e.target.value = ''
              }}
            />
            <button
              type="button"
              title={vision ? '添加图片' : '这个模型不支持图片'}
              aria-label="添加图片"
              aria-disabled={!vision}
              onClick={() =>
                vision
                  ? input.current?.click()
                  : notify('这个模型不支持图片，请换一个支持看图的模型（带眼睛图标）', true)
              }
              className={clsx(
                'rounded-lg p-2 text-fg-soft hover:bg-muted hover:text-fg',
                !vision && 'opacity-40',
              )}
            >
              <ImagePlus className="size-4" />
            </button>
            <ModelPicker models={models} value={model} onChange={onPick} up />
          </div>
          {streaming ? (
            <button
              type="button"
              onClick={onStop}
              title="停止"
              aria-label="停止"
              className={clsx(
                'flex size-8 items-center justify-center rounded-full bg-fg text-surface',
                nudge && 'ring-2 ring-accent ring-offset-2 ring-offset-surface',
              )}
            >
              <Square className="size-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void submit()}
              disabled={(!text.trim() && !files.length) || !!uploading || !model}
              title="发送"
              aria-label="发送"
              className="flex size-8 items-center justify-center rounded-full bg-accent text-white hover:bg-accent-strong disabled:opacity-40"
            >
              <ArrowUp className="size-4" />
            </button>
          )}
        </div>
      </div>
      {suggestions ? (
        <div className="mx-auto mt-3 flex max-w-3xl flex-wrap justify-center gap-2">
          {SUGGESTIONS.map((x) => (
            <button
              key={x.label}
              type="button"
              onClick={() => onSuggest(x.text)}
              className="rounded-full border border-line px-3.5 py-1.5 text-sm text-fg-soft hover:bg-muted hover:text-fg"
            >
              {x.label}
            </button>
          ))}
        </div>
      ) : (
        <p
          className={clsx(
            'mx-auto mt-2 max-w-3xl text-center text-xs',
            nudge ? 'text-accent' : 'text-fg-faint',
          )}
          role={nudge ? 'status' : undefined}
        >
          {nudge
            ? '正在回复中，请等它结束，或点击「停止」后再发送'
            : 'AI 生成的内容可能有误，请核对重要信息'}
        </p>
      )}
    </div>
  )
}

const SUGGESTIONS = [
  { label: '写作', text: '帮我写一段关于……的文字：' },
  { label: '总结', text: '请帮我总结下面这段内容：\n\n' },
  { label: '翻译', text: '请把下面的内容翻译成英文：\n\n' },
  { label: '写代码', text: '请帮我用……写一段代码，实现：' },
  { label: '学习', text: '请用通俗的话给我讲讲：' },
]
