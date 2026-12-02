import {
  createHash,
  randomBytes,
  randomInt,
  scrypt as scryptCb,
  timingSafeEqual,
} from 'node:crypto'
import { promisify } from 'node:util'
import type { Db } from './db'
import { tx } from './db'

const scrypt = promisify(scryptCb) as (
  password: string,
  salt: Buffer,
  keylen: number,
  opts: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>

export interface UserRow {
  id: number
  email: string
  email_key: string
  password_hash: string | null
  google_sub: string | null
  name: string
  status: 'active' | 'disabled'
  note: string
  created_at: number
  created_ip: string
  last_login_at: number | null
  last_seen_at: number | null
  failed_logins: number
  locked_until: number
  stripe_customer: string | null
  plan_id: string | null
  paid_until: number
  cycle_end: number
  cycle_quota: number
  cycle_used: number
  trial_tokens: number
  trial_expires_at: number
  bonus_tokens: number
  total_tokens: number
  total_requests: number
}

export type CodePurpose = 'register' | 'reset'

const N = 1 << 15
const SCRYPT = { N, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }
const CODE_TTL = 10 * 60_000
const CODE_ATTEMPTS = 5
/** Consecutive failures before an account locks; each further round doubles the lock. */
const LOCK_AFTER = 5
const LOCK_BASE = 15 * 60_000
const LOCK_MAX = 24 * 60 * 60_000
/** Sessions refresh their expiry at most this often. */
/** How long a desktop login lasts without use. */
export const DEVICE_DAYS = 365
const TOUCH_EVERY = 60 * 60_000

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

/** Common passwords refused outright (credential stuffing tries these first). */
const WEAK = new Set(
  `12345678 123456789 1234567890 11111111 00000000 88888888 66666666 password password1
  password123 qwertyui qwerty123 1qaz2wsx abc12345 abcd1234 a1234567 iloveyou 12341234
  aa123456 a12345678 woaini1314 asdfghjk zxcvbnm1 qwertyuiop 123123123 147258369 987654321
  admin123 anydot123 11223344 12344321 1q2w3e4r 5201314520 passw0rd`.split(/\s+/),
)

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const hash = await scrypt(password, salt, 32, SCRYPT)
  return `scrypt$${N}$8$1$${salt.toString('base64')}$${hash.toString('base64')}`
}

export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, salt, hash] = stored.split('$')
  if (alg !== 'scrypt' || !salt || !hash) return false
  const want = Buffer.from(hash, 'base64')
  const got = await scrypt(password, Buffer.from(salt, 'base64'), want.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: SCRYPT.maxmem,
  })
  return got.length === want.length && timingSafeEqual(got, want)
}

/** Burns the same time as a real check, so unknown emails can't be told apart by timing. */
let dummy: string | null = null
async function dummyCheck(password: string) {
  dummy ??= await hashPassword(randomBytes(12).toString('hex'))
  await checkPassword(password, dummy)
}

/** Why a password is too weak, or null. */
export function weakPassword(password: string, email = ''): string | null {
  if (password.length < 8) return '密码至少 8 位'
  if (password.length > 128) return '密码最多 128 位'
  if (WEAK.has(password.toLowerCase())) return '这个密码太常见了，请换一个'
  if (/^(.)\1+$/.test(password)) return '密码不能全是同一个字符'
  const local = email.split('@')[0] ?? ''
  if (local.length >= 4 && password.toLowerCase().includes(local)) return '密码不能包含邮箱名'
  return null
}

export type LoginResult =
  | { ok: true; user: UserRow }
  | {
      ok: false
      reason: 'bad' | 'locked' | 'disabled' | 'no-password'
      user?: UserRow
      until?: number
    }

export class Accounts {
  constructor(private readonly db: Db) {}

  // ── users ──────────────────────────────────────────────────

  byId(id: number): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined
  }

  byKey(key: string): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users WHERE email_key = ?').get(key) as
      UserRow | undefined
  }

  byGoogle(sub: string): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users WHERE google_sub = ?').get(sub) as
      UserRow | undefined
  }

  /** Creates an account with its trial; returns the new user. */
  create(input: {
    email: string
    key: string
    passwordHash?: string | null
    googleSub?: string | null
    name?: string
    ip: string
    trialTokens: number
    trialDays: number
  }): UserRow {
    const now = Date.now()
    return tx(this.db, () => {
      const r = this.db
        .prepare(
          `INSERT INTO users (email, email_key, password_hash, google_sub, name, created_at, created_ip,
             trial_tokens, trial_expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.email,
          input.key,
          input.passwordHash ?? null,
          input.googleSub ?? null,
          (input.name ?? '').slice(0, 80),
          now,
          input.ip,
          input.trialTokens,
          input.trialDays ? now + input.trialDays * 86_400_000 : 0,
        )
      const id = Number(r.lastInsertRowid)
      if (input.trialTokens)
        this.db
          .prepare(
            'INSERT INTO ledger (user_id, at, kind, tokens, days, note) VALUES (?, ?, ?, ?, ?, ?)',
          )
          .run(id, now, 'trial', input.trialTokens, input.trialDays, '注册试用')
      return this.byId(id)!
    })
  }

  setPassword(userId: number, hash: string) {
    this.db
      .prepare(
        'UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = 0 WHERE id = ?',
      )
      .run(hash, userId)
  }

  linkGoogle(userId: number, sub: string) {
    this.db.prepare('UPDATE users SET google_sub = ? WHERE id = ?').run(sub, userId)
  }

  /** Password login with per-account lockout. Unknown emails cost the same time. */
  async login(key: string, password: string): Promise<LoginResult> {
    const user = this.byKey(key)
    if (!user || !user.password_hash) {
      await dummyCheck(password)
      return user ? { ok: false, reason: 'no-password', user } : { ok: false, reason: 'bad' }
    }
    const now = Date.now()
    if (user.locked_until > now) {
      // Still burn the time, and don't reveal whether the password was right.
      await dummyCheck(password)
      return { ok: false, reason: 'locked', user, until: user.locked_until }
    }
    if (!(await checkPassword(password, user.password_hash))) {
      const fails = user.failed_logins + 1
      let until = 0
      if (fails % LOCK_AFTER === 0) {
        const round = fails / LOCK_AFTER - 1
        until = now + Math.min(LOCK_BASE * 2 ** round, LOCK_MAX)
      }
      this.db
        .prepare(
          'UPDATE users SET failed_logins = ?, locked_until = MAX(locked_until, ?) WHERE id = ?',
        )
        .run(fails, until, user.id)
      return until
        ? { ok: false, reason: 'locked', user, until }
        : { ok: false, reason: 'bad', user }
    }
    if (user.status !== 'active') return { ok: false, reason: 'disabled', user }
    this.loggedIn(user.id)
    return { ok: true, user: this.byId(user.id)! }
  }

  loggedIn(userId: number) {
    this.db
      .prepare(
        'UPDATE users SET failed_logins = 0, locked_until = 0, last_login_at = ? WHERE id = ?',
      )
      .run(Date.now(), userId)
  }

  // ── sessions ───────────────────────────────────────────────

  /** Starts a session; returns the token for the cookie (only its hash is stored). */
  startSession(
    userId: number,
    days: number,
    meta: { ip: string; ua: string; method: string },
  ): string {
    const token = randomBytes(32).toString('base64url')
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO sessions (id_hash, user_id, created_at, expires_at, last_seen_at, ip, user_agent, method)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        sha256(token),
        userId,
        now,
        now + days * 86_400_000,
        now,
        meta.ip,
        meta.ua.slice(0, 200),
        meta.method,
      )
    return token
  }

  /** The active user behind a session token, extending the session as it's used. */
  session(token: string | null, days: number): UserRow | null {
    if (!token || token.length > 100) return null
    const id = sha256(token)
    const s = this.db
      .prepare('SELECT user_id, expires_at, last_seen_at FROM sessions WHERE id_hash = ?')
      .get(id) as { user_id: number; expires_at: number; last_seen_at: number } | undefined
    const now = Date.now()
    if (!s) return null
    if (s.expires_at < now) {
      this.db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(id)
      return null
    }
    const user = this.byId(s.user_id)
    if (!user || user.status !== 'active') return null
    if (now - s.last_seen_at > TOUCH_EVERY) {
      this.db
        .prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id_hash = ?')
        .run(now, now + days * 86_400_000, id)
      this.db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').run(now, user.id)
    }
    return user
  }

  /** Desktop logins: a long-lived session, kept apart by its method; at most `max` per user. */
  startDevice(userId: number, meta: { ip: string; ua: string; name: string }, max = 10): string {
    const token = this.startSession(userId, DEVICE_DAYS, {
      ip: meta.ip,
      ua: meta.ua,
      method: `desktop:${meta.name.slice(0, 40)}`,
    })
    this.db
      .prepare(
        `DELETE FROM sessions WHERE user_id = ? AND method LIKE 'desktop:%' AND id_hash NOT IN (
           SELECT id_hash FROM sessions WHERE user_id = ? AND method LIKE 'desktop:%' ORDER BY created_at DESC LIMIT ?)`,
      )
      .run(userId, userId, max)
    return token
  }

  endSession(token: string) {
    this.db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha256(token))
  }

  /** Logs the user out everywhere, except the session `keep` (a token) if given. */
  endAllSessions(userId: number, keep?: string) {
    this.db
      .prepare('DELETE FROM sessions WHERE user_id = ? AND id_hash != ?')
      .run(userId, keep ? sha256(keep) : '')
  }

  sessions(userId: number) {
    return this.db
      .prepare(
        `SELECT substr(id_hash, 1, 12) AS id, created_at, expires_at, last_seen_at, ip, user_agent, method
         FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC`,
      )
      .all(userId, Date.now())
  }

  pruneSessions() {
    this.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now())
    this.db.prepare('DELETE FROM email_codes WHERE expires_at < ?').run(Date.now())
  }

  // ── email codes ────────────────────────────────────────────

  /** A fresh 6-digit code for this address and purpose, replacing any earlier one. */
  issueCode(key: string, purpose: CodePurpose): string {
    const code = String(randomInt(1_000_000)).padStart(6, '0')
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO email_codes (email_key, purpose, code_hash, created_at, expires_at, attempts)
         VALUES (?, ?, ?, ?, ?, 0)
         ON CONFLICT (email_key, purpose) DO UPDATE SET
           code_hash = excluded.code_hash, created_at = excluded.created_at,
           expires_at = excluded.expires_at, attempts = 0`,
      )
      .run(key, purpose, sha256(`${key}|${purpose}|${code}`), now, now + CODE_TTL)
    return code
  }

  /** Checks (and on success consumes) a code. Five wrong tries burn it. */
  useCode(key: string, purpose: CodePurpose, code: string): boolean {
    const row = this.db
      .prepare(
        'SELECT code_hash, expires_at, attempts FROM email_codes WHERE email_key = ? AND purpose = ?',
      )
      .get(key, purpose) as { code_hash: string; expires_at: number; attempts: number } | undefined
    if (!row || row.expires_at < Date.now() || row.attempts >= CODE_ATTEMPTS) return false
    const want = Buffer.from(row.code_hash, 'hex')
    const got = Buffer.from(sha256(`${key}|${purpose}|${code.trim()}`), 'hex')
    if (!timingSafeEqual(want, got)) {
      this.db
        .prepare(
          'UPDATE email_codes SET attempts = attempts + 1 WHERE email_key = ? AND purpose = ?',
        )
        .run(key, purpose)
      return false
    }
    this.db.prepare('DELETE FROM email_codes WHERE email_key = ? AND purpose = ?').run(key, purpose)
    return true
  }

  // ── security log and IP bans ───────────────────────────────

  event(
    type: string,
    ok: boolean,
    e: { userId?: number | null; email?: string; ip?: string; detail?: string } = {},
  ) {
    this.db
      .prepare(
        'INSERT INTO auth_events (at, type, ok, user_id, email, ip, detail) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        Date.now(),
        type,
        ok ? 1 : 0,
        e.userId ?? null,
        e.email ?? '',
        e.ip ?? '',
        (e.detail ?? '').slice(0, 300),
      )
  }

  /** When the IP's ban ends, or 0. */
  bannedUntil(ip: string): number {
    const row = this.db.prepare('SELECT until FROM ip_bans WHERE ip = ?').get(ip) as
      { until: number } | undefined
    return row && row.until > Date.now() ? row.until : 0
  }

  ban(ip: string, ms: number, reason: string) {
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO ip_bans (ip, until, reason, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (ip) DO UPDATE SET until = MAX(until, excluded.until), reason = excluded.reason`,
      )
      .run(ip, now + ms, reason, now)
  }

  unban(ip: string): boolean {
    return Number(this.db.prepare('DELETE FROM ip_bans WHERE ip = ?').run(ip).changes) > 0
  }

  bans() {
    return this.db
      .prepare(
        'SELECT ip, until, reason, created_at FROM ip_bans WHERE until > ? ORDER BY created_at DESC',
      )
      .all(Date.now())
  }
}
