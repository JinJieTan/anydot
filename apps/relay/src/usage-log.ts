import type { Db } from './db'

/** One request to the default provider. Only metadata: prompts and replies are never stored. */
export interface UsageEntry {
  userId: number | null
  /** chat | image | video | models */
  kind: string
  path: string
  model: string
  status: number
  inputTokens: number
  outputTokens: number
  /** Points charged (0 on the old token-billed upstream's free paths). */
  points?: number
  durationMs: number
  stream: boolean
  ip: string
  error?: string
}

export const usageKind = (path: string) =>
  path.startsWith('/images')
    ? 'image'
    : path.startsWith('/videos')
      ? 'video'
      : path === '/models'
        ? 'models'
        : 'chat'

export interface UsageFilter {
  userId?: number
  model?: string
  kind?: string
  /** 'ok' (2xx) or 'error'. */
  status?: string
  from?: number
  to?: number
  page?: number
  pageSize?: number
}

export class UsageLog {
  constructor(private readonly db: Db) {}

  add(e: UsageEntry) {
    this.db
      .prepare(
        `INSERT INTO usage_log (user_id, at, kind, path, model, status, input_tokens, output_tokens, duration_ms, stream, ip, error, points)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        e.userId,
        Date.now(),
        e.kind,
        e.path.slice(0, 100),
        e.model.slice(0, 100),
        e.status,
        Math.round(e.inputTokens),
        Math.round(e.outputTokens),
        Math.round(e.durationMs),
        e.stream ? 1 : 0,
        e.ip,
        (e.error ?? '').slice(0, 300),
        Math.round(e.points ?? 0),
      )
  }

  prune(days: number) {
    this.db.prepare('DELETE FROM usage_log WHERE at < ?').run(Date.now() - days * 86_400_000)
  }

  private where(f: UsageFilter): [string, (string | number)[]] {
    const w: string[] = []
    const args: (string | number)[] = []
    if (f.userId) {
      w.push('l.user_id = ?')
      args.push(f.userId)
    }
    if (f.model) {
      w.push('l.model = ?')
      args.push(f.model)
    }
    if (f.kind) {
      w.push('l.kind = ?')
      args.push(f.kind)
    }
    if (f.status === 'ok') w.push('l.status BETWEEN 200 AND 299')
    if (f.status === 'error') w.push('(l.status < 200 OR l.status > 299)')
    if (f.from) {
      w.push('l.at >= ?')
      args.push(f.from)
    }
    if (f.to) {
      w.push('l.at < ?')
      args.push(f.to)
    }
    return [w.length ? `WHERE ${w.join(' AND ')}` : '', args]
  }

  list(f: UsageFilter) {
    const [where, args] = this.where(f)
    const size = Math.min(Math.max(f.pageSize ?? 50, 1), 200)
    const page = Math.max(f.page ?? 1, 1)
    const items = this.db
      .prepare(
        `SELECT l.id, l.at, l.user_id AS userId, u.email, l.kind, l.path, l.model, l.status,
           l.input_tokens AS inputTokens, l.output_tokens AS outputTokens, l.duration_ms AS durationMs,
           l.stream, l.ip, l.error
         FROM usage_log l LEFT JOIN users u ON u.id = l.user_id ${where}
         ORDER BY l.at DESC LIMIT ? OFFSET ?`,
      )
      .all(...args, size, (page - 1) * size)
    const summary = this.db
      .prepare(
        `SELECT COUNT(*) AS requests, COALESCE(SUM(input_tokens), 0) AS inputTokens,
           COALESCE(SUM(output_tokens), 0) AS outputTokens, COUNT(DISTINCT user_id) AS users,
           COALESCE(SUM(CASE WHEN status BETWEEN 200 AND 299 THEN 0 ELSE 1 END), 0) AS errors
         FROM usage_log l ${where}`,
      )
      .get(...args)
    const models = this.db
      .prepare(`SELECT DISTINCT model FROM usage_log WHERE model != '' ORDER BY model LIMIT 200`)
      .all()
      .map((r) => (r as { model: string }).model)
    return { items, summary, models, page, pageSize: size }
  }
}
