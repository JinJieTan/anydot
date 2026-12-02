import {
  createPublicKey,
  verify as verifySignature,
  type JsonWebKey,
  type KeyObject,
} from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { CfAccessSettings } from './settings'

const JWKS_TTL = 60 * 60_000
/** Don't refetch keys for an unknown kid more often than this. */
const REFETCH_GAP = 60_000
const SKEW = 60

interface Jwks {
  keys: (JsonWebKey & { kid?: string })[]
}

const b64 = (s: string) => Buffer.from(s, 'base64url')

/** The Access token Cloudflare adds to requests it lets through. */
export function accessToken(req: IncomingMessage): string | null {
  const h = req.headers['cf-access-jwt-assertion']
  if (typeof h === 'string' && h) return h
  const m = /(?:^|;\s*)CF_Authorization=([^;]+)/.exec(req.headers.cookie ?? '')
  return m ? m[1]! : null
}

/**
 * Verifies Cloudflare Access JWTs (RS256) against the team's published keys:
 * signature, issuer, audience and expiry. Returns the user's email.
 */
export class CfAccessVerifier {
  private cache = new Map<string, { at: number; keys: Map<string, KeyObject> }>()
  private lastFetch = new Map<string, number>()

  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  /** Throws with a user-facing message; returns the lowercased email. */
  async verify(token: string, cfg: CfAccessSettings): Promise<string> {
    if (!cfg.teamDomain || !cfg.aud) throw new Error('还没有配置 Cloudflare Access')
    const parts = token.split('.')
    if (parts.length !== 3) throw new Error('Access 令牌格式不对')
    const [h, p, sig] = parts as [string, string, string]
    let header: { alg?: string; kid?: string }
    let payload: {
      aud?: string | string[]
      iss?: string
      exp?: number
      nbf?: number
      email?: string
    }
    try {
      header = JSON.parse(b64(h).toString('utf8')) as typeof header
      payload = JSON.parse(b64(p).toString('utf8')) as typeof payload
    } catch {
      throw new Error('Access 令牌格式不对')
    }
    if (header.alg !== 'RS256' || !header.kid) throw new Error('Access 令牌签名算法不支持')
    const key = await this.key(cfg.teamDomain, header.kid)
    if (!key) throw new Error('找不到 Access 令牌的签名公钥，请检查团队域名')
    if (!verifySignature('RSA-SHA256', Buffer.from(`${h}.${p}`), key, b64(sig)))
      throw new Error('Access 令牌签名无效')
    if (payload.iss !== `https://${cfg.teamDomain}`)
      throw new Error('Access 令牌不是这个团队签发的')
    const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
    if (!auds.includes(cfg.aud)) throw new Error('Access 令牌的 AUD 和配置不一致')
    const now = Date.now() / 1000
    if (typeof payload.exp !== 'number' || payload.exp + SKEW < now)
      throw new Error('Access 令牌已过期')
    if (typeof payload.nbf === 'number' && payload.nbf - SKEW > now)
      throw new Error('Access 令牌尚未生效')
    const email = String(payload.email ?? '').toLowerCase()
    if (!email) throw new Error('Access 令牌里没有邮箱（服务令牌不能登录后台）')
    return email
  }

  private async key(team: string, kid: string): Promise<KeyObject | undefined> {
    const now = Date.now()
    let entry = this.cache.get(team)
    const stale = !entry || now - entry.at > JWKS_TTL
    const missing =
      entry && !entry.keys.has(kid) && now - (this.lastFetch.get(team) ?? 0) > REFETCH_GAP
    if (stale || missing) {
      this.lastFetch.set(team, now)
      try {
        const res = await this.fetchImpl(`https://${team}/cdn-cgi/access/certs`, {
          signal: AbortSignal.timeout(8000),
        })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const jwks = (await res.json()) as Jwks
        const keys = new Map<string, KeyObject>()
        for (const k of jwks.keys ?? [])
          if (k.kid && k.kty === 'RSA') keys.set(k.kid, createPublicKey({ key: k, format: 'jwk' }))
        entry = { at: now, keys }
        this.cache.set(team, entry)
      } catch (err) {
        if (!entry)
          throw new Error(`拉取 Access 公钥失败：${(err as Error).message}`, { cause: err })
      }
    }
    return entry?.keys.get(kid)
  }
}
