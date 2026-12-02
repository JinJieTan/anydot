import { useEffect, useState } from 'react'

export type Route =
  | { name: 'chat'; id: string | null }
  | { name: 'images' }
  /** The desktop app asks to be signed in: it listens on 127.0.0.1:port and expects `state` back. */
  | { name: 'desktop'; port: number; state: string }

export function parseRoute(hash: string): Route {
  const d = /^#\/desktop\?(.*)$/.exec(hash)
  if (d) {
    const q = new URLSearchParams(d[1])
    const port = Number(q.get('port'))
    const state = q.get('state') ?? ''
    if (Number.isInteger(port) && port >= 1024 && port <= 65535 && /^[\w-]{16,100}$/.test(state))
      return { name: 'desktop', port, state }
  }
  if (hash.startsWith('#/images')) return { name: 'images' }
  const m = /^#\/c\/([\w-]+)/.exec(hash)
  return { name: 'chat', id: m ? m[1]! : null }
}

export const chatPath = (id: string | null) => (id ? `#/c/${id}` : '#/')

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(location.hash))
  useEffect(() => {
    const on = () => setRoute(parseRoute(location.hash))
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return route
}
