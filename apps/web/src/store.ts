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
  configLoaded: boolean
  /** undefined while loading, null when signed out. */
  account: AccountView | null | undefined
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

export const useApp = create<State>((set, get) => ({
  config: null,
  configLoaded: false,
  account: undefined,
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
    try {
      const account = await api<AccountView>('GET', '/account')
      set({ account })
      return account
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) set({ account: null })
      else set((s) => ({ account: s.account ?? null }))
      return null
    }
  },
  setAccount: (account) => {
    set({ account })
    if (!account) set({ models: [], conversations: [] })
  },
  setBalance: (available) =>
    set((s) =>
      s.account
        ? { account: { ...s.account, entitlement: { ...s.account.entitlement, available } } }
        : s,
    ),
  loadModels: async () => {
    try {
      const r = await api<{ models: ModelInfo[] }>('GET', '/web/models')
      set({ models: r.models })
    } catch (err) {
      get().onApiError(err)
    }
  },
  loadConversations: async () => {
    try {
      const r = await api<{ conversations: Conversation[] }>('GET', '/web/conversations')
      set({ conversations: r.conversations })
    } catch (err) {
      get().onApiError(err)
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
