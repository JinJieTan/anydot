/** The relay's address: same origin under /ctl in production (nginx), a dev proxy locally. */
export const RELAY = (import.meta.env.VITE_RELAY_URL as string | undefined) ?? '/ctl'

export type Method = 'card' | 'alipay' | 'wechat'

export interface PublicPlan {
  id: string
  name: string
  description: string
  /** Major units (元 / dollars). */
  price: number
  currency: string
  monthlyTokens: number
}

/** What /client-config says about accounts. */
export interface AccountConfig {
  registration: boolean
  google: boolean
  /** '' = no Turnstile challenge. */
  turnstileSiteKey: string
  allowedDomains: string[]
  trialTokens: number
  trialDays: number
  methods: Method[]
  plans: PublicPlan[]
}

export interface Entitlement {
  plan: { id: string; name: string } | null
  paidUntil: number
  active: boolean
  cycleEnd: number
  cycleQuota: number
  cycleUsed: number
  trialTokens: number
  trialExpiresAt: number
  bonusTokens: number
  /** Points the account can spend right now. */
  available: number
  autoRenew: boolean
  subscriptionStatus: string | null
}

export interface AccountView {
  user: {
    id: number
    email: string
    name: string
    hasPassword: boolean
    google: boolean
    hasStripe: boolean
  }
  entitlement: Entitlement
  payments: {
    id: number
    createdAt: number
    paidAt: number | null
    kind: string
    method: string
    amount: number
    currency: string
    status: string
    planName: string
  }[]
  plans: PublicPlan[]
  methods: Method[]
}

export interface ModelInfo {
  id: string
  name: string
  description: string
  kind: 'chat' | 'image' | 'video'
  vision: boolean
  reasoning: boolean
  /** Points per 1000 input / output tokens, per request (image), per video second. */
  inPrice: number
  outPrice: number
  callPrice: number
  secondPrice: number
}

export interface Conversation {
  match?: { messageId: string; excerpt: string }
  projectId?: string | null
  temporary?: boolean
  parentId?: string | null
  parentMessageId?: string | null
  id: string
  title: string
  modelId: string
  archived: boolean
  pinned: boolean
  createdAt: number
  updatedAt: number
}

export interface CitationRef {
  messageId: string
  url: string
}

export interface WebSource {
  title: string
  url: string
  description: string
  excerptProvider?: 'brave'
  excerpt?: string
}

export interface Message {
  id: string
  role: 'user' | 'assistant'
  text: string
  sources?: WebSource[]
  thinking: string
  /** Media ids of attached images. */
  media: string[]
  modelId: string
  points: number
  status: 'streaming' | 'done' | 'stopped' | 'error'
  error: string
  createdAt: number
}

export interface Generation {
  id: string
  kind: 'image' | 'video'
  modelId: string
  prompt: string
  params: { n?: number; size?: string; referenceId?: string }
  status: 'running' | 'done' | 'error'
  media: string[]
  points: number
  error: string
  createdAt: number
  finishedAt: number | null
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

async function fail(r: Response): Promise<never> {
  const j = (await r.json().catch(() => ({}))) as { error?: string }
  throw new ApiError(j.error ?? `请求失败（${r.status}）`, r.status)
}

/** A JSON request to the relay with the login cookie. */
export async function api<T>(
  method: string,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const r = await fetch(`${RELAY}${path}`, {
    method,
    signal,
    credentials: 'include',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!r.ok) return fail(r)
  return (await r.json()) as T
}

export const mediaUrl = (id: string) => `${RELAY}/web/media/${id}`

export async function uploadImage(file: File): Promise<{ id: string; mime: string }> {
  const r = await fetch(`${RELAY}/web/media`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': file.type },
    body: file,
  })
  if (!r.ok) return fail(r)
  return ((await r.json()) as { media: { id: string; mime: string } }).media
}

export type ChatEvent =
  | {
      type: 'start'
      userMessageId: string
      assistantMessageId: string
      sources?: Message['sources']
    }
  | { type: 'delta'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'error'; message: string }
  | { type: 'done'; status: Message['status']; points: number; title: string; balance: number }

/** Sends a message and reports the reply as it streams. Rejects before the stream starts on errors. */
export async function streamChat(
  conversationId: string,
  body: { text?: string; mediaIds?: string[]; modelId: string; regenerate?: boolean; useAutomaticMemory?: boolean; verifyCitation?: CitationRef },
  onEvent: (e: ChatEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const r = await fetch(`${RELAY}/web/conversations/${conversationId}/chat`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  if (!r.ok || !r.body) return fail(r)
  const reader = r.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  let completed = false
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true })
    let nl: number
    while ((nl = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, nl)
      buf = buf.slice(nl + 2)
      const line = chunk.split('\n').find((l) => l.startsWith('data:'))
      if (!line) continue
      try {
        const event = JSON.parse(line.slice(5)) as ChatEvent
        if (event.type === 'done') completed = true
        onEvent(event)
      } catch {
        // a partial or foreign line
      }
    }
  }
  if (!completed) throw new Error('回复连接中断，可以重新生成')
}
