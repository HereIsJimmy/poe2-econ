// Pure helpers of the desktop link panel (no `electron` import, so they can be unit-tested in node).
import { poe2DbUrl, poe2WikiSearchUrl } from '@shared/links'
import type { LinkPanelRect, LinkPanelRequest } from '@shared/types'

/** The only hosts the panel navigates to (exact hostname match). */
export const LINK_HOSTS: ReadonlySet<string> = new Set(['www.poe2wiki.net', 'poe2wiki.net', 'poe2db.tw'])

const MAX_NAME_LENGTH = 200

export function isAllowedPanelUrl(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && LINK_HOSTS.has(u.hostname)
  } catch {
    return false
  }
}

/** Validates an untrusted open request from the renderer. */
export function parseOpenRequest(raw: unknown): LinkPanelRequest | null {
  if (!raw || typeof raw !== 'object') return null
  const { site, name } = raw as { site?: unknown; name?: unknown }
  if (site !== 'wiki' && site !== 'poe2db') return null
  if (typeof name !== 'string') return null
  const trimmed = name.trim()
  if (!trimmed || trimmed.length > MAX_NAME_LENGTH) return null
  return { site, name: trimmed }
}

export function panelUrlFor(req: LinkPanelRequest): string {
  return req.site === 'wiki' ? poe2WikiSearchUrl(req.name) : poe2DbUrl(req.name)
}

/** The wiki's Anubis bot-check lives under this path; it is not a page worth opening in the system browser. */
export function isChallengeUrl(url: string): boolean {
  try {
    return new URL(url).pathname.startsWith('/.within.website/')
  } catch {
    return false
  }
}

/** The wiki's Anubis bot check is served at the requested URL itself; only its title tells it from the real page. */
export function isChallengeTitle(title: string): boolean {
  return /not a bot/i.test(title)
}

/** What "Open in browser" opens: the page being shown, or the requested one while that is a challenge/other page. */
export function externalUrlFor(currentUrl: string | undefined, requestedUrl: string): string {
  if (currentUrl && isAllowedPanelUrl(currentUrl) && !isChallengeUrl(currentUrl)) return currentUrl
  return requestedUrl
}

export interface Size {
  width: number
  height: number
}

/** The panel body relative to the bottom-right corner of the window content, in DIP (immune to window resizes). */
export interface PanelAnchors {
  top: number
  width: number
  rightInset: number
  bottomInset: number
}

export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

function isNonNegativeFinite(n: number): boolean {
  return Number.isFinite(n) && n >= 0
}

/** CSS px rect (as measured by the renderer) -> anchors in DIP; edges are rounded, not sizes, so neighbours stay flush. */
export function toAnchors(rect: LinkPanelRect, zoom: number, content: Size): PanelAnchors | null {
  const { x, y, width, height } = rect
  if (![x, y, width, height, zoom, content.width, content.height].every(isNonNegativeFinite) || zoom <= 0) return null
  const left = Math.round(x * zoom)
  const right = Math.round((x + width) * zoom)
  const top = Math.round(y * zoom)
  const bottom = Math.round((y + height) * zoom)
  const anchors = {
    top,
    width: right - left,
    rightInset: content.width - right,
    bottomInset: content.height - bottom
  }
  return Object.values(anchors).every(Number.isFinite) ? anchors : null
}

/** Bounds for the current content size, clamped inside it; null = nothing to show (hide the view). */
export function boundsFromAnchors(anchors: PanelAnchors, content: Size): Bounds | null {
  const top = Math.min(Math.max(0, anchors.top), content.height)
  const rightInset = Math.max(0, anchors.rightInset)
  const right = content.width - rightInset
  const left = Math.max(0, right - anchors.width)
  const width = Math.min(right, content.width) - left
  const height = content.height - top - Math.max(0, anchors.bottomInset)
  if (!(width >= 1) || !(height >= 1)) return null
  return { x: left, y: top, width, height }
}

/** Lets a page-initiated external open through only right after a real user input, and not in rapid succession. */
export class GestureGate {
  private lastInput = Number.NEGATIVE_INFINITY
  private lastOpen = Number.NEGATIVE_INFINITY

  constructor(
    private readonly inputWindowMs = 2000,
    private readonly minGapMs = 1000
  ) {}

  noteInput(now: number): void {
    this.lastInput = now
  }

  allowExternal(now: number): boolean {
    if (now - this.lastInput > this.inputWindowMs) return false
    if (now - this.lastOpen < this.minGapMs) return false
    this.lastOpen = now
    return true
  }
}
