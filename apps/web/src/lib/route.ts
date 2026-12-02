import { useEffect, useState } from 'react'

export type Route = { name: 'chat'; id: string | null } | { name: 'images' }

export function parseRoute(hash: string): Route {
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
