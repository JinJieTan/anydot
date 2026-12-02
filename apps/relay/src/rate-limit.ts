/**
 * Sliding-window counters kept in memory: `max` hits per `windowMs` per key.
 * Each map is capped so a flood of distinct keys can't exhaust memory; when
 * full, expired entries go first, then everything (fail open is acceptable
 * here because the durable defenses — account lockout, IP bans — are in the db).
 */
export class Limiter {
  private hits = new Map<string, number[]>()

  constructor(
    readonly max: number,
    readonly windowMs: number,
    private readonly cap = 50_000,
  ) {}

  private recent(key: string, now: number): number[] {
    const list = (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs)
    if (list.length) this.hits.set(key, list)
    else this.hits.delete(key)
    return list
  }

  /** Whether another hit would be allowed, without recording one. */
  allowed(key: string, now = Date.now()): boolean {
    return this.recent(key, now).length < this.max
  }

  /** Records a hit if allowed; returns whether it was. */
  hit(key: string, now = Date.now()): boolean {
    const list = this.recent(key, now)
    if (list.length >= this.max) return false
    if (this.hits.size >= this.cap) this.prune(now)
    list.push(now)
    this.hits.set(key, list)
    return true
  }

  /** Records a hit even past the limit (failures still count). */
  add(key: string, now = Date.now()) {
    const list = this.recent(key, now)
    if (this.hits.size >= this.cap) this.prune(now)
    list.push(now)
    this.hits.set(key, list)
  }

  count(key: string, now = Date.now()): number {
    return this.recent(key, now).length
  }

  /** Milliseconds until the oldest hit in the window expires (0 if allowed now). */
  retryAfter(key: string, now = Date.now()): number {
    const list = this.recent(key, now)
    if (list.length < this.max) return 0
    return list[list.length - this.max]! + this.windowMs - now
  }

  reset(key: string) {
    this.hits.delete(key)
  }

  private prune(now: number) {
    for (const [k, list] of this.hits)
      if (!list.some((t) => t > now - this.windowMs)) this.hits.delete(k)
    if (this.hits.size >= this.cap) this.hits.clear()
  }
}
