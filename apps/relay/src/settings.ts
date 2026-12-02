import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { trustedProxies } from './client-ip'

/** Cloudflare Access (Zero Trust) in front of /admin: a verified identity logs in without a password. */
export interface CfAccessSettings {
  /** Team host, e.g. myteam.cloudflareaccess.com; '' = off. */
  teamDomain: string
  /** Application Audience (AUD) tag of the Access application. */
  aud: string
  /** Lowercased emails that may log in this way. */
  emails: string[]
}

/** Sent to the web and desktop apps at startup (GET /client-config); public. */
export interface ClientSettings {
  /** Base URL suggested when a user adds their own provider. */
  recommendedBaseUrl: string
  /** Banner shown in the apps; '' = none. */
  announcement: string
  /** Show the in-app feedback button; the relay also refuses feedback when off. */
  feedbackEnabled: boolean
}

/**
 * Settings that used to be env vars and can change while running. Each one,
 * once saved from the admin page, wins over its env var; until then the env
 * value is used.
 */
export interface RelaySettings {
  /** Public URL of the relay (e.g. https://anydot.app/ctl); '' = unknown. */
  publicUrl: string
  /** Proxies besides loopback whose X-Forwarded-For is believed. */
  trustedProxies: string[]
  /** Contact for Web Push services (mailto: or https:). */
  vapidSubject: string
  cfAccess: CfAccessSettings
  client: ClientSettings
}

export type SettingsDefaults = Pick<RelaySettings, 'publicUrl' | 'trustedProxies' | 'vapidSubject'>

const CLIENT_DEFAULTS: ClientSettings = {
  recommendedBaseUrl: 'https://aitechflux.com/v1',
  announcement: '',
  feedbackEnabled: true,
}
const ACCESS_DEFAULTS: CfAccessSettings = { teamDomain: '', aud: '', emails: [] }

/** "myteam", "myteam.cloudflareaccess.com" or a URL → "myteam.cloudflareaccess.com". */
export function normalizeTeamDomain(input: string): string {
  let s = input.trim().toLowerCase()
  if (!s) return ''
  s = s.replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  if (!s.includes('.')) s = `${s}.cloudflareaccess.com`
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s)) throw new Error('团队域名格式不对')
  return s
}

function httpUrl(input: string, what: string): string {
  const s = input.trim()
  if (!s) return ''
  let u: URL
  try {
    u = new URL(s)
  } catch {
    throw new Error(`${what}不是有效地址`)
  }
  if (!/^https?:$/.test(u.protocol)) throw new Error(`${what}必须是 http(s) 地址`)
  return s.replace(/\/+$/, '')
}

const list = (v: unknown): string[] =>
  (Array.isArray(v) ? v.map(String) : String(v ?? '').split(/[\s,]+/))
    .map((s) => s.trim())
    .filter(Boolean)

export class SettingsStore {
  private saved: Partial<Omit<RelaySettings, 'cfAccess' | 'client'>> & {
    cfAccess?: Partial<CfAccessSettings>
    client?: Partial<ClientSettings>
  }
  private readonly file: string
  private readonly listeners = new Set<() => void>()

  constructor(
    dataDir: string,
    private readonly defaults: SettingsDefaults,
  ) {
    mkdirSync(dataDir, { recursive: true })
    this.file = join(dataDir, 'settings.json')
    this.saved = existsSync(this.file)
      ? (JSON.parse(readFileSync(this.file, 'utf8')) as typeof this.saved)
      : {}
  }

  get(): RelaySettings {
    const s = this.saved
    return {
      publicUrl: s.publicUrl ?? this.defaults.publicUrl,
      trustedProxies: [...(s.trustedProxies ?? this.defaults.trustedProxies)],
      vapidSubject: s.vapidSubject ?? this.defaults.vapidSubject,
      cfAccess: { ...ACCESS_DEFAULTS, ...s.cfAccess, emails: [...(s.cfAccess?.emails ?? [])] },
      client: { ...CLIENT_DEFAULTS, ...s.client },
    }
  }

  onChange(fn: () => void) {
    this.listeners.add(fn)
  }

  /** Validates and saves the fields present; throws with a user-facing message. */
  update(patch: Record<string, unknown>) {
    const next = structuredClone(this.saved)
    if (patch.publicUrl !== undefined) next.publicUrl = httpUrl(String(patch.publicUrl), '公开地址')
    if (patch.trustedProxies !== undefined) {
      const proxies = list(patch.trustedProxies)
      try {
        trustedProxies(proxies)
      } catch (err) {
        throw new Error(
          (err as Error).message.replace('TRUSTED_PROXIES: invalid address', '代理地址无效：'),
          { cause: err },
        )
      }
      next.trustedProxies = proxies
    }
    if (patch.vapidSubject !== undefined) {
      const v = String(patch.vapidSubject).trim()
      if (!/^(mailto:\S+@\S+|https:\/\/\S+)$/.test(v))
        throw new Error('推送联系方式要以 mailto: 或 https:// 开头')
      next.vapidSubject = v
    }
    const access = patch.cfAccess as Record<string, unknown> | undefined
    if (access && typeof access === 'object') {
      const cur = { ...ACCESS_DEFAULTS, ...next.cfAccess }
      if (access.teamDomain !== undefined)
        cur.teamDomain = normalizeTeamDomain(String(access.teamDomain))
      if (access.aud !== undefined) {
        cur.aud = String(access.aud).trim()
        if (cur.aud && !/^[0-9a-f]{64}$/i.test(cur.aud))
          throw new Error('AUD 标签应该是 64 位十六进制字符')
      }
      if (access.emails !== undefined) {
        cur.emails = [...new Set(list(access.emails).map((e) => e.toLowerCase()))].slice(0, 50)
        for (const e of cur.emails)
          if (!/^[^@\s]+@[^@\s]+$/.test(e)) throw new Error(`邮箱格式不对：${e}`)
      }
      if (cur.teamDomain && (!cur.aud || !cur.emails.length))
        throw new Error('启用 Access 登录需要同时填写团队域名、AUD 标签和至少一个邮箱')
      next.cfAccess = cur
    }
    const client = patch.client as Record<string, unknown> | undefined
    if (client && typeof client === 'object') {
      const cur = { ...CLIENT_DEFAULTS, ...next.client }
      if (client.recommendedBaseUrl !== undefined)
        cur.recommendedBaseUrl = httpUrl(String(client.recommendedBaseUrl), '推荐服务商地址')
      if (client.announcement !== undefined) {
        cur.announcement = String(client.announcement).trim()
        if (cur.announcement.length > 500) throw new Error('公告最多 500 字')
      }
      if (client.feedbackEnabled !== undefined) cur.feedbackEnabled = !!client.feedbackEnabled
      next.client = cur
    }
    this.saved = next
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(this.saved, null, 2), { mode: 0o600 })
    renameSync(tmp, this.file)
    for (const fn of this.listeners) fn()
  }
}
