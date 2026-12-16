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
    // Still full of live windows (many distinct clients): drop the oldest quarter by window start. (Map insertion
    // order is not window order: a reset reuses the key and keeps its old position.)
    if (this.windows.size >= MAX_TRACKED) {
      const oldest = [...this.windows].sort((a, b) => a[1].start - b[1].start)
      for (const [id] of oldest.slice(0, Math.ceil(MAX_TRACKED / 4))) this.windows.delete(id)
    }
  }
}

/**
 * The key a client is limited under: an IPv4 address as is, an IPv6 address by its /64 prefix (one subscriber
 * controls a whole /64, so per-address keys would be free to rotate). No usable address: one shared bucket.
 */
export function clientKey(ip: string | null): string {
  const raw = (ip ?? '').trim().toLowerCase()
  if (!raw) return 'unknown'
  if (!raw.includes(':')) return raw
  const addr = raw.replace(/^\[|\]$/g, '').split('%')[0]
  // IPv4-mapped (::ffff:1.2.3.4) is an IPv4 client; any other embedded IPv4 form is limited by its full text.
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(addr)
  if (v4) return addr.startsWith('::') ? v4[1] : raw
  const [head, tail] = addr.split('::')
  const headGroups = head ? head.split(':') : []
  const tailGroups = tail === undefined ? [] : tail ? tail.split(':') : []
  const missing = 8 - headGroups.length - tailGroups.length
  if (tail === undefined ? headGroups.length !== 8 : missing < 0) return raw
  const groups = tail === undefined ? headGroups : [...headGroups, ...Array(missing).fill('0'), ...tailGroups]
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return raw
  return `${groups
    .slice(0, 4)
    .map((g) => parseInt(g, 16).toString(16))
    .join(':')}::/64`
}
