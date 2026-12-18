import { describe, expect, it } from 'vitest'
import { BUILTIN_ENVIRONMENTS } from '@shared/environments'
import { DEFAULT_SETTINGS } from '@shared/settings'
import type { ResolvedEnvironment } from '@shared/types'
import { setEnvironmentView } from '@shared/viewSettings'
import type { WebResolveBody } from '@shared/webApi'
import { createWebApi, SETTINGS_KEY, type WebStorage } from '../src/renderer/src/api/web'

class FakeStorage implements WebStorage {
  readonly map = new Map<string, string>()
  failWrites = false
  getItem(k: string): string | null {
    return this.map.get(k) ?? null
  }
  setItem(k: string, v: string): void {
    if (this.failWrites) throw new Error('QuotaExceededError')
    this.map.set(k, v)
  }
}

interface Call {
  url: string
  init?: RequestInit
}

function setup(respond: (call: Call) => Response | Promise<Response> = () => new Response('{}')) {
  const storage = new FakeStorage()
  const calls: Call[] = []
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    const call = { url: String(input), init }
    calls.push(call)
    return respond(call)
  }) as unknown as typeof fetch
  return { storage, calls, api: createWebApi({ storage, fetchImpl }) }
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('web api: link panel', () => {
  it('has no link panel, and its methods are harmless', () => {
    const { api, calls } = setup()
    expect(api.hasLinkPanel).toBe(false)
    expect(() => {
      api.openLinkPanel({ site: 'wiki', name: 'Chaos Orb' })
      api.setLinkPanelBounds({ x: 0, y: 0, width: 10, height: 10 })
      api.setLinkPanelBounds(null)
      api.linkPanelBack()
      api.linkPanelOpenExternal()
      api.closeLinkPanel()
    }).not.toThrow()
    let called = 0
    const offState = api.onLinkPanelState(() => called++)
    const offSmoke = api.onLinkPanelSmokeOpen(() => called++)
    expect(() => {
      offState()
      offSmoke()
    }).not.toThrow()
    expect(called).toBe(0)
    expect(calls).toHaveLength(0)
  })
})

describe('web api: platform and settings', () => {
  it('identifies as web and starts from the defaults', async () => {
    const { api } = setup()
    expect(api.platform).toBe('web')
    expect(await api.getSettings()).toEqual(DEFAULT_SETTINGS)
  })

  it('round-trips settings through storage', async () => {
    const { api, storage } = setup()
    const updated = await api.updateSettings({ displayCurrency: 'divine', minListings: 9.4, league: ' Standard ' })
    expect(updated).toMatchObject({ displayCurrency: 'divine', minListings: 9, league: 'Standard' })
    expect(JSON.parse(storage.map.get(SETTINGS_KEY)!)).toEqual(updated)

    // a fresh adapter on the same storage sees the saved values
    const again = createWebApi({ storage, fetchImpl: (() => {}) as unknown as typeof fetch })
    expect(await again.getSettings()).toEqual(updated)
  })

  it('rejects invalid patches and changes nothing', async () => {
    const { api, storage } = setup()
    await expect(api.updateSettings({ lootThreshold: -1 })).rejects.toThrow(/Invalid settings.*lootThreshold/)
    await expect(api.updateSettings({ displayCurrency: 'gold' as never })).rejects.toThrow(/displayCurrency/)
    expect(storage.map.has(SETTINGS_KEY)).toBe(false)
    expect(await api.getSettings()).toEqual(DEFAULT_SETTINGS)
  })

  it('validates stored settings when loading and falls back to defaults', async () => {
    const storage = new FakeStorage()
    storage.map.set(SETTINGS_KEY, JSON.stringify({ displayCurrency: 'divine', lootThreshold: -5, junk: 1 }))
    const api = createWebApi({ storage })
    expect(await api.getSettings()).toEqual({ ...DEFAULT_SETTINGS, displayCurrency: 'divine' })

    storage.map.set(SETTINGS_KEY, '{ broken')
    expect(await createWebApi({ storage }).getSettings()).toEqual(DEFAULT_SETTINGS)
  })

  it('loads displayMode as normal when it is missing or invalid, keeping the other valid values', async () => {
    const storage = new FakeStorage()
    storage.map.set(SETTINGS_KEY, JSON.stringify({ lootThreshold: 3 }))
    expect((await createWebApi({ storage }).getSettings()).displayMode).toBe('normal')

    storage.map.set(SETTINGS_KEY, JSON.stringify({ displayMode: 'tiny', lootThreshold: 3 }))
    expect(await createWebApi({ storage }).getSettings()).toEqual({ ...DEFAULT_SETTINGS, lootThreshold: 3 })

    const { api } = setup()
    expect((await api.updateSettings({ displayMode: 'compact' })).displayMode).toBe('compact')
    await expect(api.updateSettings({ displayMode: 'tiny' as never })).rejects.toThrow(/displayMode/)
  })

  it('persists displayMode across adapters', async () => {
    const { api, storage } = setup()
    await api.updateSettings({ displayMode: 'compact' })
    expect((await createWebApi({ storage }).getSettings()).displayMode).toBe('compact')
  })

  it('round-trips per-environment views and loads old stored settings without them', async () => {
    const { api, storage } = setup()
    const updated = await api.updateSettings(setEnvironmentView(await api.getSettings(), 'currency', { displayCurrency: 'chaos' }))
    expect(updated.environmentViews).toEqual({ currency: { displayCurrency: 'chaos' } })
    expect(await createWebApi({ storage }).getSettings()).toEqual(updated)

    storage.map.set(SETTINGS_KEY, JSON.stringify({ displayCurrency: 'divine', lootThreshold: 3 }))
    expect(await createWebApi({ storage }).getSettings()).toEqual({
      ...DEFAULT_SETTINGS,
      displayCurrency: 'divine',
      lootThreshold: 3,
      environmentViews: {}
    })

    // one bad saved override does not wipe the others
    storage.map.set(SETTINGS_KEY, JSON.stringify({ environmentViews: { currency: { lootThreshold: 7 }, bad: { lootThreshold: 'x' } } }))
    expect((await createWebApi({ storage }).getSettings()).environmentViews).toEqual({ currency: { lootThreshold: 7 } })
  })

  it('keeps working when persisting settings fails', async () => {
    const { api, storage } = setup()
    storage.failWrites = true
    expect(await api.updateSettings({ minVolume: 3 })).toMatchObject({ minVolume: 3 })
    expect(await api.getSettings()).toMatchObject({ minVolume: 3 })
  })
})

describe('web api: built-in environments only', () => {
  it('lists the built-ins with no warnings, whatever is in localStorage', async () => {
    const { api, storage } = setup()
    expect(await api.listEnvironments()).toEqual({ environments: BUILTIN_ENVIRONMENTS, warnings: [] })
    // a user environments text left by an older version is ignored
    storage.map.set('poe2-econ:environments', '[{"id":"mine","name":"Mine","sources":[{"kind":"exchange","type":"Breach"}]}]')
    expect(await api.listEnvironments()).toEqual({ environments: BUILTIN_ENVIRONMENTS, warnings: [] })
  })

  it('cannot read, save or externally edit environments, and stores nothing', async () => {
    const { api, storage } = setup()
    await expect(api.readEnvironmentsText()).rejects.toThrow(/not available in the web version/)
    await expect(api.saveEnvironmentsText('[]')).rejects.toThrow(/not available in the web version/)
    await expect(api.openEnvironmentsFile()).rejects.toThrow(/not available in the web version/)
    expect([...storage.map.keys()]).toEqual([])
  })
})

describe('web api: network', () => {
  it('GETs the leagues', async () => {
    const leagues = { leagues: [{ id: 'A', name: 'A' }], fetchedAt: '2026-12-16T10:00:00.000Z', stale: false }
    const { api, calls } = setup(() => json(leagues))
    expect(await api.getLeagues()).toEqual(leagues)
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('/api/leagues')
    expect(calls[0].init?.method ?? 'GET').toBe('GET')
  })

  it('POSTs only the environment id, never a definition', async () => {
    const resolved: ResolvedEnvironment = {
      envId: 'expedition',
      league: 'Standard',
      core: null,
      rows: [],
      fetchedAt: null,
      stale: false,
      errors: []
    }
    const { api, calls } = setup(() => json(resolved))
    expect(await api.resolveEnvironment({ envId: 'expedition', league: 'Standard', force: true })).toEqual(resolved)
    expect(calls[0].url).toBe('/api/resolve')
    expect(calls[0].init?.method).toBe('POST')
    expect(new Headers(calls[0].init?.headers).get('content-type')).toBe('application/json')
    const body = JSON.parse(calls[0].init?.body as string) as WebResolveBody
    expect(body).toEqual({ league: 'Standard', envId: 'expedition', force: true })
    expect(JSON.stringify(body)).not.toContain('sources')
  })

  it('rejects an unknown environment id without a request', async () => {
    const { api, calls } = setup()
    await expect(api.resolveEnvironment({ envId: 'nope', league: 'Standard', force: false })).rejects.toThrow(
      /Unknown category "nope"/
    )
    expect(calls).toHaveLength(0)
  })

  it('sends the item type keys of a custom environment, and nothing else about it', async () => {
    const { api, calls } = setup(() => json({ envId: 'env-mine-ab12', rows: [] }))
    await api.resolveEnvironment({
      envId: 'env-mine-ab12',
      league: 'Standard',
      force: false,
      items: ['abyssal:Abyss', 'abyssal:Ritual']
    })
    const body = JSON.parse(calls[0].init?.body as string) as WebResolveBody
    expect(body).toEqual({ league: 'Standard', envId: 'env-mine-ab12', force: false, items: ['abyssal:Abyss', 'abyssal:Ritual'] })
    expect(JSON.stringify(body)).not.toMatch(/sources|include|exclude|Regex/)
  })

  it('accepts an id that is not a built-in one when items are given, and checks them without a request', async () => {
    const { api, calls } = setup()
    const base = { league: 'Standard', force: false }
    await expect(api.resolveEnvironment({ ...base, envId: 'env-x', items: ['nope:Nope'] })).rejects.toThrow(/unknown item type/)
    await expect(api.resolveEnvironment({ ...base, envId: 'env-x', items: [] })).rejects.toThrow(/Invalid environment/)
    await expect(api.resolveEnvironment({ ...base, envId: 'expedition', items: ['currency:Currency'] })).rejects.toThrow(/envId/)
    expect(calls).toHaveLength(0)
    await api.resolveEnvironment({ ...base, envId: 'env-x', items: ['currency:Currency'] })
    expect(calls).toHaveLength(1)
  })

  it('round-trips custom environments and the category order through storage', async () => {
    const { api, storage } = setup()
    const custom = [{ id: 'env-mine-ab12', name: 'Mine', items: ['currency:Currency'] }]
    const updated = await api.updateSettings({ customEnvironments: custom, categoryOrder: ['env-mine-ab12', 'currency'] })
    expect(updated).toMatchObject({ customEnvironments: custom, categoryOrder: ['env-mine-ab12', 'currency'] })
    expect(await createWebApi({ storage }).getSettings()).toEqual(updated)
    await expect(api.updateSettings({ customEnvironments: [{ id: 'bad', name: 'x', items: [] }] })).rejects.toThrow(/customEnvironments/)
    await expect(api.updateSettings({ categoryOrder: ['a', 'a'] })).rejects.toThrow(/categoryOrder/)
    expect((await api.getSettings()).customEnvironments).toEqual(custom)
  })

  it('merges onto what another tab saved, not onto a stale copy', async () => {
    const storage = new FakeStorage()
    const tabA = createWebApi({ storage })
    const tabB = createWebApi({ storage })
    const custom = [{ id: 'env-mine-ab12', name: 'Mine', items: ['currency:Currency'] }]
    await tabA.updateSettings({ customEnvironments: custom, categoryOrder: ['env-mine-ab12'] })
    // tab B was opened before and has never heard of it: its own change must not erase it
    const merged = await tabB.updateSettings({ displayMode: 'compact' })
    expect(merged).toMatchObject({ displayMode: 'compact', customEnvironments: custom, categoryOrder: ['env-mine-ab12'] })
    expect(await createWebApi({ storage }).getSettings()).toEqual(merged)
    // and back: tab A's next change keeps tab B's
    expect(await tabA.updateSettings({ minVolume: 7 })).toMatchObject({ displayMode: 'compact', minVolume: 7, customEnvironments: custom })
  })

  it('re-reads the stored settings leniently, and keeps its own copy when storage is empty or unreadable', async () => {
    const storage = new FakeStorage()
    const api = createWebApi({ storage })
    await api.updateSettings({ minVolume: 3 })
    storage.map.set(
      SETTINGS_KEY,
      JSON.stringify({ minVolume: 9, categoryOrder: ['a', 5], customEnvironments: [{ id: 'env-ok', name: 'Ok', items: ['gone:Type'] }, { id: 'bad', name: '', items: [] }] })
    )
    const s = await api.updateSettings({ displayMode: 'compact' })
    expect(s).toMatchObject({ minVolume: 9, categoryOrder: ['a'], displayMode: 'compact' })
    expect(s.customEnvironments).toEqual([{ id: 'env-ok', name: 'Ok', items: ['gone:Type'] }]) // an unknown item type stays
    storage.map.set(SETTINGS_KEY, '{not json')
    expect(await api.updateSettings({ minVolume: 4 })).toMatchObject({ minVolume: 4, displayMode: 'compact' })
    storage.map.delete(SETTINGS_KEY)
    expect(await api.updateSettings({ minListings: 8 })).toMatchObject({ minVolume: 4, minListings: 8 })
  })

  it('takes over the settings another tab saved when the storage event fires', async () => {
    const storage = new FakeStorage()
    let listener: ((e: { key: string | null; newValue: string | null }) => void) | undefined
    const api = createWebApi({ storage, events: { addEventListener: (_t, l) => void (listener = l) } })
    expect(listener).toBeDefined()
    const other = JSON.stringify({ displayMode: 'compact', categoryOrder: ['x'] })
    listener!({ key: 'some-other-key', newValue: other })
    expect((await api.getSettings()).displayMode).toBe('normal') // not our key
    listener!({ key: SETTINGS_KEY, newValue: other })
    expect(await api.getSettings()).toMatchObject({ displayMode: 'compact', categoryOrder: ['x'] })
    listener!({ key: SETTINGS_KEY, newValue: null }) // removed in the other tab
    expect(await api.getSettings()).toEqual(DEFAULT_SETTINGS)
  })

  it('maps non-2xx responses to readable errors', async () => {
    const req = { envId: 'expedition', league: 'Standard', force: false }
    const cases: Array<[Response, RegExp]> = [
      [json({ error: 'Invalid environment', messages: ['sources[0].type "X" is not a known exchange category'] }, 400), /Invalid environment: sources\[0\]\.type/],
      [json({ error: 'Unknown league "Nope"' }, 400), /Unknown league "Nope"/],
      [json({ error: 'Request body is larger than 32768 bytes' }, 413), /larger than 32768/],
      [json({ error: 'Internal error: HTTP 503 (https://poe.ninja/x)' }, 500), /Internal error: HTTP 503/],
      [new Response('<html>Bad gateway</html>', { status: 502, statusText: 'Bad Gateway' }), /Request failed \(HTTP 502 Bad Gateway\)/]
    ]
    for (const [response, expected] of cases) {
      const { api } = setup(() => response)
      await expect(api.resolveEnvironment(req)).rejects.toThrow(expected)
    }
    await expect(setup(() => json({ error: 'nope' }, 403)).api.getLeagues()).rejects.toThrow('nope')
  })

  it('maps network failures and bad success bodies', async () => {
    const down = setup(() => {
      throw new TypeError('Failed to fetch')
    })
    await expect(down.api.getLeagues()).rejects.toThrow(/Could not reach the server: Failed to fetch/)
    const junk = setup(() => new Response('<html>', { status: 200 }))
    await expect(junk.api.getLeagues()).rejects.toThrow(/unreadable response/)
  })

  it('notifyRendered is a no-op', () => {
    expect(() => setup().api.notifyRendered()).not.toThrow()
  })
})

describe('web api: request timeout', () => {
  it('gives up after the timeout with a readable error', async () => {
    const hang = (async (_input: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      })) as unknown as typeof fetch
    const api = createWebApi({ storage: new FakeStorage(), fetchImpl: hang, timeoutMs: 20 })
    await expect(api.getLeagues()).rejects.toThrow(/did not respond within/)
    await expect(api.resolveEnvironment({ envId: 'expedition', league: 'Standard', force: false })).rejects.toThrow(
      /did not respond/
    )
  })

  it('also covers a body that never finishes', async () => {
    const stuck = (async (_input: unknown, init?: RequestInit) => {
      const stream = new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')))
        }
      })
      return new Response(stream, { status: 200 })
    }) as unknown as typeof fetch
    const api = createWebApi({ storage: new FakeStorage(), fetchImpl: stuck, timeoutMs: 20 })
    await expect(api.getLeagues()).rejects.toThrow(/did not respond within/)
  })

  it('does not time out a quick response', async () => {
    const { api } = setup(() => json({ leagues: [], fetchedAt: 'x', stale: false }))
    await expect(api.getLeagues()).resolves.toMatchObject({ leagues: [] })
  })
})
