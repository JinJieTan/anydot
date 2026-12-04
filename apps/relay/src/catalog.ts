import { randomBytes } from 'node:crypto'
import type { Db } from './db'
import { normalizeLlmBaseUrl } from './url'

export type ModelKind = 'chat' | 'image' | 'video'
const KINDS: ModelKind[] = ['chat', 'image', 'video']

/** An upstream gateway. Users never see channels, only the models routed to them. */
export interface Channel {
  id: string
  name: string
  baseUrl: string
  apiKey: string
  enabled: boolean
  note: string
  createdAt: number
}

/** A model users can pick; priced in points. */
export interface CatalogModel {
  id: string
  name: string
  description: string
  kind: ModelKind
  channelId: string
  upstreamModel: string
  vision: boolean
  reasoning: boolean
  /** Points per 1000 input tokens. */
  inPrice: number
  /** Points per 1000 output tokens. */
  outPrice: number
  /** Points per request (per image for image models). */
  callPrice: number
  /** Points per second of video. */
  secondPrice: number
  /**
   * Tokens (input first, then output) a chat request's callPrice covers; only the
   * excess is billed at inPrice/outPrice. 0: every token is billed.
   */
  includedTokens: number
  enabled: boolean
  sort: number
  createdAt: number
}

/** What clients get: no channel, no upstream id, no key. */
export interface PublicModel {
  id: string
  name: string
  description: string
  kind: ModelKind
  vision: boolean
  reasoning: boolean
  inPrice: number
  outPrice: number
  callPrice: number
  secondPrice: number
  includedTokens: number
}

export interface Usage {
  inputTokens?: number
  outputTokens?: number
  /** Requests, or images. */
  calls?: number
  seconds?: number
}

type Row = Record<string, unknown>

const toChannel = (r: Row): Channel => ({
  id: r.id as string,
  name: r.name as string,
  baseUrl: r.base_url as string,
  apiKey: r.api_key as string,
  enabled: r.enabled === 1,
  note: r.note as string,
  createdAt: r.created_at as number,
})

const toModel = (r: Row): CatalogModel => ({
  id: r.id as string,
  name: r.name as string,
  description: r.description as string,
  kind: r.kind as ModelKind,
  channelId: r.channel_id as string,
  upstreamModel: r.upstream_model as string,
  vision: r.vision === 1,
  reasoning: r.reasoning === 1,
  inPrice: r.in_price as number,
  outPrice: r.out_price as number,
  callPrice: r.call_price as number,
  secondPrice: r.second_price as number,
  includedTokens: (r.included_tokens as number) ?? 0,
  enabled: r.enabled === 1,
  sort: r.sort as number,
  createdAt: r.created_at as number,
})

const keyHint = (k: string) =>
  !k ? null : k.length <= 10 ? '••••' : `${k.slice(0, 3)}…${k.slice(-4)}`

function price(v: unknown, what: string): number {
  const n = Number(v ?? 0)
  if (!Number.isFinite(n) || n < 0 || n > 1e9) throw new Error(`${what}必须是不小于 0 的数字`)
  return Math.round(n * 1e6) / 1e6
}

function tokenCount(v: unknown, what: string): number {
  const n = Number(v ?? 0)
  if (!Number.isFinite(n) || n < 0 || n > 1e8) throw new Error(`${what}必须是不小于 0 的整数`)
  return Math.round(n)
}

/** Channels and the models routed to them, kept in anydot.db. */
export class Catalog {
  constructor(private readonly db: Db) {}

  // ── channels ──

  channels(): Channel[] {
    return this.db
      .prepare('SELECT * FROM channels ORDER BY created_at, id')
      .all()
      .map((r) => toChannel(r as Row))
  }

  channel(id: string): Channel | undefined {
    const r = this.db.prepare('SELECT * FROM channels WHERE id = ?').get(id)
    return r ? toChannel(r as Row) : undefined
  }

  /** Admin view: the key is never sent back, only a hint. */
  adminChannels() {
    const counts = new Map<string, number>()
    for (const r of this.db
      .prepare('SELECT channel_id, COUNT(*) AS n FROM catalog_models GROUP BY channel_id')
      .all() as { channel_id: string; n: number }[])
      counts.set(r.channel_id, r.n)
    return this.channels().map(({ apiKey, ...c }) => ({
      ...c,
      hasKey: !!apiKey,
      keyHint: keyHint(apiKey),
      models: counts.get(c.id) ?? 0,
    }))
  }

  saveChannel(id: string | null, input: Record<string, unknown>): Channel {
    const cur = id ? this.channel(id) : undefined
    if (id && !cur) throw new Error('渠道不存在')
    const name = input.name === undefined ? (cur?.name ?? '') : String(input.name).trim()
    if (!name || name.length > 60) throw new Error('请填写渠道名称（60 字以内）')
    let baseUrl = cur?.baseUrl ?? ''
    if (input.baseUrl !== undefined) {
      try {
        baseUrl = normalizeLlmBaseUrl(String(input.baseUrl))
      } catch (err) {
        throw new Error(`渠道地址无效：${(err as Error).message}`, { cause: err })
      }
    }
    if (!baseUrl) throw new Error('请填写渠道地址')
    // '' or absent keeps the key; null clears it.
    const apiKey =
      input.apiKey === null
        ? ''
        : typeof input.apiKey === 'string' && input.apiKey.trim()
          ? input.apiKey.trim()
          : (cur?.apiKey ?? '')
    if (!apiKey) throw new Error('请填写渠道的 API Key')
    const enabled = input.enabled === undefined ? (cur?.enabled ?? true) : !!input.enabled
    const note = input.note === undefined ? (cur?.note ?? '') : String(input.note).slice(0, 300)
    if (cur) {
      this.db
        .prepare(
          'UPDATE channels SET name = ?, base_url = ?, api_key = ?, enabled = ?, note = ? WHERE id = ?',
        )
        .run(name, baseUrl, apiKey, enabled ? 1 : 0, note, cur.id)
      return this.channel(cur.id)!
    }
    const nid = randomBytes(4).toString('hex')
    this.db
      .prepare(
        'INSERT INTO channels (id, name, base_url, api_key, enabled, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(nid, name, baseUrl, apiKey, enabled ? 1 : 0, note, Date.now())
    return this.channel(nid)!
  }

  deleteChannel(id: string): 'deleted' | 'missing' | 'in-use' {
    if (!this.channel(id)) return 'missing'
    const n = (
      this.db.prepare('SELECT COUNT(*) AS n FROM catalog_models WHERE channel_id = ?').get(id) as {
        n: number
      }
    ).n
    if (n) return 'in-use'
    this.db.prepare('DELETE FROM channels WHERE id = ?').run(id)
    return 'deleted'
  }

  // ── models ──

  models(): CatalogModel[] {
    return this.db
      .prepare('SELECT * FROM catalog_models ORDER BY sort, created_at, id')
      .all()
      .map((r) => toModel(r as Row))
  }

  model(id: string): CatalogModel | undefined {
    const r = this.db.prepare('SELECT * FROM catalog_models WHERE id = ?').get(id)
    return r ? toModel(r as Row) : undefined
  }

  /** Whether any model has been set up; until then the relay falls back to its single default upstream. */
  get empty(): boolean {
    return !this.db.prepare('SELECT 1 FROM catalog_models LIMIT 1').get()
  }

  saveModel(id: string | null, input: Record<string, unknown>): CatalogModel {
    const cur = id ? this.model(id) : undefined
    if (id && !cur) throw new Error('模型不存在')
    const mid = cur?.id ?? String(input.id ?? '').trim()
    if (!/^[\w.:/-]{1,80}$/.test(mid))
      throw new Error('模型 ID 只能包含字母、数字和 _ . : / -（80 字以内）')
    if (!cur && this.model(mid)) throw new Error('这个模型 ID 已经存在')
    const name = input.name === undefined ? (cur?.name ?? mid) : String(input.name).trim() || mid
    if (name.length > 80) throw new Error('显示名称太长')
    const kind = (input.kind === undefined ? (cur?.kind ?? 'chat') : input.kind) as ModelKind
    if (!KINDS.includes(kind)) throw new Error('模型类型无效')
    const channelId = String(input.channelId ?? cur?.channelId ?? '')
    if (!this.channel(channelId)) throw new Error('请选择一个渠道')
    const upstreamModel =
      input.upstreamModel === undefined
        ? (cur?.upstreamModel ?? mid)
        : String(input.upstreamModel).trim() || mid
    const bool = (k: keyof CatalogModel, key = k as string) =>
      input[key] === undefined ? (cur ? (cur[k] as boolean) : false) : !!input[key]
    const num = (k: 'inPrice' | 'outPrice' | 'callPrice' | 'secondPrice', what: string) =>
      input[k] === undefined ? (cur?.[k] ?? 0) : price(input[k], what)
    const next = {
      description:
        input.description === undefined
          ? (cur?.description ?? '')
          : String(input.description).slice(0, 300),
      vision: bool('vision'),
      reasoning: bool('reasoning'),
      inPrice: num('inPrice', '输入价格'),
      outPrice: num('outPrice', '输出价格'),
      callPrice: num('callPrice', '单次价格'),
      secondPrice: num('secondPrice', '每秒价格'),
      includedTokens:
        input.includedTokens === undefined
          ? (cur?.includedTokens ?? 0)
          : tokenCount(input.includedTokens, '每次包含 token '),
      enabled: input.enabled === undefined ? (cur?.enabled ?? true) : !!input.enabled,
      sort:
        input.sort === undefined
          ? (cur?.sort ?? 0)
          : Math.max(-9999, Math.min(9999, Math.round(Number(input.sort) || 0))),
    }
    const vals = [
      name,
      next.description,
      kind,
      channelId,
      upstreamModel,
      next.vision ? 1 : 0,
      next.reasoning ? 1 : 0,
      next.inPrice,
      next.outPrice,
      next.callPrice,
      next.secondPrice,
      next.includedTokens,
      next.enabled ? 1 : 0,
      next.sort,
    ] as const
    if (cur) {
      this.db
        .prepare(
          `UPDATE catalog_models SET name = ?, description = ?, kind = ?, channel_id = ?, upstream_model = ?,
             vision = ?, reasoning = ?, in_price = ?, out_price = ?, call_price = ?, second_price = ?,
             included_tokens = ?, enabled = ?, sort = ? WHERE id = ?`,
        )
        .run(...vals, cur.id)
    } else {
      this.db
        .prepare(
          `INSERT INTO catalog_models (name, description, kind, channel_id, upstream_model, vision, reasoning,
             in_price, out_price, call_price, second_price, included_tokens, enabled, sort, id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(...vals, mid, Date.now())
    }
    return this.model(mid)!
  }

  deleteModel(id: string): boolean {
    return this.db.prepare('DELETE FROM catalog_models WHERE id = ?').run(id).changes > 0
  }

  // ── what the relay uses ──

  /** The model and the channel to call for it; undefined when either is switched off. */
  resolve(id: string): { model: CatalogModel; channel: Channel } | undefined {
    const model = this.model(id)
    if (!model?.enabled) return undefined
    const channel = this.channel(model.channelId)
    return channel?.enabled ? { model, channel } : undefined
  }

  /** Models users may pick, restricted to `allowed` (a plan's list) when it isn't empty. */
  list(allowed: string[] = [], kind?: ModelKind): PublicModel[] {
    return this.models()
      .filter(
        (m) =>
          m.enabled &&
          this.channel(m.channelId)?.enabled &&
          (!kind || m.kind === kind) &&
          (!allowed.length || allowed.includes(m.id)),
      )
      .map((m) => ({
        id: m.id,
        name: m.name,
        description: m.description,
        kind: m.kind,
        vision: m.vision,
        reasoning: m.reasoning,
        inPrice: m.inPrice,
        outPrice: m.outPrice,
        callPrice: m.callPrice,
        secondPrice: m.secondPrice,
        includedTokens: m.includedTokens,
      }))
  }
}

/** Points a request costs, rounded up; 0 only when the model's prices say so. */
export function cost(
  m: Pick<CatalogModel, 'inPrice' | 'outPrice' | 'callPrice' | 'secondPrice'> &
    Partial<Pick<CatalogModel, 'includedTokens'>>,
  u: Usage,
): number {
  // Each request's callPrice covers its first includedTokens tokens, input first.
  const inTokens = u.inputTokens ?? 0
  const outTokens = u.outputTokens ?? 0
  const free = Math.max(0, m.includedTokens ?? 0) * (u.calls ?? 0)
  const billedIn = Math.max(0, inTokens - free)
  const billedOut = Math.max(0, outTokens - Math.max(0, free - inTokens))
  const raw =
    (billedIn / 1000) * m.inPrice +
    (billedOut / 1000) * m.outPrice +
    (u.calls ?? 0) * m.callPrice +
    (u.seconds ?? 0) * m.secondPrice
  return raw > 0 ? Math.ceil(raw - 1e-9) : 0
}
