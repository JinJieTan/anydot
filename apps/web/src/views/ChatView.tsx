import { advancedTools } from '../lib/advanced-tools'
import type { CitationRef } from '../lib/api'
import { SourceEvidence } from '../components/SourceEvidence'
import { isImeKey } from '../lib/keyboard'
import clsx from 'clsx'
import { CanvasEditor } from '../components/CanvasEditor'
import { ConversationDocuments } from '../components/ConversationDocuments'
import { ImagesView } from './ImagesView'
import { Modal } from '../components/ui'
import { create } from 'zustand'
import {
  ArrowDown,
  ArrowUp,
  Brain,
  GitBranch,
  ImagePlus,
  Files,
  Download,
  Headphones,
  Paperclip,
  Loader2,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Share2,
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
import { Dictate, ReadAloud, supportsVoiceSession, VoiceSession } from '../components/Speech'
import { SearchSources } from '../components/SearchSources'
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
import { createDraftStore, emptyDraft, persistDrafts, type Draft } from '../lib/drafts'
import { downloadTranscript } from '../lib/export-chat'
import { acceptsDocument, readDocument } from '../lib/import-document'
import { chatPath, focusMessage, parseRoute } from '../lib/route'
import { errorText, useApp } from '../store'

import { ShareDialog } from './Share'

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

let session = 0
const reads = new Map<string, symbol>()
useApp.subscribe((state, previous) => {
  if (state.account?.user.id === previous.account?.user.id) return
  session++
  for (const controller of Object.values(useChat.getState().running)) controller.abort()
  useChat.setState({ msgs: {}, running: {} })
  thinkMs.clear()
  reads.clear()
})

function beginRead(id: string) {
  const token = Symbol()
  reads.set(id, token)
  const before = useChat.getState().msgs[id]
  return () =>
    reads.get(id) === token &&
    before === useChat.getState().msgs[id] &&
    !useChat.getState().running[id]
}

const reloadMsgs = async (convId: string) => {
  const current = beginRead(convId)
  try {
    const r = await api<{ messages: Message[] }>('GET', `/web/conversations/${convId}`)
    if (current()) setMsgs(convId, () => r.messages)
  } catch {
    /* Keep the local copy while offline. */
  }
}

export function ChatView({
  id,
  temporary,
  messageId,
}: {
  id: string | null
  temporary: boolean
  messageId?: string
}) {
  const models = useApp((s) => s.models).filter((m) => m.kind === 'chat')
  const upsert = useApp((s) => s.upsertConversation)
  const notify = useApp((s) => s.notify)
  const setBalance = useApp((s) => s.setBalance)
  const refreshAccount = useApp((s) => s.refreshAccount)
  const onApiError = useApp((s) => s.onApiError)
  const conversations = useApp((s) => s.conversations)
  const conversation = conversations.find((c) => c.id === id)
  const versions = new Map<string, Conversation[]>()
  for (const child of conversations) {
    if (child.parentId !== id || !child.parentMessageId) continue
    const group = versions.get(child.parentMessageId) ?? []
    group.push(child)
    versions.set(child.parentMessageId, group)
  }

  const messages = useChat((s) => (id ? s.msgs[id] : undefined)) ?? EMPTY
  const streaming = useChat((s) => !!id && !!s.running[id])
  const [loading, setLoading] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [readAttempt, retryRead] = useState(0)
  const [modelId, setModelId] = useState<string | null>(() => localStorage.getItem(MODEL_KEY))
  const scroller = useRef<HTMLDivElement>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const [away, setAway] = useState(false)
  const accountId = useApp((s) => s.account?.user.id ?? 0)
  const [useDrafts] = useState(() => createDraftStore(accountId))
  useEffect(
    () =>
      temporary ? undefined : useDrafts.subscribe((drafts) => persistDrafts(accountId, drafts)),
    [accountId, useDrafts, temporary],
  )

  const model = models.find((m) => m.id === modelId) ?? models[0]

  // Load a conversation when it is selected.
  useEffect(() => {
    setLoading(false)
    setHistoryError('')
    setAway(false)
    stick.current = true
    if (!id) return
    // A reply is streaming into this conversation: what is on screen is newer than the server's copy.
    if (useChat.getState().running[id]) {
      stick.current = true
      return
    }
    let cancelled = false
    const current = beginRead(id)
    setLoading(true)
    api<{ conversation: Conversation; messages: Message[] }>('GET', `/web/conversations/${id}`)
      .then((r) => {
        if (cancelled || !current()) return
        if (!!r.conversation.temporary !== temporary) {
          location.replace(r.conversation.temporary ? `#/temporary/${id}` : chatPath(id))
          return
        }
        setMsgs(id, () => r.messages)
        if (r.conversation.modelId) setModelId(r.conversation.modelId)
        stick.current = true
      })
      .catch((err: unknown) => {
        if (cancelled || !current()) return
        onApiError(err)
        if (err instanceof ApiError && err.status === 404) location.hash = chatPath(null)
        else setHistoryError(errorText(err))
      })
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
    }
  }, [id, onApiError, temporary, readAttempt])

  useEffect(() => {
    if (!id) return
    const sync = () => {
      if (document.hidden || useChat.getState().running[id]) return
      if (historyError) retryRead((attempt) => attempt + 1)
      else void reloadMsgs(id)
    }
    window.addEventListener('online', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      window.removeEventListener('online', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [id, historyError])

  const remoteStreaming = !streaming && messages.at(-1)?.status === 'streaming'
  const remoteReplyId = remoteStreaming ? messages.at(-1)?.id : undefined
  useEffect(() => {
    if (!id || !remoteReplyId) return
    const controller = new AbortController()
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      if (!document.hidden && navigator.onLine) {
        const current = beginRead(id)
        try {
          const { message } = await api<{ message: Message }>(
            'GET',
            `/web/conversations/${id}/replies/${remoteReplyId}`,
            undefined,
            controller.signal,
          )
          if (!disposed && current())
            setMsgs(id, (list) => list.map((m) => (m.id === message.id ? message : m)))
        } catch (err) {
          if (!disposed && err instanceof ApiError && err.status === 404) await reloadMsgs(id)
        }
      }
      if (!disposed) timer = setTimeout(poll, 2000)
    }
    timer = setTimeout(poll, 2000)
    return () => {
      disposed = true
      controller.abort()
      clearTimeout(timer)
    }
  }, [id, remoteReplyId])

  // Follow the reply while it streams, unless the reader scrolled up.
  useEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [messages])

  // Layout can change after a message arrives (images, math, or the mobile keyboard).
  useEffect(() => {
    const el = scroller.current
    const content = transcript.current
    if (!el || !content) return
    const observer = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight
    })
    observer.observe(content)
    observer.observe(el)
    return () => observer.disconnect()
  }, [id])

  const lastAnchor = useRef('')
  useEffect(() => {
    if (!messageId || loading) {
      lastAnchor.current = ''
      return
    }
    const anchor = `${id}/${messageId}`
    if (lastAnchor.current === anchor) return
    const frame = requestAnimationFrame(() => {
      if (focusMessage(messageId)) {
        lastAnchor.current = anchor
        stick.current = false
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [id, messageId, loading, messages])

  const jumpToEnd = () => {
    const el = scroller.current
    if (!el) return
    stick.current = true
    setAway(false)
    el.scrollTo({
      top: el.scrollHeight,
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    })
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
      body: { text?: string; mediaIds?: string[]; search?: boolean; verifyCitation?: CitationRef },
      mid: string,
      opts: { onFail?: () => void } = {},
    ) => {
      const owner = session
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
        if (session !== owner) return
        if (e.type === 'start') {
          started = true
          botId = e.assistantMessageId
          setMsgs(convId, (list) =>
            list.map((m) =>
              m.id === 'pending-user'
                ? { ...m, id: e.userMessageId }
                : m.id === 'pending-bot'
                  ? { ...m, id: e.assistantMessageId, sources: e.sources }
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
          if (temporary) return
          const now = Date.now()
          upsert({
            ...useApp.getState().conversations.find((c) => c.id === convId),
            id: convId,
            title: e.title,
            modelId: mid,
            archived:
              useApp.getState().conversations.find((c) => c.id === convId)?.archived ?? false,
            pinned: useApp.getState().conversations.find((c) => c.id === convId)?.pinned ?? false,
            createdAt: now,
            updatedAt: now,
          })
        }
      }
      try {
        await streamChat(convId, { ...body, useAutomaticMemory: advancedTools, modelId: mid }, onEvent, ctl.signal)
      } catch (err) {
        if (session !== owner) return
        stopThinking()
        if (ctl.signal.aborted || started) {
          patchLast(convId, (m) => ({
            ...m,
            status: ctl.signal.aborted ? 'stopped' : 'error',
            error: ctl.signal.aborted ? '' : errorText(err),
          }))
        }
        if (!ctl.signal.aborted) {
          onApiError(err)
          if (session !== owner) return
          // Nothing was saved: take back the placeholders.
          setMsgs(convId, (list) =>
            list.filter((m) => m.id !== 'pending-user' && m.id !== 'pending-bot'),
          )
          notify(errorText(err), true)
          if (err instanceof ApiError && err.status === 402) void refreshAccount()
          if (!started) opts.onFail?.()
        }
      } finally {
        if (useChat.getState().running[convId] === ctl) setRunning(convId, null)
      }
    },
    [notify, onApiError, patchLast, refreshAccount, setBalance, upsert, temporary],
  )

  const send = async (text: string, mediaIds: string[], restore: (targetKey?: string) => void, search: boolean, verifyCitation?: CitationRef) => {
    if (!model || streaming || remoteStreaming) return false
    let convId = id
    const owner = session
    if (!convId) {
      try {
        const r = await api<{ conversation: Conversation }>('POST', '/web/conversations', {
          temporary,
          modelId: model.id,
        })
        if (owner !== session) return false
        convId = r.conversation.id
        if (!temporary) upsert(r.conversation)
        location.hash = temporary ? `#/temporary/${convId}` : chatPath(convId)
      } catch (err) {
        if (owner !== session) return false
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
    void run(convId, { text, mediaIds, search, verifyCitation }, model.id, {
      onFail: () => restore(temporary ? `temporary-${convId}` : convId!),
    })
    return true
  }

  const [canvas, setCanvas] = useState<{ conversationId: string; message: Message } | null>(null)
  const [voiceId, setVoiceId] = useState<string | null>(null)
  const [documentPanelId, setDocumentPanelId] = useState<string | null>(null)
  const [imagePanelId, setImagePanelId] = useState<string | null>(null)
  const hasImageModel = useApp((state) => state.models.some((m) => m.kind === 'image'))
  const [shareId, setShareId] = useState<string | null>(null)
  const [branching, setBranching] = useState(false)
  const branch = async (messageId: string) => {
    if (!id || branching) return
    const owner = session
    setBranching(true)
    try {
      const { conversation } = await api<{ conversation: Conversation }>(
        'POST',
        '/web/conversations',
        {
          sourceConversationId: id,
          throughMessageId: messageId,
        },
      )
      if (owner !== session) return
      upsert(conversation)
      const route = parseRoute(location.hash)
      if (route.name === 'chat' && route.id === id) location.hash = chatPath(conversation.id)
    } catch (err) {
      if (owner !== session) return
      onApiError(err)
      notify(errorText(err), true)
    } finally {
      setBranching(false)
    }
  }

  // Edit and retry in a separate conversation so later turns and the original answer survive.
  const revise = async (user: Message, text = user.text) => {
    if (!id || !model || streaming || remoteStreaming || branching || user.role !== 'user') return
    const owner = session
    setBranching(true)
    try {
      const { conversation } = await api<{ conversation: Conversation }>(
        'POST',
        '/web/conversations',
        {
          sourceConversationId: id,
          beforeUserMessageId: user.id,
        },
      )
      if (owner !== session) return
      upsert(conversation)
      const copy = await api<{ messages: Message[] }>(
        'GET',
        `/web/conversations/${conversation.id}`,
      )
      if (owner !== session) return
      const now = Date.now()
      setMsgs(conversation.id, () => [
        ...copy.messages,
        blank('pending-user', 'user', now, { text, media: user.media, status: 'done' }),
        blank('pending-bot', 'assistant', now + 1, { modelId: model.id }),
      ])
      const route = parseRoute(location.hash)
      if (route.name === 'chat' && route.id === id) location.hash = chatPath(conversation.id)
      void run(conversation.id, { text, mediaIds: user.media }, model.id, {
        onFail: () => void reloadMsgs(conversation.id),
      })
    } catch (err) {
      if (owner !== session) return
      onApiError(err)
      notify(errorText(err), true)
    } finally {
      setBranching(false)
    }
  }
  const lastAnswer = messages.at(-1)
  const answerStatus = lastAnswer?.role === 'assistant' ? lastAnswer.status : undefined
  const stopReply = async () => {
    if (!id) return
    const controller = useChat.getState().running[id]
    if (!lastAnswer || lastAnswer.id.startsWith('pending')) {
      controller?.abort()
      return
    }
    try {
      await api('POST', `/web/conversations/${id}/replies/${lastAnswer.id}/stop`)
      if (!controller) await reloadMsgs(id)
    } catch (err) {
      onApiError(err)
      notify(errorText(err), true)
    }
  }
  const announcement =
    streaming || remoteStreaming
      ? '正在生成回答'
      : answerStatus === 'error'
        ? lastAnswer?.text ? '回答生成失败，已保留部分回答' : '回答生成失败'
        : answerStatus === 'stopped'
          ? '回答已停止'
          : answerStatus === 'done'
            ? '回答已完成'
            : ''
  const [toolsFor, setToolsFor] = useState<string | null>(null)
  const empty = !historyError && !loading && messages.length === 0

  const tools = [
    ...(advancedTools && id && supportsVoiceSession
      ? [{ label: '语音对话', Icon: Headphones, run: () => setVoiceId(id) }]
      : []),
    ...(id && !temporary
      ? [{ label: '对话资料', Icon: Files, run: () => setDocumentPanelId(id) }]
      : []),
    ...(id && !temporary && hasImageModel
      ? [{ label: '对话图片', Icon: ImagePlus, run: () => setImagePanelId(id) }]
      : []),
    ...(id && messages.length && !streaming
      ? [
          {
            label: '导出对话文字',
            Icon: Download,
            run: () => downloadTranscript(conversation?.title || '对话', messages),
          },
        ]
      : []),
    ...(id && !temporary ? [{ label: '分享对话', Icon: Share2, run: () => setShareId(id) }] : []),
  ]
  const renderTools = (mobile: boolean) => (
    <>
      {conversation?.parentId && (
        <a
          className="flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm hover:bg-muted"
          href={chatPath(conversation.parentId)}
          onClick={() => setToolsFor(null)}
        >
          {mobile && <GitBranch className="size-4" />}返回原对话
        </a>
      )}
      {tools.map(({ label, Icon, run }) => (
        <button
          key={label}
          type="button"
          aria-label={label}
          title={label}
          className="flex min-h-11 min-w-11 items-center gap-2 rounded-lg px-2 text-sm text-fg-soft hover:bg-muted md:justify-center"
          onClick={() => {
            setToolsFor(null)
            run()
          }}
        >
          <Icon className="size-4" />
          {mobile && label}
        </button>
      ))}
      <UpgradeButton onOpen={() => setToolsFor(null)} />
    </>
  )
  return (
    <div className="flex h-full min-w-0 flex-col">
      <span role="status" aria-atomic="true" className="sr-only">
        {announcement}
      </span>
      <div className="flex h-12 shrink-0 items-center gap-3 px-3 max-md:pl-14 md:pl-[var(--top-pad,0.75rem)]">
        <span className="min-w-0 flex-1 truncate text-sm text-fg-soft">
          {temporary ? '临时对话' : conversation?.title}
        </span>
        {(!id || temporary) && (
          <a
            className="shrink-0 rounded p-2 text-sm text-fg-soft hover:bg-muted"
            href={temporary ? '#/' : '#/temporary'}
          >
            {temporary ? '退出临时模式' : '临时对话'}
          </a>
        )}
        {id && canvas?.conversationId === id && (
          <CanvasEditor
            conversationId={id}
            messageId={canvas.message.id}
            original={canvas.message.text}
            onClose={() => setCanvas(null)}
          />
        )}

        {id && voiceId === id && (
          <VoiceSession
            key={id}
            busy={streaming || remoteStreaming}
            answer={messages.findLast((m) => m.role === 'assistant')}
            onClose={() => setVoiceId(null)}
            onSend={(text, rejected) => send(text, [], rejected, false)}
            onStop={() => void stopReply()}
          />
        )}

        {id && documentPanelId === id && (
          <ConversationDocuments
            projectId={conversation?.projectId}
            key={id}
            id={id}
            onClose={() => setDocumentPanelId(null)}
            onQuote={(text) => {
              useDrafts.setState((s) => {
                const draft = s[id] ?? emptyDraft
                return { [id]: { ...draft, text: [draft.text, text].filter(Boolean).join('\n\n') } }
              })
              useApp.getState().focusComposer()
            }}
          />
        )}

        {id && imagePanelId === id && (
          <Modal title="对话图片" wide onClose={() => setImagePanelId(null)}>
            <ImagesView key={id} conversationId={id} />
          </Modal>
        )}

        {id && shareId === id && <ShareDialog id={id} onClose={() => setShareId(null)} />}
        <div className={clsx('items-center gap-1', id ? 'hidden md:flex' : 'flex')}>
          {renderTools(false)}
        </div>
        {id && (
          <button
            type="button"
            aria-label="对话工具"
            aria-haspopup="dialog"
            className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-muted md:hidden"
            onClick={() => setToolsFor(id)}
          >
            <MoreHorizontal className="size-5" />
          </button>
        )}
        {id && toolsFor === id && (
          <Modal title="对话工具" onClose={() => setToolsFor(null)}>
            <div className="grid gap-1 px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              {renderTools(true)}
            </div>
          </Modal>
        )}
      </div>
      <div
        className={clsx(
          'flex min-h-0 flex-1 flex-col',
          empty && 'chat-empty justify-center pb-[12vh]',
        )}
      >
        <div className={clsx('relative min-h-0', empty ? 'shrink-0' : 'flex-1')}>
          <div
            ref={scroller}
            role="region"
            aria-label="对话记录"
            className={clsx(!empty && 'h-full overflow-y-auto')}
            onScroll={(e) => {
              const el = e.currentTarget
              stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
              setAway(!stick.current)
            }}
          >
            {historyError && (
              <div
                role="alert"
                className="mx-auto flex max-w-xl flex-wrap items-center justify-center gap-2 p-4 text-sm"
              >
                <span>对话记录加载失败。{historyError}</span>
                <button
                  type="button"
                  className="min-h-11 rounded-lg px-3 underline"
                  onClick={() => retryRead((attempt) => attempt + 1)}
                >
                  重新加载对话
                </button>
              </div>
            )}
            {loading && (
              <div className="flex justify-center pt-20 text-fg-faint">
                <Loader2 className="spin size-5" />
              </div>
            )}
            {empty && (
              <div className="mx-auto flex max-w-md flex-col items-center gap-3 px-6 pb-6 text-center">
                <img src="logo-mark.svg" alt="" className="size-12" />
                <h1 className="text-2xl font-semibold">
                  {temporary ? '临时对话' : '今天想聊点什么？'}
                </h1>
                {temporary && (
                  <p className="text-sm text-fg-soft">
                    不进入历史记录。此链接可在 24 小时内继续访问。
                  </p>
                )}
                {!models.length && (
                  <p className="text-sm text-fg-soft">暂时没有可用的模型，请稍后再来。</p>
                )}
              </div>
            )}
            <div ref={transcript} className="mx-auto max-w-3xl space-y-6 px-4 py-4">
              {messages.map((m, i) => (
                <article
                  key={m.id}
                  aria-labelledby={`heading-${m.id}`}
                  id={`message-${m.id}`}
                  tabIndex={-1}
                  className={m.id === messageId ? 'rounded-xl ring-2 ring-accent/50' : undefined}
                >
                  <h2 id={`heading-${m.id}`} className="sr-only">
                    第 {i + 1} 条消息，{m.role === 'user' ? '你的提问' : '助手回答'}
                  </h2>
                  <MessageItem
                    m={m}
                    retryable={!temporary && messages[i - 1]?.role === 'user'}
                    editable={
                      !temporary &&
                      !streaming &&
                      !remoteStreaming &&
                      !branching &&
                      !m.id.startsWith('pending')
                    }
                    busy={streaming || remoteStreaming || branching}
                    onRegenerate={() => void revise(messages[i - 1]!)}
                    onVerify={advancedTools && model && !streaming && !remoteStreaming && !branching ? (paragraph, url) => {
                      void send(`核对此段回答的引用依据：\n${paragraph}`, [], () => {}, false, { messageId: m.id, url })
                    } : undefined}
                    onCanvas={() => id && setCanvas({ conversationId: id, message: m })}
                    onBranch={() => void branch(m.id)}
                    branching={branching}
                    temporary={temporary}
                    onEdit={(text) => void revise(m, text)}
                  />
                  {versions.has(m.id) && (
                    <select
                      aria-label="切换对话版本"
                      className="mt-2 max-w-full rounded bg-muted p-1 text-xs"
                      value=""
                      onChange={(e) => {
                        if (e.target.value) location.hash = chatPath(e.target.value)
                      }}
                    >
                      <option value="">查看其他版本（{versions.get(m.id)!.length}）</option>
                      {versions.get(m.id)!.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.title} · {new Date(v.createdAt).toLocaleString()}
                        </option>
                      ))}
                    </select>
                  )}
                </article>
              ))}
            </div>
          </div>
          {away && !empty && (
            <button
              type="button"
              aria-label="回到底部"
              title="回到底部"
              onClick={jumpToEnd}
              className="absolute bottom-3 left-1/2 flex size-11 -translate-x-1/2 items-center justify-center rounded-full border border-line bg-surface text-fg-soft shadow-md hover:bg-muted hover:text-fg"
            >
              <ArrowDown className="size-4" />
            </button>
          )}
        </div>
        {lastAnswer?.role === 'assistant' && (
          <button
            type="button"
            className="sr-only focus:not-sr-only focus:mx-auto focus:rounded-lg focus:bg-muted focus:px-3 focus:py-2"
            onClick={() => {
              const article = document.getElementById(`message-${lastAnswer.id}`)
              article?.focus({ preventScroll: true })
              article?.scrollIntoView({ block: 'start' })
            }}
          >
            跳到最近回答
          </button>
        )}
        <Composer
          key={id ?? 'new'}
          useDrafts={useDrafts}
          convKey={temporary ? `temporary-${id ?? 'new'}` : (id ?? 'new')}
          models={models}
          model={model?.id ?? null}
          streaming={streaming}
          remoteStreaming={remoteStreaming}
          vision={!!model?.vision}
          onSend={send}
          onStop={() => void stopReply()}
          onPick={pick}
          suggestions={empty && !!model}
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
  temporary,
  retryable,
  editable,
  busy,
  onRegenerate,
  onVerify,
  onCanvas,
  onBranch,
  branching,
  onEdit,
}: {
  m: Message
  temporary: boolean
  retryable: boolean
  editable: boolean
  busy: boolean
  onRegenerate: () => void
  onVerify?: (paragraph: string, url: string) => void
  onCanvas: () => void
  onBranch: () => void
  branching: boolean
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
                if (isImeKey(e.nativeEvent)) return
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
        <Markdown text={m.text} sources={m.sources} onVerify={onVerify} />
      ) : (
        streaming && <span className="pulse-soft text-sm text-fg-faint">正在回复…</span>
      )}
      {m.error && (
        <p className="mt-2 flex flex-wrap items-center gap-x-3 text-sm text-red-600">
          <span>{m.error}</span>
          {retryable && !busy && (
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
      {!!m.sources?.length && (
        <details className="my-2 rounded-lg border border-line p-2 text-sm">
          <summary className="cursor-pointer">检索来源（{m.sources.length}）</summary>
          <ol className="mt-2 list-decimal space-y-2 pl-5">
            {m.sources.map((s) => (
              <li key={s.url}>
                <a href={s.url} target="_blank" rel="noreferrer" className="underline">
                  {s.title}
                </a>
                <SourceEvidence source={s} />
              </li>
            ))}
          </ol>
        </details>
      )}
      {m.status === 'stopped' && <p className="mt-1 text-xs text-fg-faint">已停止</p>}
      {!streaming && (
        <div className="mt-1.5 flex items-center gap-1 text-xs text-fg-faint">
          {m.text && <CopyButton text={m.text} className={actionButton} />}
          {m.text && !temporary && (
            <button
              type="button"
              className={actionButton}
              title="编辑画布"
              aria-label="编辑画布"
              onClick={onCanvas}
            >
              <Pencil className="size-3.5" />
            </button>
          )}
          {advancedTools && m.text && <ReadAloud text={m.text} />}
          {retryable && !busy && (
            <button type="button" title="重新生成" onClick={onRegenerate} className={actionButton}>
              <RefreshCw className="size-3.5" />
            </button>
          )}
          {!temporary && !m.id.startsWith('pending') && (
            <button
              type="button"
              disabled={branching}
              title="从此处开启新对话"
              aria-label="从此处开启新对话"
              onClick={onBranch}
              className={actionButton}
            >
              <GitBranch className="size-3.5" />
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

type Attachment = Draft['files'][number]

function Composer({
  convKey,
  models,
  model,
  streaming,
  remoteStreaming,
  vision,
  onSend,
  onStop,
  onPick,
  useDrafts,
  suggestions,
}: {
  convKey: string
  models: ReturnType<typeof useApp.getState>['models']
  model: string | null
  streaming: boolean
  remoteStreaming: boolean
  vision: boolean
  onSend: (
    text: string,
    mediaIds: string[],
    restore: (targetKey?: string) => void,
    search: boolean,
  ) => Promise<boolean>
  onStop: () => void
  onPick: (id: string) => void
  useDrafts: ReturnType<typeof createDraftStore>
  suggestions: boolean
}) {
  const { text, files, uploading, research } = useDrafts((s) => s[convKey] ?? emptyDraft)
  const updateDraft = (fn: (draft: Draft) => Draft) =>
    useDrafts.setState((s) => ({ [convKey]: fn(s[convKey] ?? emptyDraft) }))
  const setText = (text: string) => updateDraft((draft) => ({ ...draft, text }))
  const setFiles = (next: Attachment[] | ((files: Attachment[]) => Attachment[])) =>
    updateDraft((draft) => ({
      ...draft,
      files: typeof next === 'function' ? next(draft.files) : next,
    }))
  const [online, setOnline] = useState(false)
  const submitting = useRef(false)
  const [dragging, setDragging] = useState(false)
  const [nudge, setNudge] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const notify = useApp((s) => s.notify)
  const area = useRef<HTMLTextAreaElement>(null)
  // On a phone Enter is a line break; sending is the button's job.
  const touch = useRef(matchMedia('(pointer: coarse)').matches).current
  const modelStatus = useApp((s) => s.modelStatus)
  const loadModels = useApp((s) => s.loadModels)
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

  const needsVision = !!model && !vision && files.length > 0

  // Hint for Enter pressed while a reply is still coming.
  useEffect(() => {
    if (!nudge) return
    const t = setTimeout(() => setNudge(false), 2500)
    return () => clearTimeout(t)
  }, [nudge])

  const add = async (list: File[]) => {
    const draft = useDrafts.getState()[convKey] ?? emptyDraft
    let slots = Math.max(0, 8 - draft.files.length - draft.uploading)
    const accepted = list.filter((file) => {
      if (acceptsDocument(file)) return true
      if (file.type.startsWith('image/') && vision && slots > 0) {
        slots--
        return true
      }
      notify(`${file.name} 无法添加，请检查文件类型、模型及图片数量`, true)
      return false
    })
    updateDraft((d) => ({ ...d, uploading: d.uploading + accepted.length }))
    for (const f of accepted) {
      try {
        if (acceptsDocument(f)) {
          const content = await readDocument(f)
          updateDraft((d) => ({ ...d, text: [d.text, content].filter(Boolean).join('\n\n') }))
          continue
        }
        const up = await uploadImage(f)
        setFiles((cur) => [...cur, { id: up.id, preview: mediaUrl(up.id) }])
      } catch (err) {
        notify(errorText(err), true)
      } finally {
        updateDraft((d) => ({ ...d, uploading: d.uploading - 1 }))
      }
    }
  }

  const submit = async () => {
    const t = text.trim()
    if ((!t && !files.length) || uploading || needsVision) return
    if (streaming) return setNudge(true)
    if (submitting.current || remoteStreaming || !model) return
    submitting.current = true
    updateDraft(() => emptyDraft)
    const restore = (targetKey = convKey) =>
      useDrafts.setState((drafts) => {
        const draft = drafts[targetKey] ?? emptyDraft
        return {
          [targetKey]: {
            ...draft,
            text: [text, draft.text].filter(Boolean).join('\n\n'),
            files: [...files, ...draft.files.filter((f) => !files.some((sent) => sent.id === f.id))],
          },
        }
      })
    try {
      if (
        !(await onSend(
          t,
          files.map((f) => f.id),
          restore,
          online,
        ))
      )
        restore()
    } finally {
      submitting.current = false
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
    void add([...e.dataTransfer.files])
  }

  return (
    <div className="shrink-0 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      {!model && (
        <div
          role="status"
          className="mx-auto mb-2 flex max-w-3xl items-center gap-2 text-sm text-fg-soft"
        >
          {modelStatus === 'loading'
            ? '正在载入对话模型…'
            : modelStatus === 'error'
              ? '对话模型载入失败'
              : '当前账号暂无可用对话模型'}
          {modelStatus !== 'loading' && (
            <button onClick={() => void loadModels()} className="rounded px-2 py-1 underline">
              重新载入模型
            </button>
          )}
        </div>
      )}
      {remoteStreaming && (
        <p role="status" className="mx-auto mb-2 max-w-3xl text-sm text-fg-soft">
          正在同步其他窗口中的回答…
        </p>
      )}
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
        {needsVision && (
          <p role="status" className="px-2 pb-1 text-sm text-fg-soft">
            图片已保留。请选择支持看图的模型，或移除图片后发送。
          </p>
        )}
        {online && (
          <button
            type="button"
            className="mb-1 rounded-full bg-muted px-3 py-1 text-xs"
            aria-label="关闭联网提问"
            onClick={() => setOnline(false)}
          >
            联网提问 ×
          </button>
        )}
        <textarea
          ref={area}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onPaste={onPaste}
          onKeyDown={(e) => {
            if (isImeKey(e.nativeEvent)) return
            if (e.key === 'Enter' && !e.shiftKey && !touch) {
              e.preventDefault()
              void submit()
            }
          }}
          rows={1}
          placeholder={touch ? '输入消息' : '输入消息，Enter 发送，Shift+Enter 换行'}
          aria-label="输入消息"
          className="block max-h-56 min-h-10 w-full resize-none bg-transparent px-2 py-2 text-base md:text-[15px] outline-none placeholder:text-fg-faint"
        />
        <div className="flex items-center justify-between gap-1 pt-1">
          <div className="flex min-w-0 items-center gap-1">
            <input
              ref={input}
              type="file"
              accept={[
                vision ? 'image/png,image/jpeg,image/webp,image/gif' : '',
                '.txt,.md,.xlsx,.csv,.tsv,.json,.log,.pdf,.pptx,.docx',
              ]
                .filter(Boolean)
                .join(',')}
              multiple
              hidden
              onChange={(e) => {
                void add([...(e.target.files ?? [])])
                e.target.value = ''
              }}
            />
            <button
              type="button"
              title="添加文件，文本会插入输入框"
              aria-label="添加文件"
              onClick={() => input.current?.click()}
              className="rounded-lg p-2 text-fg-soft hover:bg-muted hover:text-fg"
            >
              <Paperclip className="size-4" />
            </button>
            {advancedTools && <Dictate
              onText={(spoken) =>
                updateDraft((d) => ({ ...d, text: [d.text, spoken].filter(Boolean).join(' ') }))
              }
            />}
            {advancedTools && <SearchSources
              conversationId={
                convKey === 'new' || convKey.startsWith('temporary-') ? undefined : convKey
              }
              research={research}
              onResearch={(research) => updateDraft((draft) => ({ ...draft, research }))}
              online={online}
              onOnline={setOnline}
              onInsert={(content) =>
                updateDraft((d) => ({ ...d, text: [d.text, content].filter(Boolean).join('\n\n') }))
              }
            />}
            <ModelPicker models={models} value={model} onChange={onPick} up />
          </div>
          {streaming || remoteStreaming ? (
            <button
              type="button"
              onClick={onStop}
              title="停止"
              aria-label="停止"
              className={clsx(
                'flex size-11 shrink-0 md:size-8 items-center justify-center rounded-full bg-fg text-surface',
                nudge && 'ring-2 ring-accent ring-offset-2 ring-offset-surface',
              )}
            >
              <Square className="size-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void submit()}
              disabled={needsVision || remoteStreaming || (!text.trim() && !files.length) || !!uploading || !model}
              title="发送"
              aria-label="发送"
              className="flex size-11 shrink-0 md:size-8 items-center justify-center rounded-full bg-accent text-white hover:bg-accent-strong disabled:opacity-40"
            >
              <ArrowUp className="size-4" />
            </button>
          )}
        </div>
      </div>
      {suggestions ? (
        <div className="chat-suggestions mx-auto mt-3 flex max-w-3xl flex-wrap justify-center gap-2">
          {SUGGESTIONS.map((x) => (
            <button
              key={x.label}
              type="button"
              onClick={() => {
                setText(x.text)
                area.current?.focus()
              }}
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
