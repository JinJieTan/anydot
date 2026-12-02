import type { Catalog } from './catalog'

type Json = (status: number, body: unknown) => boolean

/** The admin API for channels and models ("METHOD /path" below /admin/api). */
export function createAdminCatalog(catalog: Catalog, fetchImpl: typeof fetch = fetch) {
  const state = () => ({ channels: catalog.adminChannels(), models: catalog.models() })

  return async function handle(
    route: string,
    body: Record<string, unknown>,
    json: Json,
  ): Promise<boolean> {
    const err = (status: number, message: string) => json(status, { error: message })
    const run = (fn: () => unknown) => {
      try {
        fn()
      } catch (e) {
        return err(400, (e as Error).message)
      }
      return json(200, state())
    }

    if (route === 'GET /catalog') return json(200, state())

    if (route === 'POST /channels') return run(() => catalog.saveChannel(null, body))
    let r = /^(PUT|DELETE|POST) \/channels\/([\w-]+)(\/test)?$/.exec(route)
    if (r) {
      const id = r[2]!
      if (r[3]) {
        if (r[1] !== 'POST') return false
        const ch = catalog.channel(id)
        if (!ch) return err(404, '渠道不存在')
        try {
          const res = await fetchImpl(`${ch.baseUrl}/models`, {
            headers: { Authorization: `Bearer ${ch.apiKey}` },
            signal: AbortSignal.timeout(15_000),
          })
          if (!res.ok) return json(200, { ok: false, error: `渠道返回 ${res.status}` })
          const j = (await res.json().catch(() => null)) as { data?: { id?: string }[] } | null
          return json(200, { ok: true, models: (j?.data ?? []).map((m) => m.id).filter(Boolean) })
        } catch (e) {
          return json(200, { ok: false, error: (e as Error).message })
        }
      }
      if (r[1] === 'PUT') return run(() => catalog.saveChannel(id, body))
      if (r[1] === 'DELETE') {
        const out = catalog.deleteChannel(id)
        if (out === 'missing') return err(404, '渠道不存在')
        if (out === 'in-use') return err(400, '这个渠道下还有模型，请先删除或改到其他渠道')
        return json(200, state())
      }
      return false
    }

    if (route === 'POST /models') return run(() => catalog.saveModel(null, body))
    r = /^(PUT|DELETE) \/models\/(.+)$/.exec(route)
    if (r) {
      const id = decodeURIComponent(r[2]!)
      if (r[1] === 'PUT') return run(() => catalog.saveModel(id, body))
      if (!catalog.deleteModel(id)) return err(404, '模型不存在')
      return json(200, state())
    }
    return false
  }
}
