import { describe, expect, it } from 'vitest'
import { BUILTIN_ENVIRONMENTS, ENVIRONMENTS_FILE_TEMPLATE } from '@shared/environments'
import { DEFAULT_SETTINGS } from '@shared/settings'
import type { ResolvedEnvironment } from '@shared/types'
import type { WebResolveBody } from '@shared/webApi'
import { createWebApi, ENVIRONMENTS_KEY, SETTINGS_KEY, type WebStorage } from '../src/renderer/src/api/web'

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

  it('keeps working when persisting settings fails', async () => {
    const { api, storage } = setup()
    storage.failWrites = true
    expect(await api.updateSettings({ minVolume: 3 })).toMatchObject({ minVolume: 3 })
    expect(await api.getSettings()).toMatchObject({ minVolume: 3 })
  })
})

describe('web api: environments', () => {
  it('returns the built-ins and the template text when nothing is saved', async () => {
    const { api } = setup()
    expect(await api.listEnvironments()).toEqual({ environments: BUILTIN_ENVIRONMENTS, warnings: [] })
    expect(await api.readEnvironmentsText()).toBe(ENVIRONMENTS_FILE_TEMPLATE)
  })

  it('saves the text as-is and returns the merged environments (BOM and trailing commas tolerated)', async () => {
    const { api, storage } = setup()
    const text =
      String.fromCharCode(0xfeff) +
      '// mine\n[ { "id": "mine", "name": "Mine", "sources": [ { "kind": "exchange", "type": "Breach", }, ], }, ]'
    const res = await api.saveEnvironmentsText(text)
    expect(res.warnings).toEqual([])
    expect(res.environments.map((e) => e.id)).toEqual(['expedition', 'mine'])
    expect(storage.map.get(ENVIRONMENTS_KEY)).toBe(text)
    expect(await api.readEnvironmentsText()).toBe(text)
    expect((await api.listEnvironments()).environments.map((e) => e.id)).toEqual(['expedition', 'mine'])
  })

  it('returns warnings for invalid content but still saves it', async () => {
    const { api, storage } = setup()
    const bad = JSON.stringify([
      { id: 'bad', name: 'Bad', sources: [{ kind: 'exchange', type: 'Nope' }] },
      { id: 'ok', name: 'Ok', sources: [{ kind: 'stash', type: 'UniqueFlasks' }] }
    ])
    const res = await api.saveEnvironmentsText(bad)
    expect(res.warnings).toHaveLength(1)
    expect(res.environments.map((e) => e.id)).toEqual(['expedition', 'ok'])
    expect(storage.map.get(ENVIRONMENTS_KEY)).toBe(bad)

    const broken = await api.saveEnvironmentsText('{ broken')
    expect(broken.warnings).toHaveLength(1)
    expect(broken.environments).toEqual(BUILTIN_ENVIRONMENTS)
  })

  it('reports a readable error when the browser cannot store the text', async () => {
    const { api, storage } = setup()
    storage.failWrites = true
    await expect(api.saveEnvironmentsText('[]')).rejects.toThrow(/Could not save in this browser: QuotaExceededError/)
  })

  it('cannot open an external editor', async () => {
    await expect(setup().api.openEnvironmentsFile()).rejects.toThrow(/desktop app/)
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

  it('POSTs the full environment definition looked up by id', async () => {
    const resolved: ResolvedEnvironment = {
      envId: 'mine',
      league: 'Standard',
      core: null,
      rows: [],
      fetchedAt: null,
      stale: false,
      errors: []
    }
    const { api, calls } = setup(() => json(resolved))
    await api.saveEnvironmentsText('[{"id":"mine","name":"Mine","sources":[{"kind":"exchange","type":"Breach"}]}]')
    expect(await api.resolveEnvironment({ envId: 'mine', league: 'Standard', force: true })).toEqual(resolved)
    expect(calls[0].url).toBe('/api/resolve')
    expect(calls[0].init?.method).toBe('POST')
    expect(new Headers(calls[0].init?.headers).get('content-type')).toBe('application/json')
    const body = JSON.parse(calls[0].init?.body as string) as WebResolveBody
    expect(body).toEqual({
      league: 'Standard',
      force: true,
      environment: { id: 'mine', name: 'Mine', sources: [{ kind: 'exchange', type: 'Breach' }] }
    })

    await api.resolveEnvironment({ envId: 'expedition', league: 'Standard', force: false })
    expect((JSON.parse(calls[1].init?.body as string) as WebResolveBody).environment).toEqual(BUILTIN_ENVIRONMENTS[0])
  })

  it('rejects an unknown environment id without a request', async () => {
    const { api, calls } = setup()
    await expect(api.resolveEnvironment({ envId: 'nope', league: 'Standard', force: false })).rejects.toThrow(
      /Unknown environment "nope"/
    )
    expect(calls).toHaveLength(0)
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

describe('web api: server limits shown up front', () => {
  it('skips entries the server would refuse and warns about them when saving and listing', async () => {
    const { api } = setup()
    const text = JSON.stringify([
      { id: 'ok', name: 'Ok', sources: [{ kind: 'exchange', type: 'Breach' }] },
      { id: 'evil', name: 'Evil', sources: [{ kind: 'exchange', type: 'Breach', include: { imageRegex: '(\w|\w)+!' } }] },
      { id: 'wide', name: 'Wide', sources: Array.from({ length: 26 }, () => ({ kind: 'exchange', type: 'Breach' })) }
    ])
    const res = await api.saveEnvironmentsText(text)
    expect(res.environments.map((e) => e.id)).toEqual(['expedition', 'ok'])
    expect(res.warnings).toHaveLength(2)
    expect(res.warnings[0]).toMatch(/"evil" skipped: sources\[0\]\.include\.imageRegex: a repeated group/)
    expect(res.warnings[1]).toMatch(/"wide" skipped: an environment can have at most 25 sources/)
    expect((await api.listEnvironments()).warnings).toEqual(res.warnings)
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
