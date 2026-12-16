export interface RateRule {
  /** Requests allowed per window. */
  limit: number
  windowMs: number
}

export interface RateDecision {
  allowed: boolean
  /** Seconds until the window resets (only meaningful when not allowed). */
  retryAfterSec: number
}

const MAX_TRACKED = 5000

/**
 * Best-effort fixed-window limiter kept in the memory of one Worker isolate. It is NOT global: every isolate
 * (and every Cloudflare location) counts on its own and a recycled isolate forgets its counters. It only blunts
 * a single client hammering one location; the real protection of poe.ninja is the Durable Object's caching.
 */
export class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>()

  constructor(private readonly rules: Record<string, RateRule>) {}

  check(rule: string, key: string, now: number): RateDecision {
    const r = this.rules[rule]
    if (!r) return { allowed: true, retryAfterSec: 0 }
    const id = `${rule}\u0000${key}`
    let w = this.windows.get(id)
    if (!w || now - w.start >= r.windowMs) {
      if (this.windows.size >= MAX_TRACKED) this.prune(now)
      w = { start: now, count: 0 }
      this.windows.set(id, w)
    }
    if (w.count >= r.limit) return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((w.start + r.windowMs - now) / 1000)) }
    w.count++
    return { allowed: true, retryAfterSec: 0 }
  }

  private prune(now: number): void {
    const longest = Math.max(...Object.values(this.rules).map((r) => r.windowMs))
    for (const [id, w] of this.windows) if (now - w.start >= longest) this.windows.delete(id)
    // Still full of live windows (many distinct clients): drop the oldest quarter.
    if (this.windows.size >= MAX_TRACKED) {
      let drop = Math.ceil(MAX_TRACKED / 4)
      for (const id of this.windows.keys()) {
        if (drop-- <= 0) break
        this.windows.delete(id)
      }
    }
  }
}
