import { inferCapabilities, listModels } from '@aitech/core'
import type { Store } from '@aitech/db'
import {
  DEFAULT_PROVIDER_NAME,
  DEFAULT_PROVIDER_URL,
  PLACEHOLDER_KEY,
} from './default-provider-constants'

/**
 * The built-in "AnyDot 默认" provider: requests go to the relay at anydot.app,
 * which adds the real key server-side (apps/relay/src/default-llm.ts). The
 * app only holds a placeholder key. Shared by the web worker and the desktop
 * main process; the relay decides which of the two it serves.
 */

export { DEFAULT_PROVIDER_NAME, DEFAULT_PROVIDER_URL }

/**
 * Makes sure the built-in default provider exists, adding it when the relay
 * offers it to this client. It cannot be deleted, so this also restores it
 * for installs where an older version let the user delete it. Retried on the
 * next start while the relay turns this client away. Returns whether it was added.
 */
export async function seedDefaultProvider(
  store: Store,
  encryptKey: (key: string) => string | Promise<string>,
  baseUrl = DEFAULT_PROVIDER_URL,
): Promise<boolean> {
  if (store.listProviders().some((p) => p.builtin)) return false
  let models: Awaited<ReturnType<typeof listModels>>
  try {
    models = await listModels(baseUrl, PLACEHOLDER_KEY)
  } catch {
    return false
  }
  if (!models.length) return false
  const p = store.createProvider({
    name: DEFAULT_PROVIDER_NAME,
    baseUrl,
    type: 'auto',
    keyRef: await encryptKey(PLACEHOLDER_KEY),
    builtin: true,
  })
  store.syncModels(
    p.id,
    models.map((m) => ({ id: m.id, capabilities: inferCapabilities(m.id, p.type) })),
  )
  return true
}
