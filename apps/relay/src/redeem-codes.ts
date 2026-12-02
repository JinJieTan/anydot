import { randomInt } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Redeem codes for the default provider. A user enters one in the web app;
 * it then rides as the provider's API key, and the relay charges the tokens
 * each request used against the code's quota.
 */
export interface RedeemCode {
  code: string
  /** Admin's note: who it was given to. */
  label: string
  /** Total tokens (input + output) the code may use. */
  quota: number
  used: number
  enabled: boolean
  createdAt: number
  /** First time a user redeemed it in the web app. */
  redeemedAt: number | null
  lastUsedAt: number | null
  requests: number
  /** tokens: `quota` tokens; days: `days` of membership in `planId`. Older codes are tokens. */
  kind?: 'tokens' | 'days'
  days?: number
  planId?: string | null
  /** The account it was redeemed into; a code goes to one account only. */
  redeemedBy?: number | null
}

/** What a user sees about their own code. */
export interface RedeemStatus {
  quota: number
  used: number
  remaining: number
  enabled: boolean
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const MAX_CODES = 10_000
/** Usage is written at most this often; admin changes are written at once. */
const SAVE_DELAY = 2_000

export const normalizeCode = (s: string) =>
  s
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '')

/** 16 characters from a 32-letter alphabet (80 bits), shown as XXXX-XXXX-XXXX-XXXX. */
export function newCode(): string {
  return Array.from({ length: 16 }, () => ALPHABET[randomInt(32)]).join('')
}
export const formatCode = (c: string) => c.replace(/(.{4})(?=.)/g, '$1-')

export class RedeemCodes {
  private codes = new Map<string, RedeemCode>()
  private readonly file: string
  private timer: NodeJS.Timeout | null = null

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true })
    this.file = join(dataDir, 'redeem-codes.json')
    if (existsSync(this.file)) {
      const list = JSON.parse(readFileSync(this.file, 'utf8')) as RedeemCode[]
      for (const c of list) this.codes.set(c.code, c)
    }
  }

  list(): RedeemCode[] {
    return [...this.codes.values()].sort((a, b) => b.createdAt - a.createdAt).map((c) => ({ ...c }))
  }

  get(input: string): RedeemCode | undefined {
    return this.codes.get(normalizeCode(input))
  }

  status(c: RedeemCode): RedeemStatus {
    return {
      quota: c.quota,
      used: c.used,
      remaining: Math.max(0, c.quota - c.used),
      enabled: c.enabled,
    }
  }

  /** Throws with a user-facing message on invalid input. */
  create(input: {
    quota?: unknown
    label?: unknown
    count?: unknown
    kind?: unknown
    days?: unknown
    planId?: unknown
  }): RedeemCode[] {
    const kind = input.kind === 'days' ? 'days' : 'tokens'
    let days = 0
    let planId: string | null = null
    if (kind === 'days') {
      days = Number(input.days)
      if (!Number.isInteger(days) || days < 1 || days > 3650)
        throw new Error('天数必须是 1 到 3650 之间的整数')
      planId = String(input.planId ?? '').trim()
      if (!planId) throw new Error('请选择套餐')
    }
    const quota = kind === 'days' ? 1 : checkQuota(input.quota)
    const count = input.count === undefined || input.count === '' ? 1 : Number(input.count)
    if (!Number.isInteger(count) || count < 1 || count > 100)
      throw new Error('一次可以生成 1 到 100 个兑换码')
    if (this.codes.size + count > MAX_CODES) throw new Error('兑换码太多了，请先删除一些')
    const label = String(input.label ?? '')
      .trim()
      .slice(0, 60)
    const made: RedeemCode[] = []
    for (let i = 0; i < count; i++) {
      let code = newCode()
      while (this.codes.has(code)) code = newCode()
      const c: RedeemCode = {
        code,
        label,
        quota,
        used: 0,
        enabled: true,
        createdAt: Date.now(),
        redeemedAt: null,
        lastUsedAt: null,
        requests: 0,
        kind,
        days,
        planId,
        redeemedBy: null,
      }
      this.codes.set(code, c)
      made.push({ ...c })
    }
    this.save()
    return made
  }

  /** Throws with a user-facing message on invalid input; false if no such code. */
  update(input: string, patch: Record<string, unknown>): boolean {
    const c = this.get(input)
    if (!c) return false
    const next = { ...c }
    if (patch.quota !== undefined) next.quota = checkQuota(patch.quota)
    if (patch.label !== undefined) next.label = String(patch.label).trim().slice(0, 60)
    if (patch.enabled !== undefined) next.enabled = !!patch.enabled
    if (patch.resetUsage) next.used = 0
    this.codes.set(c.code, next)
    this.save()
    return true
  }

  remove(input: string): boolean {
    const ok = this.codes.delete(normalizeCode(input))
    if (ok) this.save()
    return ok
  }

  redeemed(c: RedeemCode) {
    if (c.redeemedAt) return
    c.redeemedAt = Date.now()
    this.saveSoon()
  }

  /** Marks a code as moved into an account: nothing left to use as a key. */
  claimed(c: RedeemCode, userId: number) {
    const live = this.codes.get(c.code)
    if (!live) return
    live.redeemedBy = userId
    live.redeemedAt ??= Date.now()
    live.used = live.quota
    live.lastUsedAt = Date.now()
    this.save()
  }

  charge(c: RedeemCode, tokens: number) {
    // The admin may have deleted or replaced it mid-request; charge the live entry.
    const live = this.codes.get(c.code)
    if (!live) return
    live.used += Math.max(0, Math.round(tokens))
    live.requests++
    live.lastUsedAt = Date.now()
    this.saveSoon()
  }

  private saveSoon() {
    if (this.timer) return
    this.timer = setTimeout(() => this.save(), SAVE_DELAY)
    this.timer.unref?.()
  }

  /** Writes pending usage now; called on shutdown. */
  flush() {
    if (this.timer) this.save()
  }

  private save() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify([...this.codes.values()], null, 2), { mode: 0o600 })
    renameSync(tmp, this.file)
  }
}

function checkQuota(v: unknown): number {
  const n = Number(v)
  if (!Number.isInteger(n) || n < 1 || n > 1_000_000_000_000)
    throw new Error('额度必须是正整数（单位 token）')
  return n
}

/**
 * Token usage a response reported, read from its JSON body or SSE events.
 * Handles OpenAI chat completions (`usage.prompt_tokens`), Responses
 * (`response.usage` in response.completed), Anthropic Messages
 * (`message.usage` in message_start, `usage` in message_delta) and the
 * images API (`usage.input_tokens`). Each field keeps its largest value,
 * since streams report running totals.
 */
export class UsageMeter {
  input = 0
  output = 0
  found = false
  bytes = 0
  private buf = ''
  private json: string[] = []
  private jsonSize = 0
  private sse: boolean | null = null

  /** Bodies larger than this (base64 images) are only counted, not parsed. */
  static MAX_JSON = 2 * 1024 * 1024

  push(chunk: Buffer | Uint8Array) {
    this.bytes += chunk.length
    const text = Buffer.from(chunk).toString('utf8')
    if (this.sse === null) this.sse = /^\s*(data|event|:)/.test(text)
    if (!this.sse) {
      if (this.jsonSize <= UsageMeter.MAX_JSON) {
        this.json.push(text)
        this.jsonSize += text.length
      }
      return
    }
    this.buf += text
    let nl: number
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      this.line(this.buf.slice(0, nl))
      this.buf = this.buf.slice(nl + 1)
    }
    if (this.buf.length > 1024 * 1024) this.buf = ''
  }

  end() {
    if (this.sse) {
      if (this.buf) this.line(this.buf)
      this.buf = ''
    } else if (this.json.length && this.jsonSize <= UsageMeter.MAX_JSON) {
      this.read(this.json.join(''))
    }
    this.json = []
  }

  get total() {
    return this.input + this.output
  }

  private line(l: string) {
    const m = /^data:\s?(.*)$/.exec(l.trimEnd())
    if (!m || !m[1] || !m[1].includes('usage')) return
    this.read(m[1])
  }

  private read(text: string) {
    let v: Record<string, unknown>
    try {
      v = JSON.parse(text) as Record<string, unknown>
    } catch {
      return
    }
    if (!v || typeof v !== 'object') return
    const sub = (k: string) =>
      v[k] && typeof v[k] === 'object' ? (v[k] as Record<string, unknown>) : null
    for (const u of [v.usage, sub('response')?.usage, sub('message')?.usage]) {
      if (!u || typeof u !== 'object') continue
      const n = (k: string) => {
        const x = (u as Record<string, unknown>)[k]
        return typeof x === 'number' && Number.isFinite(x) ? x : 0
      }
      const input =
        n('prompt_tokens') ||
        n('input_tokens') + n('cache_creation_input_tokens') + n('cache_read_input_tokens')
      const output = n('completion_tokens') || n('output_tokens')
      if (!input && !output) continue
      this.found = true
      this.input = Math.max(this.input, input)
      this.output = Math.max(this.output, output)
    }
  }
}
