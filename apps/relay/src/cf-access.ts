import type { IncomingMessage } from 'node:http'
import { JwksCache } from './jwks'
import type { CfAccessSettings } from './settings'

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
  private readonly jwks: JwksCache

  constructor(fetchImpl: typeof fetch = fetch) {
    this.jwks = new JwksCache(fetchImpl)
  }

  /** Throws with a user-facing message; returns the lowercased email. */
  async verify(token: string, cfg: CfAccessSettings): Promise<string> {
    if (!cfg.teamDomain || !cfg.aud) throw new Error('还没有配置 Cloudflare Access')
    let payload: Record<string, unknown>
    try {
      ;({ payload } = await this.jwks.verify(
        token,
        `https://${cfg.teamDomain}/cdn-cgi/access/certs`,
      ))
    } catch (err) {
      const msg = (err as Error).message
      throw new Error(
        msg.startsWith('找不到') ? '找不到 Access 令牌的签名公钥，请检查团队域名' : `Access ${msg}`,
        {
          cause: err,
        },
      )
    }
    if (payload.iss !== `https://${cfg.teamDomain}`)
      throw new Error('Access 令牌不是这个团队签发的')
    const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
    if (!auds.includes(cfg.aud)) throw new Error('Access 令牌的 AUD 和配置不一致')
    const email = String(payload.email ?? '').toLowerCase()
    if (!email) throw new Error('Access 令牌里没有邮箱（服务令牌不能登录后台）')
    return email
  }
}
