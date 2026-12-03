import type { WebSource } from './api'
import { create } from 'zustand'

export interface ResearchDraft {
  plan: string
  steps: {
    query: string
    sources?: WebSource[]
    error?: string
  }[]
  chosen: string[]
}
export interface Draft {
  research?: ResearchDraft
  text: string
  files: { id: string; preview: string }[]
  uploading: number
}

export const emptyDraft: Draft = { text: '', files: [], uploading: 0 }
const storageKey = (accountId: number) => `anydot.drafts.${accountId}`

export function clearDrafts(accountId: number) {
  try {
    sessionStorage.removeItem(storageKey(accountId))
  } catch {
    // Storage may be disabled in private browsing.
  }
}

export function createDraftStore(accountId: number) {
  const key = storageKey(accountId)
  const initial: Record<string, Draft> = {}
  try {
    const rows: unknown = JSON.parse(sessionStorage.getItem(key) ?? '{}')
    for (const [id, draft] of Object.entries(rows ?? {})) {
      if (!/^[\w-]+$/.test(id) || typeof draft?.text !== 'string' || !Array.isArray(draft.files))
        continue
      initial[id] = { text: draft.text, files: draft.files, uploading: 0, research: draft.research }
    }
  } catch {
    // An unreadable snapshot should never prevent writing a new message.
  }
  const store = create<Record<string, Draft>>(() => initial)
  return store
}

export function persistDrafts(accountId: number, drafts: Record<string, Draft>) {
  try {
    const entries = Object.entries(drafts).filter(
      ([, draft]) => draft.text || draft.files.length || draft.research?.plan,
    )
    if (entries.length)
      sessionStorage.setItem(storageKey(accountId), JSON.stringify(Object.fromEntries(entries)))
    else clearDrafts(accountId)
  } catch {
    // The active conversation remains usable when storage is full.
  }
}
