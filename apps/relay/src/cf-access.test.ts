import { generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { CfAccessVerifier } from './cf-access'

const TEAM = 'myteam.cloudflareaccess.com'
const AUD = 'a'.repeat(64)
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }

const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
export function accessJwt(claims: Record<string, unknown> = {}, kid = 'k1') {
  const now = Math.floor(Date.now() / 1000)
  const h = enc({ alg: 'RS256', kid, typ: 'JWT' })
  const p = enc({
    aud: [AUD],
    iss: `https://${TEAM}`,
    email: 'Me@Example.com',
    exp: now + 600,
    iat: now,
    ...claims,
  })
  return `${h}.${p}.${sign('RSA-SHA256', Buffer.from(`${h}.${p}`), privateKey).toString('base64url')}`
}
export const accessFetch = (async (url: string | URL | Request) => {
  if (String(url) === `https://${TEAM}/cdn-cgi/access/certs`)
    return new Response(JSON.stringify({ keys: [jwk] }))
  return new Response('no', { status: 404 })
}) as typeof fetch
export const ACCESS = { teamDomain: TEAM, aud: AUD }

describe('CfAccessVerifier', () => {
  const cfg = { teamDomain: TEAM, aud: AUD, emails: ['me@example.com'] }
  const v = new CfAccessVerifier(accessFetch)

  it('accepts a valid token and lowercases the email', async () => {
    expect(await v.verify(accessJwt(), cfg)).toBe('me@example.com')
  })

  it('rejects wrong audience, issuer, expiry and signature', async () => {
    await expect(v.verify(accessJwt({ aud: ['b'.repeat(64)] }), cfg)).rejects.toThrow(/AUD/)
    await expect(
      v.verify(accessJwt({ iss: 'https://evil.cloudflareaccess.com' }), cfg),
    ).rejects.toThrow(/团队/)
    await expect(v.verify(accessJwt({ exp: 1 }), cfg)).rejects.toThrow(/过期/)
    const [h, p] = accessJwt().split('.')
    const forged = `${h}.${p}.${accessJwt({ email: 'eve@x.com' }).split('.')[2]}`
    await expect(v.verify(forged, cfg)).rejects.toThrow(/签名/)
    await expect(v.verify(accessJwt({}, 'other'), cfg)).rejects.toThrow(/公钥/)
  })
})

describe('admin login via Cloudflare Access', () => {
  it('logs in an allowed email without a password, and serves client config', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { startRelay } = await import('./server')
    const dataDir = mkdtempSync(join(tmpdir(), 'relay-access-'))
    const logs: string[] = []
    const r = await startRelay(
      {
        port: 0,
        host: '127.0.0.1',
        auth: 'open',
        allowedUpstreams: [],
        dataDir,
        vapidSubject: 'mailto:test@example.com',
        maxConnectionsPerIp: 20,
        messageRate: 50,
      },
      { fetch: accessFetch, log: (...a) => logs.push(a.join(' ')) },
    )
    try {
      const api = (
        method: string,
        path: string,
        body?: unknown,
        headers: Record<string, string> = {},
      ) =>
        fetch(`${r.url}/admin/api${path}`, {
          method,
          headers: { 'Content-Type': 'application/json', ...headers },
          body: body ? JSON.stringify(body) : undefined,
        })
      const code = /setup code (\w+)/.exec(logs.join('\n'))![1]
      const setup = await api('POST', '/setup', {
        code,
        username: 'admin',
        password: 'password-123',
      })
      const { session } = (await setup.json()) as { session: string }
      const auth = { Authorization: `Bearer ${session}` }

      // Not configured yet: no Access login.
      expect(
        (await api('POST', '/access-login', undefined, { 'Cf-Access-Jwt-Assertion': accessJwt() }))
          .status,
      ).toBe(401)

      expect(
        (
          await api(
            'PUT',
            '/settings',
            { cfAccess: { teamDomain: 'myteam', aud: ACCESS.aud } },
            auth,
          )
        ).status,
      ).toBe(400)
      const saved = await api(
        'PUT',
        '/settings',
        { cfAccess: { teamDomain: 'myteam', aud: ACCESS.aud, emails: ['me@example.com'] } },
        { ...auth, 'Cf-Access-Jwt-Assertion': accessJwt() },
      )
      expect(((await saved.json()) as { accessCheck: string }).accessCheck).toMatch(/已验证/)
      expect(await (await api('GET', '/status')).json()).toEqual({
        setup: false,
        accessLogin: true,
      })

      const ok = await api('POST', '/access-login', undefined, {
        Cookie: `CF_Authorization=${accessJwt()}`,
      })
      expect(ok.status).toBe(200)
      const body = (await ok.json()) as { session: string; state: { accessEmail: string } }
      expect(body.state.accessEmail).toBe('me@example.com')
      expect(
        (await api('GET', '/state', undefined, { Authorization: `Bearer ${body.session}` })).status,
      ).toBe(200)

      const other = await api('POST', '/access-login', undefined, {
        'Cf-Access-Jwt-Assertion': accessJwt({ email: 'eve@example.com' }),
      })
      expect(other.status).toBe(401)

      // Client config is public and editable.
      await api(
        'PUT',
        '/settings',
        { client: { announcement: '维护通知', feedbackEnabled: false } },
        auth,
      )
      const cc = (await (await fetch(`${r.url}/client-config`)).json()) as Record<string, unknown>
      expect(cc).toMatchObject({ announcement: '维护通知', feedbackEnabled: false })
      expect(
        (await fetch(`${r.url}/feedback`, { method: 'POST', body: '{"message":"hi"}' })).status,
      ).toBe(403)

      // Runtime settings validate.
      expect((await api('PUT', '/settings', { trustedProxies: ['nope'] }, auth)).status).toBe(400)
      expect(
        (
          await api(
            'PUT',
            '/settings',
            { trustedProxies: ['172.17.0.1'], publicUrl: 'https://x.test/ctl' },
            auth,
          )
        ).status,
      ).toBe(200)
      const info = (await (await fetch(`${r.url}/info`)).json()) as Record<string, unknown>
      expect(info.auth).toBe('open')
    } finally {
      await r.close()
      rmSync(dataDir, { recursive: true, force: true })
    }
  })
})
