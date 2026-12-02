import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { Store } from '@aitech/db'
import { PLACEHOLDER_KEY } from '../shared/default-provider-constants'
import type { AccountStatusDTO } from '../shared/ipc'

interface Deps {
  store: Store
  /** The relay (…/ctl) and the web app (https://anydot.app) the login goes through. */
  relayUrl: string
  webUrl: string
  encryptKey: (key: string) => string | Promise<string>
  decryptKey: (ref: string | null) => string | null | Promise<string | null>
  openExternal: (url: string) => void | Promise<void>
  /** The provider list changed. */
  invalidate: () => void
  fetch?: typeof fetch
  /** How long to wait for the browser, ms. */
  loginTimeout?: number
}

const PAGE = (title: string, body: string) =>
  `<!doctype html><meta charset="utf-8"><title>AnyDot</title><body style="font:16px system-ui;display:grid;place-items:center;height:100vh;margin:0;color:#1f1e1c;background:#faf9f5"><div style="text-align:center"><h2>${title}</h2><p>${body}</p></div>`

/**
 * The desktop's AnyDot account. Signing in goes through the browser: the web
 * app (already logged in there) hands a device token to a one-shot server on
 * 127.0.0.1. The token becomes the API key of the built-in default provider,
 * so every request to the relay is made as that account; there is no separate
 * place it is stored. Chats and files stay on this computer.
 */
export class AccountService {
  private pending: { server: Server; cancel: (reason: string) => void } | null = null

  constructor(private readonly d: Deps) {}

  private get fetchImpl() {
    return this.d.fetch ?? fetch
  }

  private provider() {
    return this.d.store.listProviders().find((p) => p.builtin)
  }

  private async token(): Promise<string | null> {
    const p = this.provider()
    if (!p) return null
    let key: string | null = null
    try {
      key = await this.d.decryptKey(p.keyRef)
    } catch {
      // An unreadable key counts as signed out.
    }
    return key && key !== PLACEHOLDER_KEY ? key : null
  }

  private async setToken(token: string | null) {
    const p = this.provider()
    if (!p) throw new Error('默认服务商还没准备好，请稍后再试')
    this.d.store.updateProvider(p.id, {
      keyRef: await this.d.encryptKey(token ?? PLACEHOLDER_KEY),
      enabled: true,
    })
    this.d.invalidate()
  }

  private async api(method: string, path: string, token: string, body?: unknown) {
    return this.fetchImpl(`${this.d.relayUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    })
  }

  private async view(res: Response): Promise<AccountStatusDTO> {
    const j = (await res.json()) as {
      user: { email: string }
      entitlement: {
        available: number
        active: boolean
        paidUntil: number
        plan: { name: string } | null
      }
    }
    return {
      signedIn: true,
      email: j.user.email,
      available: j.entitlement.available,
      planName: j.entitlement.active ? (j.entitlement.plan?.name ?? '会员') : null,
      paidUntil: j.entitlement.active ? j.entitlement.paidUntil : 0,
    }
  }

  async status(): Promise<AccountStatusDTO> {
    const token = await this.token()
    if (!token) return { signedIn: false }
    let res: Response
    try {
      res = await this.api('GET', '/account', token)
    } catch {
      return { signedIn: true, offline: true }
    }
    // Revoked or expired on the server: forget it.
    if (res.status === 401) {
      await this.setToken(null)
      return { signedIn: false }
    }
    if (!res.ok) return { signedIn: true, offline: true }
    return this.view(res)
  }

  /** Opens the browser and waits for it to hand the token to this computer. */
  async login(): Promise<AccountStatusDTO> {
    this.pending?.cancel('已取消')
    const state = randomBytes(18).toString('base64url')
    const server = createServer()
    const token = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(
        () => finish(new Error('登录超时，请重试')),
        this.d.loginTimeout ?? 5 * 60_000,
      )
      const finish = (err: Error | null, value?: string) => {
        clearTimeout(timer)
        this.pending = null
        server.close()
        server.closeAllConnections()
        if (err) reject(err)
        else resolve(value!)
      }
      this.pending = { server, cancel: (reason) => finish(new Error(reason)) }
      server.on('request', (req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const t = url.searchParams.get('token') ?? ''
        if (
          url.pathname !== '/callback' ||
          url.searchParams.get('state') !== state ||
          !/^adt_[\w-]+$/.test(t)
        ) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end(PAGE('登录失败', '请求无效，请回到 AnyDot 重新登录。'))
          return
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(PAGE('登录成功', '可以关闭这个页面，回到 AnyDot 了。'))
        finish(null, t)
      })
      server.on('error', (err) => finish(err))
      server.listen(0, '127.0.0.1', () => {
        const { port } = server.address() as { port: number }
        Promise.resolve(
          this.d.openExternal(`${this.d.webUrl}/#/desktop?port=${port}&state=${state}`),
        ).catch((err: unknown) => finish(err instanceof Error ? err : new Error(String(err))))
      })
    })
    await this.setToken(token)
    const st = await this.status()
    if (!st.signedIn) throw new Error('登录没有生效，请重试')
    return st
  }

  async logout(): Promise<AccountStatusDTO> {
    this.pending?.cancel('已取消')
    const token = await this.token()
    if (token) await this.api('DELETE', '/account/device-token', token).catch(() => undefined)
    await this.setToken(null)
    return { signedIn: false }
  }

  async redeem(code: string): Promise<AccountStatusDTO & { message: string }> {
    const token = await this.token()
    if (!token) throw new Error('请先登录')
    const res = await this.api('POST', '/account/redeem', token, { code: code.trim() })
    const j = (await res.json().catch(() => ({}))) as { error?: string; message?: string }
    if (!res.ok) throw new Error(j.error ?? `兑换失败（${res.status}）`)
    const st = await this.status()
    return { ...st, message: j.message ?? '兑换成功' }
  }
}
