import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AccountSettingsStore } from './account-settings'
import type { UserRow } from './accounts'
import type { Billing } from './billing'
import { cost, type Catalog } from './catalog'
import type { Db } from './db'
import { Limiter } from './rate-limit'
import type { MediaFiles } from './storage'
import { estimateInputTokens } from './token-limits'
import type { UsageLog } from './usage-log'

export interface WebApiDeps {
  db: Db
  billing: Billing
  catalog: Catalog
  usage: UsageLog
  settings: AccountSettingsStore
  files: MediaFiles
  currentUser: (req: IncomingMessage) => UserRow | null
  sameOrigin: (req: IncomingMessage) => boolean
  /** Whether the default service is on, and its per-request token limits. */
  limits: () => { enabled: boolean; maxInputTokens: number; maxOutputTokens: number }
  fetch?: typeof fetch
  log?: (...a: unknown[]) => void
}

type Row = Record<string, unknown>

const MB = 1024 * 1024
const IMAGE_MIMES: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}
const MAX_JSON = 256 * 1024

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

const parse = <T>(s: unknown, fallback: T): T => {
  try {
    return JSON.parse(String(s)) as T
  } catch {
    return fallback
  }
}

/** The image type of some bytes, by magic number; null when it isn't one we serve. */
export function sniffImage(b: Uint8Array): string | null {
  const is = (...bytes: number[]) => bytes.every((v, i) => b[i] === v)
  if (is(0x89, 0x50, 0x4e, 0x47)) return 'image/png'
  if (is(0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (is(0x47, 0x49, 0x46, 0x38)) return 'image/gif'
  if (
    is(0x52, 0x49, 0x46, 0x46) &&
    b[8] === 0x57 &&
    b[9] === 0x45 &&
    b[10] === 0x42 &&
    b[11] === 0x50
  )
    return 'image/webp'
  return null
}

/**
 * The web app's API: conversations, chat, images and files, all kept per
 * account in the relay's database (and R2 for files). Requires login.
 */
export function createWebApi(d: WebApiDeps) {
  const { db, billing, catalog } = d
  const fetchImpl = d.fetch ?? fetch
  const chatLimit = new Limiter(30, 60_000)
  const uploadLimit = new Limiter(60, 60_000)

  const all = (sql: string, ...args: (string | number | null)[]) =>
    db.prepare(sql).all(...args) as Row[]
  const one = (sql: string, ...args: (string | number | null)[]) =>
    db.prepare(sql).get(...args) as Row | undefined
  const run = (sql: string, ...args: (string | number | null)[]) => db.prepare(sql).run(...args)

  // Jobs cannot outlive the process: whatever was running when it stopped is lost.
  run(
    "UPDATE generations SET status = 'error', error = '服务重启，任务中断', finished_at = ? WHERE status = 'running'",
    Date.now(),
  )
  run(
    "UPDATE messages SET status = 'error', error = '服务重启，回复中断' WHERE status = 'streaming'",
  )

  const cfg = () => d.settings.get()
  const usedBytes = (userId: number) =>
    Number(
      (one('SELECT COALESCE(SUM(size), 0) AS n FROM media WHERE user_id = ?', userId) as Row).n,
    )

  function expiry(user: UserRow): number {
    const m = cfg().media
    const days = user.paid_until > Date.now() ? m.memberRetentionDays : m.retentionDays
    return days > 0 ? Date.now() + days * 86_400_000 : 0
  }

  /** Planned models for this user: the plan's list, or everything the catalog offers. */
  const planModels = (user: UserRow) => billing.models(user)

  const mediaView = (r: Row) => ({
    id: r.id as string,
    kind: r.kind as string,
    mime: r.mime as string,
    size: r.size as number,
    createdAt: r.created_at as number,
    expiresAt: r.expires_at as number,
  })

  const messageView = (r: Row) => ({
    id: r.id as string,
    role: r.role as string,
    text: r.text as string,
    thinking: r.thinking as string,
    media: parse<string[]>(r.media, []),
    modelId: r.model_id as string,
    points: r.points as number,
    status: r.status as string,
    error: r.error as string,
    createdAt: r.created_at as number,
  })

  const conversationView = (r: Row) => ({
    id: r.id as string,
    title: r.title as string,
    modelId: r.model_id as string,
    pinned: r.pinned === 1,
    createdAt: r.created_at as number,
    updatedAt: r.updated_at as number,
  })

  const generationView = (r: Row) => ({
    id: r.id as string,
    kind: r.kind as string,
    modelId: r.model_id as string,
    prompt: r.prompt as string,
    params: parse<Record<string, unknown>>(r.params, {}),
    status: r.status as string,
    media: parse<string[]>(r.media, []),
    points: r.points as number,
    error: r.error as string,
    createdAt: r.created_at as number,
    finishedAt: r.finished_at as number | null,
  })

  function ownConversation(user: UserRow, id: string): Row {
    const c = one('SELECT * FROM conversations WHERE id = ? AND user_id = ?', id, user.id)
    if (!c) throw new HttpError(404, '对话不存在')
    return c
  }

  async function readBody(req: IncomingMessage, max: number): Promise<Buffer> {
    const chunks: Buffer[] = []
    let size = 0
    for await (const c of req) {
      size += (c as Buffer).length
      if (size > max) throw new HttpError(413, '内容过大')
      chunks.push(c as Buffer)
    }
    return Buffer.concat(chunks)
  }

  async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
    const text = (await readBody(req, MAX_JSON)).toString('utf8')
    try {
      const v = text ? (JSON.parse(text) as unknown) : {}
      if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>
    } catch {
      // fall through
    }
    throw new HttpError(400, '请求格式错误')
  }

  /** Throws unless `user` could pay for `points` now. */
  function afford(user: UserRow, points: number) {
    const ent = billing.entitlement(user)
    if (ent.available <= 0 || ent.available < points)
      throw new HttpError(
        402,
        points > 0 && ent.available > 0
          ? `点数不足：这次大约需要 ${points} 点，请先充值或升级套餐`
          : ent.active
            ? '本月点数已用完，下个周期自动恢复；也可以在账号里兑换加油包'
            : '点数已用完：请在账号里订阅套餐或兑换后继续使用',
      )
  }

  function pickModel(user: UserRow, id: unknown, kind: 'chat' | 'image') {
    if (catalog.empty || !d.limits().enabled) throw new HttpError(503, '服务暂未开放')
    const routed = typeof id === 'string' ? catalog.resolve(id) : undefined
    const allowed = planModels(user)
    if (
      !routed ||
      routed.model.kind !== kind ||
      (allowed.length && !allowed.includes(routed.model.id))
    )
      throw new HttpError(403, `不能使用模型 ${String(id ?? '') || '(未指定)'}`)
    return routed
  }

  // ── chat ──

  async function chat(
    req: IncomingMessage,
    res: ServerResponse,
    user: UserRow,
    ip: string,
    convId: string,
  ) {
    const body = await readJson(req)
    const conv = ownConversation(user, convId)
    if (!chatLimit.hit(String(user.id))) throw new HttpError(429, '发送太频繁，请稍后再试')
    const limits = d.limits()
    const modelId = String(body.modelId ?? conv.model_id ?? '')
    const routed = pickModel(user, modelId, 'chat')
    const regenerate = body.regenerate === true

    // The user's turn: new, or the last one again.
    let text: string
    let mediaIds: string[]
    if (regenerate) {
      const last = one(
        "SELECT * FROM messages WHERE conversation_id = ? AND role = 'user' ORDER BY rowid DESC LIMIT 1",
        convId,
      )
      if (!last) throw new HttpError(400, '没有可以重新生成的消息')
      // An edit: the last user turn again, with new words.
      const edited = typeof body.text === 'string' ? body.text.trim() : ''
      if (edited.length > cfg().web.maxMessageChars)
        throw new HttpError(400, `消息太长（上限 ${cfg().web.maxMessageChars} 字）`)
      text = edited || (last.text as string)
      mediaIds = parse<string[]>(last.media, [])
    } else {
      text = typeof body.text === 'string' ? body.text.trim() : ''
      mediaIds = Array.isArray(body.mediaIds) ? body.mediaIds.map(String).slice(0, 8) : []
      if (!text && !mediaIds.length) throw new HttpError(400, '请输入内容')
      if (text.length > cfg().web.maxMessageChars)
        throw new HttpError(400, `消息太长（上限 ${cfg().web.maxMessageChars} 字）`)
    }
    const attach = mediaIds.map((id) => {
      const m = one('SELECT * FROM media WHERE id = ? AND user_id = ?', id, user.id)
      if (!m) throw new HttpError(400, '附件不存在或已过期')
      return m
    })
    if (attach.length && !routed.model.vision)
      throw new HttpError(400, `${routed.model.name} 不支持图片，请换一个模型`)

    // History as the upstream wants it, oldest dropped first when it would not fit.
    const history = all(
      `SELECT * FROM messages WHERE conversation_id = ? AND (text != '' OR media != '[]')
         AND role IN ('user', 'assistant') ORDER BY rowid`,
      convId,
    )
    // On regenerate the trailing assistant reply (and the user turn, re-added below) go away.
    let prior = history
    if (regenerate) {
      let end = prior.length
      while (end > 0 && prior[end - 1]!.role === 'assistant') end--
      prior = prior.slice(0, Math.max(0, end - 1))
    }
    const toUpstream = async (m: { role: string; text: string; media: Row[] }) => {
      if (!m.media.length) return { role: m.role, content: m.text }
      const parts: unknown[] = []
      if (m.text) parts.push({ type: 'text', text: m.text })
      for (const f of m.media) {
        const bytes = await d.files.get(f.storage_key as string)
        parts.push({
          type: 'image_url',
          image_url: { url: `data:${f.mime as string};base64,${bytes.toString('base64')}` },
        })
      }
      return { role: m.role, content: parts }
    }
    const messages: { role: string; content: unknown }[] = []
    for (const m of prior) {
      const ids = parse<string[]>(m.media, [])
      const files = ids
        .map((id) => one('SELECT * FROM media WHERE id = ? AND user_id = ?', id, user.id))
        .filter((f): f is Row => !!f)
      messages.push(
        await toUpstream({
          role: m.role as string,
          text: m.text as string,
          media: routed.model.vision ? files : [],
        }),
      )
    }
    messages.push(await toUpstream({ role: 'user', text, media: attach }))
    while (messages.length > 1 && estimateInputTokens(messages) > limits.maxInputTokens)
      messages.shift()
    const inputEstimate = estimateInputTokens(messages)
    if (inputEstimate > limits.maxInputTokens)
      throw new HttpError(
        400,
        `这条消息太长（约 ${inputEstimate} token，上限 ${limits.maxInputTokens}）`,
      )
    afford(user, cost(routed.model, { inputTokens: inputEstimate, calls: 1 }))

    const abort = new AbortController()
    res.on('close', () => {
      if (!res.writableFinished) abort.abort()
    })
    const started = Date.now()
    let upstream: Response
    try {
      upstream = await fetchImpl(`${routed.channel.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${routed.channel.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: routed.model.upstreamModel,
          messages,
          stream: true,
          stream_options: { include_usage: true },
          max_tokens: limits.maxOutputTokens,
        }),
        signal: abort.signal,
      })
    } catch (err) {
      if (abort.signal.aborted) return
      d.log?.('web chat upstream error:', (err as Error).message)
      throw new HttpError(502, '服务暂时连不上，请稍后再试')
    }
    if (!upstream.ok || !upstream.body) {
      d.log?.('web chat upstream status', upstream.status)
      throw new HttpError(502, `上游返回了错误（${upstream.status}），请稍后再试`)
    }

    // Past this point the reply streams; failures arrive as events, and the turn is saved.
    const now = Date.now()
    if (regenerate) {
      const tail = one(
        "SELECT rowid AS r FROM messages WHERE conversation_id = ? AND role = 'user' ORDER BY rowid DESC LIMIT 1",
        convId,
      )
      if (tail)
        run(
          'DELETE FROM messages WHERE conversation_id = ? AND rowid >= ?',
          convId,
          tail.r as number,
        )
    }
    const userMsg = randomUUID()
    const botMsg = randomUUID()
    run(
      "INSERT INTO messages (id, conversation_id, role, text, media, model_id, status, created_at) VALUES (?, ?, 'user', ?, ?, '', 'done', ?)",
      userMsg,
      convId,
      text,
      JSON.stringify(mediaIds),
      now,
    )
    run(
      "INSERT INTO messages (id, conversation_id, role, model_id, status, created_at) VALUES (?, ?, 'assistant', ?, 'streaming', ?)",
      botMsg,
      convId,
      routed.model.id,
      now + 1,
    )
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    })
    const send = (ev: Record<string, unknown>) => {
      if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(ev)}\n\n`)
    }
    send({ type: 'start', userMessageId: userMsg, assistantMessageId: botMsg })

    let reply = ''
    let thinking = ''
    let usageIn = 0
    let usageOut = 0
    let failure = ''
    try {
      const reader = upstream.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        let nl: number
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (!line.startsWith('data:')) continue
          const data = line.slice(5).trim()
          if (!data || data === '[DONE]') continue
          let ev: {
            choices?: {
              delta?: { content?: string; reasoning_content?: string; reasoning?: string }
            }[]
            usage?: { prompt_tokens?: number; completion_tokens?: number }
            error?: { message?: string }
          }
          try {
            ev = JSON.parse(data) as typeof ev
          } catch {
            continue
          }
          if (ev.error) {
            failure = ev.error.message ?? '上游出错'
            continue
          }
          if (ev.usage) {
            usageIn = ev.usage.prompt_tokens ?? usageIn
            usageOut = ev.usage.completion_tokens ?? usageOut
          }
          const delta = ev.choices?.[0]?.delta
          const t = delta?.reasoning_content ?? delta?.reasoning
          if (t) {
            thinking += t
            send({ type: 'thinking', text: t })
          }
          if (delta?.content) {
            reply += delta.content
            send({ type: 'delta', text: delta.content })
          }
        }
      }
    } catch (err) {
      if (!abort.signal.aborted) failure = (err as Error).message || '连接中断'
    }

    const stopped = abort.signal.aborted
    const inputTokens = usageIn || inputEstimate
    const outputTokens = usageOut || estimateInputTokens(reply + thinking)
    const produced = !!reply || !!usageOut
    const points = produced ? cost(routed.model, { inputTokens, outputTokens, calls: 1 }) : 0
    const status = failure ? 'error' : stopped ? 'stopped' : 'done'
    if (points) billing.charge(user.id, points)
    run(
      `UPDATE messages SET text = ?, thinking = ?, input_tokens = ?, output_tokens = ?, points = ?, status = ?, error = ? WHERE id = ?`,
      reply,
      thinking,
      produced ? inputTokens : 0,
      produced ? outputTokens : 0,
      points,
      status,
      failure.slice(0, 300),
      botMsg,
    )
    const title = String(conv.title) || text.replace(/\s+/g, ' ').slice(0, 40) || '新对话'
    run(
      'UPDATE conversations SET title = ?, model_id = ?, updated_at = ? WHERE id = ?',
      title,
      routed.model.id,
      Date.now(),
      convId,
    )
    try {
      d.usage.add({
        userId: user.id,
        kind: 'chat',
        path: '/web/chat',
        model: routed.model.id,
        status: failure ? 502 : 200,
        inputTokens: produced ? inputTokens : 0,
        outputTokens: produced ? outputTokens : 0,
        points,
        durationMs: Date.now() - started,
        stream: true,
        ip,
        error: failure,
      })
    } catch (err) {
      d.log?.('usage log failed:', (err as Error).message)
    }
    if (failure) send({ type: 'error', message: failure })
    send({
      type: 'done',
      status,
      points,
      title,
      balance: billing.entitlement(user).available,
    })
    res.end()
  }

  // ── images ──

  const running = (userId: number) =>
    Number(
      (
        one(
          "SELECT COUNT(*) AS n FROM generations WHERE user_id = ? AND status = 'running'",
          userId,
        ) as Row
      ).n,
    )

  async function saveMedia(
    user: UserRow,
    kind: 'upload' | 'image' | 'video',
    bytes: Uint8Array,
    mime: string,
  ) {
    const id = randomUUID()
    const ext = IMAGE_MIMES[mime] ?? 'bin'
    const ref = await d.files.put(`${user.id}/${id}.${ext}`, bytes, mime)
    run(
      'INSERT INTO media (id, user_id, kind, mime, size, storage_key, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      user.id,
      kind,
      mime,
      bytes.length,
      ref,
      Date.now(),
      expiry(user),
    )
    return id
  }

  async function imageBytes(item: { b64_json?: string; url?: string }): Promise<Uint8Array> {
    if (item.b64_json) return Buffer.from(item.b64_json, 'base64')
    if (item.url) {
      if (!/^https?:\/\//.test(item.url)) throw new Error('上游返回了无法下载的图片')
      const r = await fetchImpl(item.url, { signal: AbortSignal.timeout(60_000) })
      if (!r.ok) throw new Error(`下载图片失败（${r.status}）`)
      const buf = Buffer.from(await r.arrayBuffer())
      if (buf.length > 25 * MB) throw new Error('图片太大')
      return buf
    }
    throw new Error('上游没有返回图片')
  }

  async function runImageJob(
    user: UserRow,
    genId: string,
    ip: string,
    routed: NonNullable<ReturnType<typeof pickModel>>,
    prompt: string,
    n: number,
    size: string,
  ) {
    const started = Date.now()
    let error = ''
    const ids: string[] = []
    try {
      const res = await fetchImpl(`${routed.channel.baseUrl}/images/generations`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${routed.channel.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: routed.model.upstreamModel,
          prompt,
          n,
          ...(size ? { size } : {}),
        }),
        signal: AbortSignal.timeout(300_000),
      })
      if (!res.ok) {
        const msg = await res.text().catch(() => '')
        d.log?.('web image upstream status', res.status, msg.slice(0, 200))
        throw new Error(`上游返回了错误（${res.status}）`)
      }
      const j = (await res.json()) as { data?: { b64_json?: string; url?: string }[] }
      const items = (j.data ?? []).slice(0, n)
      if (!items.length) throw new Error('上游没有返回图片')
      for (const item of items) {
        const bytes = await imageBytes(item)
        const mime = sniffImage(bytes)
        if (!mime) throw new Error('上游返回的不是图片')
        ids.push(await saveMedia(user, 'image', bytes, mime))
      }
    } catch (err) {
      error = (err as Error).message || '生成失败'
    }
    const points = ids.length ? cost(routed.model, { calls: ids.length }) : 0
    if (points) billing.charge(user.id, points)
    run(
      'UPDATE generations SET status = ?, media = ?, points = ?, error = ?, finished_at = ? WHERE id = ?',
      error && !ids.length ? 'error' : 'done',
      JSON.stringify(ids),
      points,
      error.slice(0, 300),
      Date.now(),
      genId,
    )
    try {
      d.usage.add({
        userId: user.id,
        kind: 'image',
        path: '/web/images',
        model: routed.model.id,
        status: error && !ids.length ? 502 : 200,
        inputTokens: 0,
        outputTokens: 0,
        points,
        durationMs: Date.now() - started,
        stream: false,
        ip,
        error,
      })
    } catch (err) {
      d.log?.('usage log failed:', (err as Error).message)
    }
  }

  // ── housekeeping ──

  /** Removes files past their retention, and the rows that point at nothing. */
  async function prune() {
    const old = all(
      'SELECT id, storage_key FROM media WHERE expires_at > 0 AND expires_at < ?',
      Date.now(),
    )
    for (const m of old) {
      try {
        await d.files.delete(m.storage_key as string)
        run('DELETE FROM media WHERE id = ?', m.id as string)
      } catch (err) {
        d.log?.('media prune failed:', (err as Error).message)
      }
    }
    return old.length
  }

  async function removeMedia(user: UserRow, id: string) {
    const m = one('SELECT * FROM media WHERE id = ? AND user_id = ?', id, user.id)
    if (!m) return false
    await d.files.delete(m.storage_key as string).catch((err: unknown) => {
      d.log?.('media delete failed:', (err as Error).message)
    })
    run('DELETE FROM media WHERE id = ?', id)
    return true
  }

  // ── routing ──

  async function handle(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    ip: string,
  ): Promise<boolean> {
    const path = url.pathname
    if (path !== '/web' && !path.startsWith('/web/')) return false
    // Credentialed endpoints: never readable cross-origin.
    res.removeHeader('Access-Control-Allow-Origin')
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(body))
      return true
    }
    try {
      const user = d.currentUser(req)
      if (!user) return json(401, { error: '请先登录' })
      if (req.method !== 'GET' && !d.sameOrigin(req))
        return json(403, { error: '请求来源不被允许' })
      const route = `${req.method} ${path}`
      let m: RegExpExecArray | null

      if (route === 'GET /web/models')
        return json(200, { models: catalog.empty ? [] : catalog.list(planModels(user)) })

      // conversations
      if (route === 'GET /web/conversations')
        return json(200, {
          conversations: all(
            'SELECT * FROM conversations WHERE user_id = ? ORDER BY pinned DESC, updated_at DESC LIMIT 1000',
            user.id,
          ).map(conversationView),
        })
      if (route === 'POST /web/conversations') {
        const body = await readJson(req)
        const count = Number(
          (one('SELECT COUNT(*) AS n FROM conversations WHERE user_id = ?', user.id) as Row).n,
        )
        if (count >= cfg().web.maxConversations)
          return json(409, {
            error: `对话数量已达上限（${cfg().web.maxConversations}），请先删除一些旧对话`,
          })
        const id = randomUUID()
        const now = Date.now()
        const modelId = typeof body.modelId === 'string' ? body.modelId.slice(0, 80) : ''
        const title = typeof body.title === 'string' ? body.title.trim().slice(0, 80) : ''
        run(
          'INSERT INTO conversations (id, user_id, title, model_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
          id,
          user.id,
          title,
          modelId,
          now,
          now,
        )
        return json(200, {
          conversation: conversationView(one('SELECT * FROM conversations WHERE id = ?', id)!),
        })
      }
      m = /^(GET|PATCH|DELETE) \/web\/conversations\/([\w-]+)$/.exec(route)
      if (m) {
        const conv = ownConversation(user, m[2]!)
        if (m[1] === 'GET')
          return json(200, {
            conversation: conversationView(conv),
            messages: all(
              'SELECT * FROM messages WHERE conversation_id = ? ORDER BY rowid',
              conv.id as string,
            ).map(messageView),
          })
        if (m[1] === 'DELETE') {
          run('DELETE FROM conversations WHERE id = ?', conv.id as string)
          return json(200, { ok: true })
        }
        const body = await readJson(req)
        const title =
          typeof body.title === 'string' ? body.title.trim().slice(0, 80) : String(conv.title)
        const pinned = body.pinned === undefined ? conv.pinned === 1 : !!body.pinned
        const modelId =
          typeof body.modelId === 'string' ? body.modelId.slice(0, 80) : String(conv.model_id)
        run(
          'UPDATE conversations SET title = ?, pinned = ?, model_id = ? WHERE id = ?',
          title,
          pinned ? 1 : 0,
          modelId,
          conv.id as string,
        )
        return json(200, {
          conversation: conversationView(
            one('SELECT * FROM conversations WHERE id = ?', conv.id as string)!,
          ),
        })
      }
      m = /^POST \/web\/conversations\/([\w-]+)\/chat$/.exec(route)
      if (m) {
        await chat(req, res, user, ip, m[1]!)
        return true
      }

      // media
      if (route === 'POST /web/media') {
        if (!uploadLimit.hit(String(user.id))) return json(429, { error: '上传太频繁' })
        const mime = String(req.headers['content-type'] ?? '')
          .split(';')[0]!
          .trim()
        if (!IMAGE_MIMES[mime]) return json(415, { error: '只支持 PNG、JPEG、WebP、GIF 图片' })
        const max = cfg().media.maxUploadMB * MB
        const bytes = await readBody(req, max).catch((e: unknown) => {
          if (e instanceof HttpError && e.status === 413)
            throw new HttpError(413, `图片不能超过 ${cfg().media.maxUploadMB} MB`)
          throw e
        })
        if (!bytes.length || sniffImage(bytes) !== mime)
          return json(400, { error: '文件内容和类型不符' })
        if (usedBytes(user.id) + bytes.length > cfg().media.userQuotaMB * MB)
          return json(413, { error: '存储空间已满，请先删除一些文件' })
        const id = await saveMedia(user, 'upload', bytes, mime)
        return json(200, { media: mediaView(one('SELECT * FROM media WHERE id = ?', id)!) })
      }
      if (route === 'GET /web/storage')
        return json(200, { used: usedBytes(user.id), quota: cfg().media.userQuotaMB * MB })
      m = /^(GET|DELETE) \/web\/media\/([\w-]+)$/.exec(route)
      if (m) {
        const row = one('SELECT * FROM media WHERE id = ? AND user_id = ?', m[2]!, user.id)
        if (!row) return json(404, { error: '文件不存在或已过期' })
        if (m[1] === 'DELETE') {
          await removeMedia(user, m[2]!)
          return json(200, { ok: true })
        }
        const bytes = await d.files.get(row.storage_key as string).catch(() => null)
        if (!bytes) return json(404, { error: '文件不存在或已过期' })
        res.writeHead(200, {
          'Content-Type': row.mime as string,
          'Content-Length': bytes.length,
          'Cache-Control': 'private, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; sandbox",
        })
        res.end(bytes)
        return true
      }

      // image generation
      if (route === 'POST /web/generations') {
        const body = await readJson(req)
        const routed = pickModel(user, body.modelId, 'image')
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
        if (!prompt) return json(400, { error: '请输入提示词' })
        if (prompt.length > 4000) return json(400, { error: '提示词太长（上限 4000 字）' })
        const n = Math.max(
          1,
          Math.min(cfg().web.maxImagesPerRequest, Math.round(Number(body.n) || 1)),
        )
        const size =
          typeof body.size === 'string' && /^\d{3,4}x\d{3,4}$/.test(body.size) ? body.size : ''
        if (running(user.id) >= cfg().web.maxRunningJobs)
          return json(429, { error: '同时进行的生成任务太多，请等一下' })
        if (usedBytes(user.id) >= cfg().media.userQuotaMB * MB)
          return json(413, { error: '存储空间已满，请先删除一些文件' })
        afford(user, cost(routed.model, { calls: n }) * (running(user.id) + 1))
        const id = randomUUID()
        run(
          "INSERT INTO generations (id, user_id, kind, model_id, prompt, params, status, created_at) VALUES (?, ?, 'image', ?, ?, ?, 'running', ?)",
          id,
          user.id,
          routed.model.id,
          prompt,
          JSON.stringify({ n, size }),
          Date.now(),
        )
        void runImageJob(user, id, ip, routed, prompt, n, size).catch((err: unknown) => {
          d.log?.('image job crashed:', (err as Error).message)
          run(
            "UPDATE generations SET status = 'error', error = '生成失败', finished_at = ? WHERE id = ?",
            Date.now(),
            id,
          )
        })
        res.writeHead(202, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        res.end(
          JSON.stringify({
            generation: generationView(one('SELECT * FROM generations WHERE id = ?', id)!),
          }),
        )
        return true
      }
      if (route === 'GET /web/generations')
        return json(200, {
          generations: all(
            'SELECT * FROM generations WHERE user_id = ? ORDER BY created_at DESC LIMIT 200',
            user.id,
          ).map(generationView),
        })
      m = /^(GET|DELETE) \/web\/generations\/([\w-]+)$/.exec(route)
      if (m) {
        const row = one('SELECT * FROM generations WHERE id = ? AND user_id = ?', m[2]!, user.id)
        if (!row) return json(404, { error: '记录不存在' })
        if (m[1] === 'GET') return json(200, { generation: generationView(row) })
        if (row.status === 'running') return json(409, { error: '任务进行中，暂时不能删除' })
        for (const id of parse<string[]>(row.media, [])) await removeMedia(user, id)
        run('DELETE FROM generations WHERE id = ?', m[2]!)
        return json(200, { ok: true })
      }
      return json(404, { error: 'not found' })
    } catch (err) {
      if (err instanceof HttpError) {
        if (res.headersSent) {
          res.end()
          return true
        }
        return json(err.status, { error: err.message })
      }
      d.log?.('web api error:', (err as Error).message)
      if (res.headersSent) {
        res.end()
        return true
      }
      return json(500, { error: '服务出错了，请稍后再试' })
    }
  }

  return { handle, prune }
}
