import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseDomains } from './email-rules'

/**
 * Settings for user accounts and payments, changed from the admin page and
 * kept in DATA_DIR/accounts.json. Secrets are write-only: the admin page only
 * ever sees whether one is set and its last characters.
 */
export interface AccountSettings {
  auth: {
    /** New accounts may be created (email and Google). */
    registration: boolean
    /** The default provider only serves logged-in users. */
    requireLogin: boolean
    /** Lowercased domains allowed to sign up or log in; empty = any. */
    allowedDomains: string[]
    /** Refuse +tag and Gmail-dot aliases. */
    blockAliases: boolean
    /** Tokens every new account gets. */
    trialTokens: number
    /** Days the trial tokens last; 0 = forever. */
    trialDays: number
    /** How long a login lasts without use. */
    sessionDays: number
  }
  turnstile: { siteKey: string; secretKey: string }
  google: { clientId: string; clientSecret: string }
  smtp: { host: string; port: number; secure: boolean; user: string; pass: string; from: string }
  stripe: {
    secretKey: string
    webhookSecret: string
    /** Payment methods offered at checkout. Cards subscribe; Alipay/WeChat buy one month. */
    card: boolean
    alipay: boolean
    wechat: boolean
  }
  /** The online web app (conversations, images). */
  web: {
    /** Conversations a user may keep. */
    maxConversations: number
    /** Characters in one message. */
    maxMessageChars: number
    /** Images in one generation request. */
    maxImagesPerRequest: number
    /** Generation jobs a user may run at once. */
    maxRunningJobs: number
  }
  /** Where uploads and generated files are stored. */
  media: {
    driver: 'local' | 'r2'
    /** S3-compatible endpoint, e.g. https://<account>.r2.cloudflarestorage.com */
    endpoint: string
    bucket: string
    accessKeyId: string
    secretAccessKey: string
    /** Days files are kept; 0 = forever. */
    retentionDays: number
    /** Same, for accounts with an active plan. */
    memberRetentionDays: number
    /** Megabytes per upload. */
    maxUploadMB: number
    /** Megabytes of files per user. */
    userQuotaMB: number
  }
  /** The web app's address, for payment and Google login redirects; '' = the relay's origin + '/'. */
  appUrl: string
  /** Days request records are kept. */
  usageRetentionDays: number
}

const SECRETS = {
  turnstile: ['secretKey'],
  google: ['clientSecret'],
  smtp: ['pass'],
  stripe: ['secretKey', 'webhookSecret'],
  media: ['secretAccessKey'],
} as const

export const ACCOUNT_DEFAULTS: AccountSettings = {
  auth: {
    registration: true,
    requireLogin: true,
    allowedDomains: [],
    blockAliases: true,
    trialTokens: 200_000,
    trialDays: 7,
    sessionDays: 30,
  },
  turnstile: { siteKey: '', secretKey: '' },
  google: { clientId: '', clientSecret: '' },
  smtp: { host: '', port: 465, secure: true, user: '', pass: '', from: '' },
  stripe: { secretKey: '', webhookSecret: '', card: true, alipay: true, wechat: true },
  web: {
    maxConversations: 500,
    maxMessageChars: 20_000,
    maxImagesPerRequest: 4,
    maxRunningJobs: 3,
  },
  media: {
    driver: 'local',
    endpoint: '',
    bucket: '',
    accessKeyId: '',
    secretAccessKey: '',
    retentionDays: 30,
    memberRetentionDays: 90,
    maxUploadMB: 8,
    userQuotaMB: 500,
  },
  appUrl: '',
  usageRetentionDays: 90,
}

const hint = (k: string) =>
  !k ? null : k.length <= 10 ? '••••' : `${k.slice(0, 7)}…${k.slice(-4)}`

/** What the admin page sees: secrets replaced by hints. */
export type AccountSettingsView = {
  [S in keyof AccountSettings]: AccountSettings[S] extends object
    ? Record<string, unknown>
    : AccountSettings[S]
}

function int(v: unknown, min: number, max: number, what: string): number {
  const n = Number(v)
  if (!Number.isInteger(n) || n < min || n > max)
    throw new Error(`${what}必须是 ${min} 到 ${max} 之间的整数`)
  return n
}

export class AccountSettingsStore {
  private saved: AccountSettings
  private readonly file: string

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true })
    this.file = join(dataDir, 'accounts.json')
    const s = existsSync(this.file)
      ? (JSON.parse(readFileSync(this.file, 'utf8')) as Partial<AccountSettings>)
      : {}
    const d = ACCOUNT_DEFAULTS
    this.saved = {
      auth: { ...d.auth, ...s.auth },
      turnstile: { ...d.turnstile, ...s.turnstile },
      google: { ...d.google, ...s.google },
      smtp: { ...d.smtp, ...s.smtp },
      stripe: { ...d.stripe, ...s.stripe },
      web: { ...d.web, ...s.web },
      media: { ...d.media, ...s.media },
      appUrl: s.appUrl ?? d.appUrl,
      usageRetentionDays: s.usageRetentionDays ?? d.usageRetentionDays,
    }
  }

  get(): AccountSettings {
    return structuredClone(this.saved)
  }

  view(): AccountSettingsView {
    const s = this.get() as unknown as Record<string, Record<string, unknown>>
    for (const [section, keys] of Object.entries(SECRETS))
      for (const k of keys) {
        const v = String(s[section]![k] ?? '')
        s[section]![k] = ''
        s[section]![`${k}Hint`] = hint(v)
      }
    return s as unknown as AccountSettingsView
  }

  /** Validates and saves the sections present; throws with a user-facing message. */
  update(patch: Record<string, unknown>) {
    const next = this.get()
    const sec = (k: string) => {
      const v = patch[k]
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
    }
    /** Secrets: '' or absent keeps the current value, null clears it. */
    const secret = (p: Record<string, unknown>, k: string, cur: string) =>
      p[k] === null ? '' : typeof p[k] === 'string' && p[k].trim() ? (p[k] as string).trim() : cur
    const str = (p: Record<string, unknown>, k: string, cur: string, max = 500) =>
      p[k] === undefined ? cur : String(p[k]).trim().slice(0, max)
    const bool = (p: Record<string, unknown>, k: string, cur: boolean) =>
      p[k] === undefined ? cur : !!p[k]

    const a = sec('auth')
    if (a) {
      const c = next.auth
      c.registration = bool(a, 'registration', c.registration)
      c.requireLogin = bool(a, 'requireLogin', c.requireLogin)
      c.blockAliases = bool(a, 'blockAliases', c.blockAliases)
      if (a.allowedDomains !== undefined) c.allowedDomains = parseDomains(a.allowedDomains)
      if (a.trialTokens !== undefined) c.trialTokens = int(a.trialTokens, 0, 1e12, '试用额度')
      if (a.trialDays !== undefined) c.trialDays = int(a.trialDays, 0, 3650, '试用天数')
      if (a.sessionDays !== undefined) c.sessionDays = int(a.sessionDays, 1, 365, '登录有效天数')
    }
    const t = sec('turnstile')
    if (t) {
      next.turnstile.siteKey = str(t, 'siteKey', next.turnstile.siteKey, 200)
      next.turnstile.secretKey = secret(t, 'secretKey', next.turnstile.secretKey)
      if (!!next.turnstile.siteKey !== !!next.turnstile.secretKey)
        throw new Error('Turnstile 的 Site Key 和 Secret Key 要同时填写（或同时清空）')
    }
    const g = sec('google')
    if (g) {
      next.google.clientId = str(g, 'clientId', next.google.clientId, 300)
      next.google.clientSecret = secret(g, 'clientSecret', next.google.clientSecret)
      if (next.google.clientId && !next.google.clientId.endsWith('.apps.googleusercontent.com'))
        throw new Error('Google Client ID 应该以 .apps.googleusercontent.com 结尾')
      if (!!next.google.clientId !== !!next.google.clientSecret)
        throw new Error('Google 的 Client ID 和 Client Secret 要同时填写（或同时清空）')
    }
    const m = sec('smtp')
    if (m) {
      const c = next.smtp
      c.host = str(m, 'host', c.host, 200)
      if (m.port !== undefined) c.port = int(m.port, 1, 65535, 'SMTP 端口')
      c.secure = bool(m, 'secure', c.secure)
      c.user = str(m, 'user', c.user, 200)
      c.pass = secret(m, 'pass', c.pass)
      c.from = str(m, 'from', c.from, 200)
      if (c.host && !c.from) throw new Error('请填写发件人地址')
    }
    const p = sec('stripe')
    if (p) {
      const c = next.stripe
      c.secretKey = secret(p, 'secretKey', c.secretKey)
      c.webhookSecret = secret(p, 'webhookSecret', c.webhookSecret)
      if (c.secretKey && !/^(sk|rk)_(test|live)_/.test(c.secretKey))
        throw new Error('Stripe 密钥应该以 sk_live_ / sk_test_（或受限密钥 rk_）开头')
      if (c.webhookSecret && !c.webhookSecret.startsWith('whsec_'))
        throw new Error('Webhook 签名密钥应该以 whsec_ 开头')
      c.card = bool(p, 'card', c.card)
      c.alipay = bool(p, 'alipay', c.alipay)
      c.wechat = bool(p, 'wechat', c.wechat)
    }
    const w = sec('web')
    if (w) {
      const c = next.web
      if (w.maxConversations !== undefined)
        c.maxConversations = int(w.maxConversations, 1, 100_000, '对话数量上限')
      if (w.maxMessageChars !== undefined)
        c.maxMessageChars = int(w.maxMessageChars, 100, 1_000_000, '单条消息字数上限')
      if (w.maxImagesPerRequest !== undefined)
        c.maxImagesPerRequest = int(w.maxImagesPerRequest, 1, 10, '单次生成图片数')
      if (w.maxRunningJobs !== undefined)
        c.maxRunningJobs = int(w.maxRunningJobs, 1, 20, '同时进行的生成任务数')
    }
    const me = sec('media')
    if (me) {
      const c = next.media
      if (me.driver !== undefined) {
        if (me.driver !== 'local' && me.driver !== 'r2') throw new Error('存储方式无效')
        c.driver = me.driver
      }
      c.endpoint = str(me, 'endpoint', c.endpoint, 300).replace(/\/+$/, '')
      c.bucket = str(me, 'bucket', c.bucket, 100)
      c.accessKeyId = str(me, 'accessKeyId', c.accessKeyId, 200)
      c.secretAccessKey = secret(me, 'secretAccessKey', c.secretAccessKey)
      if (me.retentionDays !== undefined)
        c.retentionDays = int(me.retentionDays, 0, 3650, '文件保留天数')
      if (me.memberRetentionDays !== undefined)
        c.memberRetentionDays = int(me.memberRetentionDays, 0, 3650, '会员文件保留天数')
      if (me.maxUploadMB !== undefined) c.maxUploadMB = int(me.maxUploadMB, 1, 100, '单个上传大小')
      if (me.userQuotaMB !== undefined)
        c.userQuotaMB = int(me.userQuotaMB, 1, 1_000_000, '每人存储容量')
      if (c.driver === 'r2') {
        if (!/^https:\/\//.test(c.endpoint)) throw new Error('R2 的 Endpoint 必须是 https 地址')
        if (!c.bucket || !c.accessKeyId || !c.secretAccessKey)
          throw new Error('使用 R2 需要填写 Bucket、Access Key ID 和 Secret Access Key')
      }
    }
    if (patch.appUrl !== undefined) {
      const s = String(patch.appUrl).trim()
      if (s) {
        let u: URL
        try {
          u = new URL(s)
        } catch {
          throw new Error('网页版地址无效')
        }
        if (!/^https?:$/.test(u.protocol)) throw new Error('网页版地址必须是 http(s)')
      }
      next.appUrl = s
    }
    if (patch.usageRetentionDays !== undefined)
      next.usageRetentionDays = int(patch.usageRetentionDays, 1, 3650, '请求记录保留天数')

    this.saved = next
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(this.saved, null, 2), { mode: 0o600 })
    renameSync(tmp, this.file)
  }
}
