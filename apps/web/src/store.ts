import { clearDrafts } from './lib/drafts'
import { create } from 'zustand'
import {
  api,
  ApiError,
  type AccountConfig,
  type AccountView,
  type Conversation,
  type ModelInfo,
} from './lib/api'

interface Toast {
  id: number
  text: string
  error: boolean
}

interface State {
  /** From /client-config; null until loaded, or when the relay has no accounts. */
  config: AccountConfig | null
  accountReadFailed: boolean
  configLoaded: boolean
  /** undefined while loading, null when signed out. */
  account: AccountView | null | undefined
  historyStatus: 'loading' | 'ready' | 'error'
  modelStatus: 'loading' | 'ready' | 'error'
  models: ModelInfo[]
  conversations: Conversation[]
  toasts: Toast[]
  sidebarOpen: boolean
  /** Desktop: the sidebar is folded away. */
  sidebarCollapsed: boolean
  /** Bumped to ask the composer to take focus (new chat, shortcuts). */
  focusTick: number
  upgradeOpen: boolean

  loadConfig: () => Promise<void>
  refreshAccount: () => Promise<AccountView | null>
  setAccount: (a: AccountView | null) => void
  /** Patches the balance without refetching (a chat reply reports it). */
  setBalance: (available: number) => void
  loadModels: () => Promise<void>
  loadConversations: () => Promise<void>
  upsertConversation: (c: Conversation) => void
  removeConversation: (id: string) => void
  notify: (text: string, error?: boolean) => void
  setSidebar: (open: boolean) => void
  setSidebarCollapsed: (collapsed: boolean) => void
  focusComposer: () => void
  setUpgradeOpen: (open: boolean) => void
  /** A request failed: signed out means the login ended. */
  onApiError: (err: unknown) => void
}

let toastId = 0
let accountEpoch = 0

export const useApp = create<State>((set, get) => ({
  config: null,
  configLoaded: false,
  accountReadFailed: false,
  account: undefined,
  historyStatus: 'loading',
  modelStatus: 'loading',
  models: [],
  conversations: [],
  toasts: [],
  sidebarOpen: false,
  sidebarCollapsed: localStorage.getItem('anydot.sidebar') === 'collapsed',
  focusTick: 0,
  upgradeOpen: false,

  loadConfig: async () => {
    try {
      const r = await api<{ account?: AccountConfig }>('GET', '/client-config')
      set({ config: r.account ?? null, configLoaded: true })
    } catch {
      set({ configLoaded: true })
    }
  },
  refreshAccount: async () => {
    const epoch = accountEpoch
    try {
      const account = await api<AccountView>('GET', '/account')
      if (epoch !== accountEpoch) return get().account ?? null
      get().setAccount(account)
      return account
    } catch (err) {
      if (epoch !== accountEpoch) return get().account ?? null
      if (err instanceof ApiError && err.status === 401) get().setAccount(null)
      else if (get().account === undefined) set({ accountReadFailed: true })
      return null
    }
  },
  setAccount: (account) => {
    const previous = get().account
    if (account?.user.id !== previous?.user.id) {
      accountEpoch++
      if (previous) clearDrafts(previous.user.id)
      set({
        account,
        accountReadFailed: false,
        historyStatus: 'loading',
        modelStatus: 'loading',
        models: [],
        conversations: [],
        toasts: [],
        upgradeOpen: false,
        sidebarOpen: false,
      })
    } else set({ account, accountReadFailed: false })
  },
  setBalance: (available) =>
    set((s) =>
      s.account
        ? { account: { ...s.account, entitlement: { ...s.account.entitlement, available } } }
        : s,
    ),
  loadModels: async () => {
    set({ modelStatus: 'loading' })
    const epoch = accountEpoch
    const request = new AbortController()
    const timeout = window.setTimeout(() => request.abort(), 12000)
    try {
      const r = await api<{ models: ModelInfo[] }>('GET', '/web/models', undefined, request.signal)
      if (epoch === accountEpoch) set({ models: r.models, modelStatus: 'ready' })
    } catch (err) {
      if (epoch === accountEpoch) {
        set({ modelStatus: 'error' })
        get().onApiError(err)
      }
    } finally {
      window.clearTimeout(timeout)
    }
  },
  loadConversations: async () => {
    set({ historyStatus: 'loading' })
    const epoch = accountEpoch
    try {
      const r = await api<{ conversations: Conversation[] }>('GET', '/web/conversations')
      if (epoch === accountEpoch) set({ conversations: r.conversations, historyStatus: 'ready' })
    } catch (err) {
      if (epoch === accountEpoch) {
        set({ historyStatus: 'error' })
        get().onApiError(err)
      }
    }
  },
  upsertConversation: (c) =>
    set((s) => {
      const rest = s.conversations.filter((x) => x.id !== c.id)
      return { conversations: [c, ...rest].sort(byRecent) }
    }),
  removeConversation: (id) =>
    set((s) => ({ conversations: s.conversations.filter((c) => c.id !== id) })),
  notify: (text, error = false) => {
    const id = ++toastId
    set((s) => ({ toasts: [...s.toasts, { id, text, error }] }))
    setTimeout(
      () => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
      error ? 5000 : 2500,
    )
  },
  setSidebar: (sidebarOpen) => set({ sidebarOpen }),
  setSidebarCollapsed: (sidebarCollapsed) => {
    if (sidebarCollapsed) localStorage.setItem('anydot.sidebar', 'collapsed')
    else localStorage.removeItem('anydot.sidebar')
    set({ sidebarCollapsed })
  },
  focusComposer: () => set((s) => ({ focusTick: s.focusTick + 1 })),
  setUpgradeOpen: (upgradeOpen) => set({ upgradeOpen }),
  onApiError: (err) => {
    if (err instanceof ApiError && err.status === 401) get().setAccount(null)
  },
}))

const byRecent = (a: Conversation, b: Conversation) =>
  Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt

export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))
