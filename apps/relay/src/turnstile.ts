import { randomUUID } from 'node:crypto'

export type TurnstileAction = 'login' | 'register' | 'reset'

export interface TurnstileConfig {
  siteKey: string
  secretKey: string
  /** Hostnames a solved challenge may come from; empty = don't check. */
  hostnames: string[]
}

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'

/**
 * Server-side check of a Cloudflare Turnstile token. Each token is good for
 * one verification (Cloudflare enforces that too). Returns an error message,
 * or null when it passed.
 */
export async function verifyTurnstile(
  cfg: TurnstileConfig,
  token: unknown,
  ip: string,
  action: TurnstileAction,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  if (!cfg.secretKey) return null
  if (typeof token !== 'string' || !token || token.length > 4096) return '请先完成人机验证'
  let result: {
    success?: boolean
    action?: string
    hostname?: string
    'error-codes'?: string[]
  }
  try {
    const res = await fetchImpl(VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        secret: cfg.secretKey,
        response: token,
        remoteip: ip,
        idempotency_key: randomUUID(),
      }),
      signal: AbortSignal.timeout(8000),
    })
    result = (await res.json()) as typeof result
  } catch {
    return '人机验证服务暂时连不上，请稍后再试'
  }
  if (!result.success) return '人机验证失败或已过期，请重新验证'
  if (result.action && result.action !== action) return '人机验证不匹配，请刷新页面重试'
  if (cfg.hostnames.length && result.hostname && !cfg.hostnames.includes(result.hostname))
    return '人机验证来源不匹配'
  return null
}
