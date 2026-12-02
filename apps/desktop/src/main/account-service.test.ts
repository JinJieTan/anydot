import { describe, expect, it } from 'vitest'
import { openDatabase, Store } from '@aitech/db'
import { AccountService } from './account-service'
import { PLACEHOLDER_KEY } from '../shared/default-provider-constants'

const enc = (k: string) => `t:${k}`
const dec = (r: string | null) => (r?.startsWith('t:') ? r.slice(2) : null)

function setup(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const store = new Store(openDatabase(':memory:'), 'dev')
  const p = store.createProvider({
    name: 'AnyDot 默认',
    baseUrl: 'https://anydot.app/ctl/llm/v1',
    type: 'auto',
    keyRef: enc(PLACEHOLDER_KEY),
    builtin: true,
  })
  let opened = ''
  const svc = new AccountService({
    store,
    relayUrl: 'https://relay.test/ctl',
    webUrl: 'https://web.test',
    encryptKey: enc,
    decryptKey: dec,
    invalidate: () => undefined,
    openExternal: (url) => {
      opened = url
    },
    fetch: (async (input: string, init: RequestInit) =>
      handler(String(input), init)) as unknown as typeof fetch,
    loginTimeout: 300,
  })
  return { store, svc, id: p.id, opened: () => opened }
}

const account = {
  user: { email: 'a@qq.com' },
  entitlement: { available: 1234, active: true, paidUntil: 99, plan: { name: 'Pro' } },
}
const keyOf = (s: Store, id: string) => dec(s.getProvider(id)!.keyRef)
describe('AccountService', () => {
  it('is signed out while the default provider holds the placeholder key', async () => {
    const { svc } = setup(() => new Response('no', { status: 500 }))
    expect(await svc.status()).toEqual({ signedIn: false })
    await expect(svc.redeem('X')).rejects.toThrow('请先登录')
  })

  it('signs in through the browser callback and keeps the token as the provider key', async () => {
    const calls: { url: string; auth: string | null }[] = []
    const { svc, store, id, opened } = setup((url, init) => {
      calls.push({ url, auth: new Headers(init.headers).get('authorization') })
      return Response.json(account)
    })
    const login = svc.login()
    await new Promise((r) => setTimeout(r, 30))
    const u = new URL(opened().replace('/#/', '/'))
    expect(u.origin + u.pathname).toBe('https://web.test/desktop')
    const { searchParams } = new URL(opened().replace('#/desktop?', 'desktop?'))
    const port = searchParams.get('port')
    const state = searchParams.get('state')!
    // A wrong state is refused; the right one finishes the login.
    const bad = await fetch(
      `http://127.0.0.1:${port}/callback?token=adt_abcdefghijklmnopqrstuv&state=nope`,
    )
    expect(bad.status).toBe(400)
    const ok = await fetch(
      `http://127.0.0.1:${port}/callback?token=adt_abcdefghijklmnopqrstuv&state=${state}`,
    )
    expect(ok.status).toBe(200)
    expect(await login).toMatchObject({
      signedIn: true,
      email: 'a@qq.com',
      available: 1234,
      planName: 'Pro',
    })
    expect(keyOf(store, id)).toBe('adt_abcdefghijklmnopqrstuv')
    expect(calls.at(-1)).toEqual({
      url: 'https://relay.test/ctl/account',
      auth: 'Bearer adt_abcdefghijklmnopqrstuv',
    })
  })

  it('times out when the browser never answers', async () => {
    const { svc } = setup(() => Response.json(account))
    await expect(svc.login()).rejects.toThrow('登录超时')
  })

  it('forgets a token the server no longer knows, and keeps it while offline', async () => {
    let mode: 'gone' | 'down' = 'down'
    const { svc, store, id } = setup(() => {
      if (mode === 'down') throw new Error('offline')
      return new Response('{}', { status: 401 })
    })
    store.updateProvider(id, { keyRef: enc('adt_abcdefghijklmnopqrstuv') })
    expect(await svc.status()).toEqual({ signedIn: true, offline: true })
    mode = 'gone'
    expect(await svc.status()).toEqual({ signedIn: false })
    expect(keyOf(store, id)).toBe(PLACEHOLDER_KEY)
  })

  it('logs out by revoking the token and restoring the placeholder', async () => {
    const seen: string[] = []
    const { svc, store, id } = setup((url, init) => {
      seen.push(`${init.method} ${url}`)
      return Response.json({})
    })
    store.updateProvider(id, { keyRef: enc('adt_abcdefghijklmnopqrstuv') })
    expect(await svc.logout()).toEqual({ signedIn: false })
    expect(seen).toEqual(['DELETE https://relay.test/ctl/account/device-token'])
    expect(keyOf(store, id)).toBe(PLACEHOLDER_KEY)
  })

  it('redeems a code as the signed-in account', async () => {
    const { svc, store, id } = setup((url, init) =>
      url.endsWith('/account/redeem')
        ? Response.json({ message: '已兑换 5000 点' })
        : init.method === 'GET'
          ? Response.json(account)
          : new Response('x', { status: 500 }),
    )
    store.updateProvider(id, { keyRef: enc('adt_abcdefghijklmnopqrstuv') })
    expect(await svc.redeem(' CODE ')).toMatchObject({ signedIn: true, message: '已兑换 5000 点' })
  })
})
