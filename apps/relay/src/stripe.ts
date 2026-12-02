import { createHmac, timingSafeEqual } from 'node:crypto'

const API = 'https://api.stripe.com/v1'
/** Webhook signatures older than this are refused (replay protection). */
export const WEBHOOK_TOLERANCE = 300

type Params = Record<string, unknown>

/** Stripe's form encoding: nested objects as a[b], arrays as a[0]. */
export function formEncode(params: Params, prefix = ''): string[] {
  const out: string[] = []
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue
    const key = prefix ? `${prefix}[${k}]` : k
    if (Array.isArray(v)) {
      v.forEach((item, i) => {
        if (item && typeof item === 'object')
          out.push(...formEncode(item as Params, `${key}[${i}]`))
        else out.push(`${encodeURIComponent(`${key}[${i}]`)}=${encodeURIComponent(String(item))}`)
      })
    } else if (typeof v === 'object') {
      out.push(...formEncode(v as Params, key))
    } else {
      out.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`)
    }
  }
  return out
}

export class StripeError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message)
  }
}

/** Minimal Stripe REST client over fetch. */
export class StripeApi {
  constructor(
    private readonly secretKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async call<T = Record<string, unknown>>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    params: Params = {},
    idempotencyKey?: string,
  ): Promise<T> {
    const body = formEncode(params).join('&')
    const url = method === 'GET' && body ? `${API}${path}?${body}` : `${API}${path}`
    const headers: Record<string, string> = { Authorization: `Bearer ${this.secretKey}` }
    if (method === 'POST') headers['Content-Type'] = 'application/x-www-form-urlencoded'
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey
    let res: Response
    try {
      res = await this.fetchImpl(url, {
        method,
        headers,
        body: method === 'POST' ? body : undefined,
        signal: AbortSignal.timeout(20_000),
      })
    } catch (err) {
      throw new StripeError(`连不上 Stripe：${(err as Error).message}`, 0)
    }
    const json = (await res.json().catch(() => ({}))) as {
      error?: { message?: string; code?: string }
    }
    if (!res.ok)
      throw new StripeError(
        json.error?.message ?? `Stripe 返回 ${res.status}`,
        res.status,
        json.error?.code,
      )
    return json as T
  }
}

export interface StripeEvent {
  id: string
  type: string
  created: number
  data: { object: Record<string, unknown> }
}

/**
 * Checks a webhook's Stripe-Signature header (v1 = HMAC-SHA256 of
 * "timestamp.payload") and returns the event. Throws when it doesn't verify
 * or is older than the tolerance.
 */
export function verifyWebhook(
  payload: Buffer,
  header: string | undefined,
  secret: string,
  now = Date.now() / 1000,
): StripeEvent {
  if (!header) throw new Error('missing signature')
  let t = 0
  const sigs: Buffer[] = []
  for (const part of header.split(',')) {
    const [k, v] = part.split('=', 2)
    if (k === 't') t = Number(v)
    else if (k === 'v1' && v && /^[0-9a-f]{64}$/i.test(v)) sigs.push(Buffer.from(v, 'hex'))
  }
  if (!t || !sigs.length) throw new Error('bad signature header')
  if (Math.abs(now - t) > WEBHOOK_TOLERANCE) throw new Error('signature too old')
  const want = createHmac('sha256', secret).update(`${t}.`).update(payload).digest()
  if (!sigs.some((s) => s.length === want.length && timingSafeEqual(s, want)))
    throw new Error('signature mismatch')
  const event = JSON.parse(payload.toString('utf8')) as StripeEvent
  if (!event?.id || !event.type || !event.data?.object) throw new Error('not an event')
  return event
}

/** For tests: a header Stripe would send for this payload. */
export function signWebhook(payload: string, secret: string, t = Math.floor(Date.now() / 1000)) {
  const sig = createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex')
  return `t=${t},v1=${sig}`
}
