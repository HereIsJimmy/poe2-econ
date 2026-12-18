import { describe, expect, it } from 'vitest'
import {
  boundsFromAnchors,
  externalUrlFor,
  GestureGate,
  isAllowedPanelUrl,
  isChallengeTitle,
  isChallengeUrl,
  LINK_HOSTS,
  panelUrlFor,
  parseOpenRequest,
  toAnchors
} from '../src/main/linkPanelPolicy'

describe('isAllowedPanelUrl', () => {
  it('allows https pages of the wiki and PoE2DB only', () => {
    expect([...LINK_HOSTS].sort()).toEqual(['poe2db.tw', 'poe2wiki.net', 'www.poe2wiki.net'])
    expect(isAllowedPanelUrl('https://www.poe2wiki.net/wiki/Preserved_Jawbone')).toBe(true)
    expect(isAllowedPanelUrl('https://poe2wiki.net/index.php?search=x')).toBe(true)
    expect(isAllowedPanelUrl('https://poe2db.tw/us/Preserved_Jawbone')).toBe(true)
  })
  it('rejects lookalike hosts', () => {
    expect(isAllowedPanelUrl('https://poe2db.tw.evil.com/us/x')).toBe(false)
    expect(isAllowedPanelUrl('https://evilpoe2db.tw/us/x')).toBe(false)
    expect(isAllowedPanelUrl('https://evil.com/poe2db.tw')).toBe(false)
    expect(isAllowedPanelUrl('https://poe2db.tw@evil.com/')).toBe(false)
    expect(isAllowedPanelUrl('https://cdn.poe2db.tw/x')).toBe(false)
  })
  it('rejects other schemes and malformed input', () => {
    expect(isAllowedPanelUrl('http://poe2db.tw/us/x')).toBe(false)
    expect(isAllowedPanelUrl('javascript:alert(1)')).toBe(false)
    expect(isAllowedPanelUrl('file:///C:/poe2db.tw')).toBe(false)
    expect(isAllowedPanelUrl('about:blank')).toBe(false)
    expect(isAllowedPanelUrl('not a url')).toBe(false)
    expect(isAllowedPanelUrl('')).toBe(false)
  })
})

describe('parseOpenRequest', () => {
  it('accepts a site and a name, trimming the name', () => {
    expect(parseOpenRequest({ site: 'wiki', name: '  Preserved Jawbone ' })).toEqual({ site: 'wiki', name: 'Preserved Jawbone' })
    expect(parseOpenRequest({ site: 'poe2db', name: 'Chaos Orb', extra: 1 })).toEqual({ site: 'poe2db', name: 'Chaos Orb' })
  })
  it('rejects a bad site', () => {
    expect(parseOpenRequest({ site: 'google', name: 'x' })).toBeNull()
    expect(parseOpenRequest({ name: 'x' })).toBeNull()
  })
  it('rejects empty, too long and non-string names', () => {
    expect(parseOpenRequest({ site: 'wiki', name: '' })).toBeNull()
    expect(parseOpenRequest({ site: 'wiki', name: '   ' })).toBeNull()
    expect(parseOpenRequest({ site: 'wiki', name: 'a'.repeat(201) })).toBeNull()
    expect(parseOpenRequest({ site: 'wiki', name: 'a'.repeat(200) })).not.toBeNull()
    expect(parseOpenRequest({ site: 'wiki', name: 42 })).toBeNull()
    expect(parseOpenRequest({ site: 'wiki', name: ['x'] })).toBeNull()
  })
  it('rejects non-objects', () => {
    expect(parseOpenRequest(null)).toBeNull()
    expect(parseOpenRequest('wiki')).toBeNull()
    expect(parseOpenRequest(undefined)).toBeNull()
  })
})

describe('panelUrlFor', () => {
  it('uses the wiki search and the PoE2DB page', () => {
    expect(panelUrlFor({ site: 'wiki', name: 'Preserved Jawbone' })).toBe(
      'https://www.poe2wiki.net/index.php?search=Preserved%20Jawbone'
    )
    expect(panelUrlFor({ site: 'poe2db', name: 'Preserved Jawbone' })).toBe('https://poe2db.tw/us/Preserved_Jawbone')
    expect(panelUrlFor({ site: 'poe2db', name: 'Uncut Skill Gem (Level 12)' })).toBe('https://poe2db.tw/us/Uncut_Skill_Gem')
  })
  it('always produces an allowed URL', () => {
    expect(isAllowedPanelUrl(panelUrlFor({ site: 'wiki', name: 'a/b?c#d' }))).toBe(true)
    expect(isAllowedPanelUrl(panelUrlFor({ site: 'poe2db', name: '../evil.com' }))).toBe(true)
  })
})

describe('isChallengeTitle', () => {
  it('recognises the Anubis bot check page title', () => {
    expect(isChallengeTitle("Making sure you're not a bot!")).toBe(true)
    expect(isChallengeTitle('MAKING SURE YOU’RE NOT A BOT!')).toBe(true)
  })
  it('does not match real pages', () => {
    expect(isChallengeTitle('Preserved Jawbone - Path of Exile 2 Wiki')).toBe(false)
    expect(isChallengeTitle('')).toBe(false)
  })
})

describe('isChallengeUrl / externalUrlFor', () => {
  const requested = 'https://www.poe2wiki.net/index.php?search=Preserved%20Jawbone'
  it('recognises the Anubis challenge path', () => {
    expect(isChallengeUrl('https://www.poe2wiki.net/.within.website/x/cmd/anubis/api/make-challenge')).toBe(true)
    expect(isChallengeUrl('https://www.poe2wiki.net/wiki/Preserved_Jawbone')).toBe(false)
    expect(isChallengeUrl('nope')).toBe(false)
  })
  it('opens the current page when it is a real allowed page', () => {
    expect(externalUrlFor('https://www.poe2wiki.net/wiki/Preserved_Jawbone', requested)).toBe(
      'https://www.poe2wiki.net/wiki/Preserved_Jawbone'
    )
  })
  it('falls back to the requested URL', () => {
    expect(externalUrlFor(undefined, requested)).toBe(requested)
    expect(externalUrlFor('about:blank', requested)).toBe(requested)
    expect(externalUrlFor('https://www.poe2wiki.net/.within.website/x/challenge', requested)).toBe(requested)
    expect(externalUrlFor('https://evil.com/', requested)).toBe(requested)
    expect(externalUrlFor('http://poe2db.tw/us/x', requested)).toBe(requested)
  })
})

describe('toAnchors / boundsFromAnchors', () => {
  const content = { width: 1600, height: 1000 }

  it('converts CSS px to anchors at zoom 1', () => {
    expect(toAnchors({ x: 900, y: 40, width: 700, height: 900 }, 1, content)).toEqual({
      top: 40,
      width: 700,
      rightInset: 0,
      bottomInset: 60
    })
  })

  it('rounds by edges, not by sizes', () => {
    // sizes rounded separately would give left 10 + width 10 = 20; the right edge is 20.8 -> 21
    expect(toAnchors({ x: 10.4, y: 0, width: 10.4, height: 1000 }, 1, content)).toEqual({
      top: 0,
      width: 11,
      rightInset: 1579,
      bottomInset: 0
    })
  })

  it('scales by the zoom factor (1.25)', () => {
    const a = toAnchors({ x: 640, y: 36.8, width: 400.8, height: 700 }, 1.25, content)
    expect(a).toEqual({ top: 46, width: 501, rightInset: 299, bottomInset: 79 })
    expect(boundsFromAnchors(a!, content)).toEqual({ x: 800, y: 46, width: 501, height: 875 })
  })

  it('rejects non-finite and negative input', () => {
    expect(toAnchors({ x: NaN, y: 0, width: 10, height: 10 }, 1, content)).toBeNull()
    expect(toAnchors({ x: 0, y: 0, width: Infinity, height: 10 }, 1, content)).toBeNull()
    expect(toAnchors({ x: -1, y: 0, width: 10, height: 10 }, 1, content)).toBeNull()
    expect(toAnchors({ x: 0, y: 0, width: 10, height: -5 }, 1, content)).toBeNull()
    expect(toAnchors({ x: 0, y: 0, width: 10, height: 10 }, 0, content)).toBeNull()
    expect(toAnchors({ x: 0, y: 0, width: 10, height: 10 }, NaN, content)).toBeNull()
    expect(toAnchors({ x: 0, y: 0, width: 10, height: 10 }, 1, { width: NaN, height: 10 })).toBeNull()
  })

  const anchors = { top: 46, width: 501, rightInset: 299, bottomInset: 79 }

  it('follows the bottom-right corner while the window shrinks', () => {
    expect(boundsFromAnchors(anchors, { width: 1200, height: 700 })).toEqual({ x: 400, y: 46, width: 501, height: 575 })
  })

  it('clamps to the content area when it gets narrower than the panel', () => {
    expect(boundsFromAnchors(anchors, { width: 600, height: 700 })).toEqual({ x: 0, y: 46, width: 301, height: 575 })
  })

  it('hides (null) when nothing is left', () => {
    expect(boundsFromAnchors(anchors, { width: 299, height: 700 })).toBeNull()
    expect(boundsFromAnchors(anchors, { width: 100, height: 700 })).toBeNull()
    expect(boundsFromAnchors(anchors, { width: 1600, height: 125 })).toBeNull() // 125 - 46 - 79 = 0
    expect(boundsFromAnchors(anchors, { width: 1600, height: 100 })).toBeNull()
  })

  it('never returns negative positions or sizes', () => {
    const b = boundsFromAnchors({ top: -20, width: 400, rightInset: -50, bottomInset: -10 }, content)
    expect(b).not.toBeNull()
    expect(b!.x).toBeGreaterThanOrEqual(0)
    expect(b!.y).toBeGreaterThanOrEqual(0)
    expect(b!.x + b!.width).toBeLessThanOrEqual(content.width)
    expect(b!.y + b!.height).toBeLessThanOrEqual(content.height)
  })
})

describe('GestureGate', () => {
  it('refuses without any input', () => {
    expect(new GestureGate().allowExternal(5000)).toBe(false)
  })
  it('allows right after an input', () => {
    const g = new GestureGate()
    g.noteInput(10_000)
    expect(g.allowExternal(10_500)).toBe(true)
    expect(g.allowExternal(12_001)).toBe(false) // more than 2 s after the input
  })
  it('refuses a second open within 1 s', () => {
    const g = new GestureGate()
    g.noteInput(10_000)
    expect(g.allowExternal(10_100)).toBe(true)
    g.noteInput(10_500)
    expect(g.allowExternal(10_600)).toBe(false)
    expect(g.allowExternal(11_100)).toBe(true)
  })
  it('refuses when the last input is older than 2 s', () => {
    const old = new GestureGate()
    old.noteInput(10_000)
    expect(old.allowExternal(12_001)).toBe(false)
    const edge = new GestureGate() // a fresh gate, so the clock never goes backwards
    edge.noteInput(10_000)
    expect(edge.allowExternal(12_000)).toBe(true)
  })
  it('a refused attempt does not start the 1 s gap', () => {
    const g = new GestureGate()
    expect(g.allowExternal(10_000)).toBe(false)
    g.noteInput(10_200)
    expect(g.allowExternal(10_300)).toBe(true)
  })
})
