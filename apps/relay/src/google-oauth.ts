import { createHash, randomBytes } from 'node:crypto'
import { JwksCache } from './jwks'

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs'
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com']
/** How long the user has to finish on Google's page. */
const FLOW_TTL = 10 * 60_000

interface Flow {
  verifier: string
  nonce: string
  next: string
  expires: number
}

export interface GoogleIdentity {
  sub: string
  email: string
  name: string
}

/**
 * Google sign-in: authorization code flow with PKCE, state and nonce. The
 * state lives here (memory, ten minutes) and is also bound to the browser by
 * a short-lived cookie the caller sets, so a callback URL can't be replayed
 * in someone else's browser.
 */
export class GoogleOAuth {
  private flows = new Map<string, Flow>()
  private readonly jwks: JwksCache

  constructor(private readonly fetchImpl: typeof fetch = fetch) {
    this.jwks = new JwksCache(fetchImpl)
  }

  /** Starts a login; returns Google's URL and the state for the browser cookie. */
  start(clientId: string, redirectUri: string, next: string): { url: string; state: string } {
    const now = Date.now()
    for (const [k, f] of this.flows) if (f.expires < now) this.flows.delete(k)
    if (this.flows.size > 10_000) this.flows.clear()
    const state = randomBytes(24).toString('base64url')
    const verifier = randomBytes(32).toString('base64url')
    const nonce = randomBytes(16).toString('base64url')
    this.flows.set(state, { verifier, nonce, next, expires: now + FLOW_TTL })
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const url = new URL(AUTH_URL)
    url.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      nonce,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      prompt: 'select_account',
    }).toString()
    return { url: url.toString(), state }
  }

  /**
   * Finishes a login. `cookieState` is the state from the browser's cookie;
   * throws with a user-facing message. Returns the verified identity and
   * where to send the user next.
   */
  async finish(
    cfg: { clientId: string; clientSecret: string },
    redirectUri: string,
    query: URLSearchParams,
    cookieState: string | null,
  ): Promise<GoogleIdentity & { next: string }> {
    if (query.get('error')) throw new Error('已取消 Google 登录')
    const state = query.get('state') ?? ''
    const code = query.get('code') ?? ''
    const flow = this.flows.get(state)
    this.flows.delete(state)
    if (!flow || flow.expires < Date.now() || !cookieState || cookieState !== state)
      throw new Error('登录已过期，请重新点「使用 Google 登录」')
    if (!code) throw new Error('Google 没有返回授权码')
    let tokens: { id_token?: string; error_description?: string }
    try {
      const res = await this.fetchImpl(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
          code_verifier: flow.verifier,
        }),
        signal: AbortSignal.timeout(10_000),
      })
      tokens = (await res.json()) as typeof tokens
      if (!res.ok) throw new Error(tokens.error_description ?? `HTTP ${res.status}`)
    } catch (err) {
      throw new Error(`Google 登录失败：${(err as Error).message}`, { cause: err })
    }
    if (!tokens.id_token) throw new Error('Google 没有返回身份信息')
    const { payload } = await this.jwks.verify(tokens.id_token, JWKS_URL)
    if (!ISSUERS.includes(String(payload.iss))) throw new Error('Google 身份签发方不对')
    const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
    if (!aud.includes(cfg.clientId)) throw new Error('Google 身份不是发给本站的')
    if (payload.nonce !== flow.nonce) throw new Error('Google 身份校验失败，请重试')
    if (payload.email_verified !== true) throw new Error('这个 Google 账号的邮箱还没有验证')
    const email = String(payload.email ?? '').toLowerCase()
    const sub = String(payload.sub ?? '')
    if (!email || !sub) throw new Error('Google 没有返回邮箱')
    return { sub, email, name: String(payload.name ?? ''), next: flow.next }
  }
}
