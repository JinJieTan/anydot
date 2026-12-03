import { useEffect, useState } from 'react'

export type Route =
  | { name: 'chat'; id: string | null; temporary?: boolean; messageId?: string }
  | { name: 'images' }
  | { name: 'projects' }
  | { name: 'shared'; token: string }
  /** The desktop app asks to be signed in: it listens on 127.0.0.1:port and expects `state` back. */
  | { name: 'desktop'; port: number; state: string }

export function parseRoute(hash: string): Route {
  const temp = /^#\/temporary(?:\/([\w-]+))?$/.exec(hash)
  if (temp) return { name: 'chat', id: temp[1] ?? null, temporary: true }
  const share = /^#\/share\/([a-f0-9-]{36})$/.exec(hash)
  if (share) return { name: 'shared', token: share[1]! }
  const d = /^#\/desktop\?(.*)$/.exec(hash)
  if (d) {
    const q = new URLSearchParams(d[1])
    const port = Number(q.get('port'))
    const state = q.get('state') ?? ''
    if (Number.isInteger(port) && port >= 1024 && port <= 65535 && /^[\w-]{16,100}$/.test(state))
      return { name: 'desktop', port, state }
  }
  if (hash === '#/projects') return { name: 'projects' }
  if (hash.startsWith('#/images')) return { name: 'images' }
  const m = /^#\/c\/([\w-]+)(?:\/message\/([\w-]+))?/.exec(hash)
  return { name: 'chat', id: m ? m[1]! : null, messageId: m?.[2] }
}

export const chatPath = (id: string | null) => (id ? `#/c/${id}` : '#/')

export function focusMessage(id: string) {
  const target = document.getElementById(`message-${id}`)
  if (!target) return false
  target.scrollIntoView({ block: 'start' })
  target.focus({ preventScroll: true })
  return true
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(location.hash))
  useEffect(() => {
    const on = () => setRoute(parseRoute(location.hash))
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return route
}
