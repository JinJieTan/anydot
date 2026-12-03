import clsx from 'clsx'
import { create } from 'zustand'
import { ArrowUp, Brain, ImagePlus, Loader2, RefreshCw, Square, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ClipboardEvent } from 'react'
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

const setMsgs = (convId: string, fn: (list: Message[]) => Message[]) =>
  useChat.setState((s) => ({ msgs: { ...s.msgs, [convId]: fn(s.msgs[convId] ?? EMPTY) } }))

const setRunning = (convId: string, ctl: AbortController | null) =>
  useChat.setState((s) => {
    const running = { ...s.running }
    if (ctl) running[convId] = ctl
    else delete running[convId]
    return { running }
  })

export function ChatView({ id }: { id: string | null }) {
  const models = useApp((s) => s.models).filter((m) => m.kind === 'chat')
  const upsert = useApp((s) => s.upsertConversation)
  const notify = useApp((s) => s.notify)
  const setBalance = useApp((s) => s.setBalance)
  const refreshAccount = useApp((s) => s.refreshAccount)
  const onApiError = useApp((s) => s.onApiError)

  const messages = useChat((s) => (id ? s.msgs[id] : undefined)) ?? EMPTY
  const streaming = useChat((s) => !!id && !!s.running[id])
  const [loading, setLoading] = useState(false)
  const [modelId, setModelId] = useState<string | null>(() => localStorage.getItem(MODEL_KEY))
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)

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
    ) => {
      const ctl = new AbortController()
      setRunning(convId, ctl)
      stick.current = true
      const onEvent = (e: ChatEvent) => {
        if (e.type === 'start')
          setMsgs(convId, (list) =>
            list.map((m) =>
              m.id === 'pending-user'
                ? { ...m, id: e.userMessageId }
                : m.id === 'pending-bot'
                  ? { ...m, id: e.assistantMessageId }
                  : m,
            ),
          )
        else if (e.type === 'delta') patchLast(convId, (m) => ({ ...m, text: m.text + e.text }))
        else if (e.type === 'thinking') patchLast(convId, (m) => ({ ...m, thinking: m.thinking + e.text }))
        else if (e.type === 'error') patchLast(convId, (m) => ({ ...m, error: e.message }))
        else if (e.type === 'done') {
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
        }
      } finally {
        if (useChat.getState().running[convId] === ctl) setRunning(convId, null)
      }
    },
    [notify, onApiError, patchLast, refreshAccount, setBalance, upsert],
  )

  const send = async (text: string, mediaIds: string[]) => {
    if (!model || streaming) return false
    let convId = id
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
    void run(convId, { text, mediaIds }, model.id)
    return true
  }

  const regenerate = () => {
    if (!model || !id || streaming) return
    setMsgs(id, (list) => {
      const end = list.findLastIndex((m) => m.role === 'user')
      return [
        ...list.slice(0, end + 1),
        blank('pending-bot', 'assistant', Date.now(), { modelId: model.id }),
      ]
    })
    void run(id, { regenerate: true }, model.id)
  }

  const lastBot = messages.findLast((m) => m.role === 'assistant')
  const empty = !loading && messages.length === 0

  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="flex h-12 shrink-0 items-center px-3">
        <UpgradeButton />
      </div>
      <div
        ref={scroller}
        className="flex-1 overflow-y-auto"
        onScroll={(e) => {
          const el = e.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
        }}
      >
        {loading && (
          <div className="flex justify-center pt-20 text-fg-faint">
            <Loader2 className="spin size-5" />
          </div>
        )}
        {empty && (
          <div className="mx-auto flex h-full max-w-md flex-col items-center justify-center gap-3 px-6 text-center">
            <img src="logo-mark.svg" alt="" className="size-12" />
            <h1 className="text-xl font-semibold">今天想聊点什么？</h1>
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
              busy={streaming}
              onRegenerate={regenerate}
            />
          ))}
        </div>
      </div>
      <Composer
        models={models}
        model={model?.id ?? null}
        streaming={streaming}
        vision={!!model?.vision}
        onSend={send}
        onStop={() => id && useChat.getState().running[id]?.abort()}
        onPick={pick}
      />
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

function MessageItem({
  m,
  last,
  busy,
  onRegenerate,
}: {
  m: Message
  last: boolean
  busy: boolean
  onRegenerate: () => void
}) {
  if (m.role === 'user')
    return (
      <div className="flex flex-col items-end gap-2">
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
        {m.text && (
          <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl bg-muted px-4 py-2.5 text-[15px] leading-relaxed">
            {m.text}
          </div>
        )}
      </div>
    )

  const streaming = m.status === 'streaming'
  return (
    <div className={clsx('group min-w-0', streaming && 'streaming')}>
      {m.thinking && (
        <details className="mb-2 text-sm text-fg-soft" open={streaming && !m.text}>
          <summary className="flex cursor-pointer items-center gap-1.5">
            <Brain className="size-3.5" />
            {streaming && !m.text ? '思考中…' : '思考过程'}
          </summary>
          <div className="mt-1 whitespace-pre-wrap border-l-2 border-line pl-3 text-xs leading-relaxed">
            {m.thinking}
          </div>
        </details>
      )}
      {m.text ? (
        <Markdown text={m.text} />
      ) : (
        streaming && <span className="pulse-soft text-sm text-fg-faint">正在回复…</span>
      )}
      {m.error && <p className="mt-2 text-sm text-red-600">{m.error}</p>}
      {m.status === 'stopped' && <p className="mt-1 text-xs text-fg-faint">已停止</p>}
      {!streaming && (
        <div className="mt-1.5 flex items-center gap-1 text-xs text-fg-faint">
          {m.text && (
            <CopyButton text={m.text} className="rounded p-1.5 hover:bg-muted hover:text-fg" />
          )}
          {last && !busy && (
            <button
              type="button"
              title="重新生成"
              onClick={onRegenerate}
              className="rounded p-1.5 hover:bg-muted hover:text-fg"
            >
              <RefreshCw className="size-3.5" />
            </button>
          )}
          {m.points > 0 && <span className="ml-1">消耗 {m.points} 点</span>}
        </div>
      )}
    </div>
  )
}

interface Attachment {
  id: string
  preview: string
}

function Composer({
  models,
  model,
  streaming,
  vision,
  onSend,
  onStop,
  onPick,
}: {
  models: ReturnType<typeof useApp.getState>['models']
  model: string | null
  streaming: boolean
  vision: boolean
  onSend: (text: string, mediaIds: string[]) => Promise<boolean>
  onStop: () => void
  onPick: (id: string) => void
}) {
  const [text, setText] = useState('')
  const [files, setFiles] = useState<Attachment[]>([])
  const [uploading, setUploading] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const notify = useApp((s) => s.notify)

  const add = async (list: File[]) => {
    for (const f of list.filter((f) => f.type.startsWith('image/')).slice(0, 8 - files.length)) {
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
    if ((!t && !files.length) || streaming || uploading) return
    const ok = await onSend(
      t,
      files.map((f) => f.id),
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

  return (
    <div className="shrink-0 px-3 pb-3">
      <div className="mx-auto max-w-3xl rounded-2xl border border-line bg-surface p-2 shadow-sm focus-within:border-line-strong">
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
          value={text}
          onChange={(e) => setText(e.target.value)}
          onPaste={onPaste}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void submit()
            }
          }}
          rows={1}
          placeholder="输入消息，Enter 发送，Shift+Enter 换行"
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
              disabled={!vision}
              onClick={() => input.current?.click()}
              className="rounded-lg p-2 text-fg-soft hover:bg-muted hover:text-fg disabled:opacity-40"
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
              className="flex size-8 items-center justify-center rounded-full bg-fg text-surface"
            >
              <Square className="size-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void submit()}
              disabled={(!text.trim() && !files.length) || !!uploading || !model}
              title="发送"
              className="flex size-8 items-center justify-center rounded-full bg-accent text-white hover:bg-accent-strong disabled:opacity-40"
            >
              <ArrowUp className="size-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
