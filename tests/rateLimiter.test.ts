import { describe, expect, it } from 'vitest'
import { clientKey, RateLimiter } from '../src/worker/rateLimiter'

describe('clientKey', () => {
  it('uses an IPv4 address as is', () => {
    expect(clientKey('203.0.113.7')).toBe('203.0.113.7')
    expect(clientKey(' 203.0.113.7 ')).toBe('203.0.113.7')
  })

  it('maps every address of an IPv6 /64 to the same key', () => {
    const key = clientKey('2001:db8:abcd:12::1')
    expect(key).toBe('2001:db8:abcd:12::/64')
    expect(clientKey('2001:0DB8:ABCD:0012:ffff:eeee:dddd:cccc')).toBe(key)
    expect(clientKey('2001:db8:abcd:12:1:2:3:4')).toBe(key)
    expect(clientKey('[2001:db8:abcd:12::beef]')).toBe(key)
    expect(clientKey('2001:db8:abcd:13::1')).not.toBe(key)
  })

  it('expands :: correctly', () => {
    expect(clientKey('::1')).toBe('0:0:0:0::/64')
    expect(clientKey('2001:db8::1')).toBe('2001:db8:0:0::/64')
    expect(clientKey('fe80::1%eth0')).toBe('fe80:0:0:0::/64')
    expect(clientKey('2001:db8:1:2:3:4:5::')).toBe('2001:db8:1:2::/64')
  })

  it('treats IPv4-mapped IPv6 as the IPv4 client', () => {
    expect(clientKey('::ffff:198.51.100.9')).toBe('198.51.100.9')
  })

  it('falls back to one shared bucket without an address, and to the raw text for garbage', () => {
    expect(clientKey(null)).toBe('unknown')
    expect(clientKey('')).toBe('unknown')
    expect(clientKey('1:2:3')).toBe('1:2:3')
    expect(clientKey('zzzz::1')).toBe('zzzz::1')
  })
})

describe('RateLimiter', () => {
  it('counts per rule and key within a window and reports Retry-After', () => {
    const l = new RateLimiter({ r: { limit: 2, windowMs: 60_000 } })
    expect(l.check('r', 'a', 0).allowed).toBe(true)
    expect(l.check('r', 'a', 10).allowed).toBe(true)
    const denied = l.check('r', 'a', 20_000)
    expect(denied).toEqual({ allowed: false, retryAfterSec: 40 })
    expect(l.check('r', 'b', 20_000).allowed).toBe(true)
    expect(l.check('r', 'a', 60_000).allowed).toBe(true) // new window
    expect(l.check('unknown-rule', 'a', 0).allowed).toBe(true)
  })

  it('when full, drops the entries with the oldest window start, not the oldest inserted', () => {
    const l = new RateLimiter({
      short: { limit: 1, windowMs: 10_000 },
      long: { limit: 1, windowMs: 1_000_000_000 }
    })
    // A is inserted first, but its window is reset later, so it is one of the NEWEST windows
    expect(l.check('short', 'A', 0).allowed).toBe(true)
    for (let i = 1; i <= 2499; i++) l.check('long', `k${i}`, i)
    expect(l.check('short', 'A', 10_000).allowed).toBe(true) // expired window: reset in place (keeps position 0)
    for (let i = 2500; i < 5000; i++) l.check('long', `k${i}`, 10_000 + i)
    // 5000 live windows; the next new client triggers the cleanup of the oldest quarter by start
    l.check('long', 'B', 19_000)
    expect(l.check('short', 'A', 19_000).allowed).toBe(false) // A survived (its count is still there)
    expect(l.check('long', 'k1', 19_000).allowed).toBe(true) // oldest start: was dropped, so it starts over
    expect(l.check('long', 'k1249', 19_000).allowed).toBe(true) // still inside the oldest 1250
    expect(l.check('long', 'k4000', 19_000).allowed).toBe(false) // newer: kept
  })

  it('first drops expired windows', () => {
    const l = new RateLimiter({ r: { limit: 1, windowMs: 1_000 } })
    for (let i = 0; i < 5000; i++) l.check('r', `k${i}`, 0)
    expect(l.check('r', 'new', 5_000).allowed).toBe(true)
    expect(l.check('r', 'k0', 5_001).allowed).toBe(true) // expired and gone
  })
})
