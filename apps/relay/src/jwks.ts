import {
  createPublicKey,
  verify as verifySignature,
  type JsonWebKey,
  type KeyObject,
} from 'node:crypto'

const JWKS_TTL = 60 * 60_000
/** Don't refetch keys for an unknown kid more often than this. */
const REFETCH_GAP = 60_000
/** Allowed clock skew, seconds. */
export const JWT_SKEW = 60

const b64 = (s: string) => Buffer.from(s, 'base64url')

export interface Jwt {
  header: { alg?: string; kid?: string }
  payload: Record<string, unknown>
}

/** Splits and decodes a JWT without checking it; throws on a malformed token. */
export function decodeJwt(token: string): Jwt & { signed: string; signature: Buffer } {
  const parts = token.split('.')
  if (parts.length !== 3) throw new Error('令牌格式不对')
  const [h, p, sig] = parts as [string, string, string]
  try {
    const header = JSON.parse(b64(h).toString('utf8')) as Jwt['header']
    const payload = JSON.parse(b64(p).toString('utf8')) as Record<string, unknown>
    if (!payload || typeof payload !== 'object') throw new Error()
    return { header, payload, signed: `${h}.${p}`, signature: b64(sig) }
  } catch {
    throw new Error('令牌格式不对')
  }
}

/**
 * RS256 public keys from a JWKS URL, cached for an hour and refetched (at
 * most once a minute) when a token names a key we haven't seen.
 */
export class JwksCache {
  private cache = new Map<string, { at: number; keys: Map<string, KeyObject> }>()
  private lastFetch = new Map<string, number>()

  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  async key(url: string, kid: string): Promise<KeyObject | undefined> {
    const now = Date.now()
    let entry = this.cache.get(url)
    const stale = !entry || now - entry.at > JWKS_TTL
    const missing =
      entry && !entry.keys.has(kid) && now - (this.lastFetch.get(url) ?? 0) > REFETCH_GAP
    if (stale || missing) {
      this.lastFetch.set(url, now)
      try {
        const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(8000) })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const jwks = (await res.json()) as { keys?: (JsonWebKey & { kid?: string })[] }
        const keys = new Map<string, KeyObject>()
        for (const k of jwks.keys ?? [])
          if (k.kid && k.kty === 'RSA') keys.set(k.kid, createPublicKey({ key: k, format: 'jwk' }))
        entry = { at: now, keys }
        this.cache.set(url, entry)
      } catch (err) {
        if (!entry) throw new Error(`拉取签名公钥失败：${(err as Error).message}`, { cause: err })
      }
    }
    return entry?.keys.get(kid)
  }

  /**
   * Verifies an RS256 JWT's signature against `url`'s keys, and its exp/nbf.
   * Issuer, audience and claims are the caller's to check. Throws with a
   * user-facing message.
   */
  async verify(token: string, url: string): Promise<Jwt> {
    const jwt = decodeJwt(token)
    if (jwt.header.alg !== 'RS256' || !jwt.header.kid) throw new Error('令牌签名算法不支持')
    const key = await this.key(url, jwt.header.kid)
    if (!key) throw new Error('找不到令牌的签名公钥')
    if (!verifySignature('RSA-SHA256', Buffer.from(jwt.signed), key, jwt.signature))
      throw new Error('令牌签名无效')
    const now = Date.now() / 1000
    const { exp, nbf } = jwt.payload
    if (typeof exp !== 'number' || exp + JWT_SKEW < now) throw new Error('令牌已过期')
    if (typeof nbf === 'number' && nbf - JWT_SKEW > now) throw new Error('令牌尚未生效')
    return { header: jwt.header, payload: jwt.payload }
  }
}
