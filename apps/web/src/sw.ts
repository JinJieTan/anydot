/**
 * Replaces the service worker earlier versions of the web app installed at
 * /sw.js: it clears its caches and unregisters itself, so old visitors stop
 * being served stale pages. The app itself uses no service worker.
 */
const sw = globalThis as unknown as ServiceWorkerGlobalScope

sw.addEventListener('install', () => void sw.skipWaiting())
sw.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) await caches.delete(key)
      await sw.registration.unregister()
      for (const client of await sw.clients.matchAll({ type: 'window' }))
        (client as WindowClient).navigate(client.url).catch(() => undefined)
    })(),
  )
})
