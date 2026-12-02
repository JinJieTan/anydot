import { create } from 'zustand'
import { DEFAULT_CLIENT_CONFIG } from '../../../shared/client-config'
import type { ClientConfig } from '../../../shared/ipc'
import { invoke } from './api'

/** Client settings pushed from the AnyDot admin page; defaults until loaded. */
export const useClientConfig = create<ClientConfig & { loaded: boolean }>(() => ({
  ...DEFAULT_CLIENT_CONFIG,
  loaded: false,
}))

let started = false
export function loadClientConfig() {
  if (started) return
  started = true
  void invoke('app.clientConfig')
    .then((c) => useClientConfig.setState({ ...c, loaded: true }))
    .catch(() => useClientConfig.setState({ loaded: true }))
}
