import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BUILTIN_ENVIRONMENTS } from '@shared/environments'
import { NinjaClient } from '@shared/ninja/client'
import { ensureEnvironmentsFile, loadEnvironments, readEnvironmentsText, saveEnvironmentsText } from '../src/main/environments'
import { buildResolved, fetchSources, resolveEnvironmentData } from '@shared/resolveService'
import { exchangeFixture, MemoryCacheStore } from './helpers'

const expedition = BUILTIN_ENVIRONMENTS[0]
const builtinIds = BUILTIN_ENVIRONMENTS.map((e) => e.id)
let dir: string
let calls: string[]
let store: MemoryCacheStore

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'poe2econ-svc-'))
  calls = []
  store = new MemoryCacheStore()
})
afterEach(() => rm(dir, { recursive: true, force: true }))

function clientWith(respond: (type: string) => unknown | Response): NinjaClient {
  const fetchImpl = (async (input: unknown) => {
    const url = new URL(String(input))
    calls.push(url.searchParams.get('type')!)
    const out = respond(url.searchParams.get('type')!)
    return out instanceof Response ? out : new Response(JSON.stringify(out), { status: 200 })
  }) as unknown as typeof fetch
  return new NinjaClient({ store, userAgent: () => 'test', fetchImpl })
}

describe('resolveEnvironmentData', () => {
  it('turns a source with an unexpected body into an error and keeps the others', async () => {
    const client = clientWith((type) => (type === 'Verisium' ? { surprise: true } : exchangeFixture(type)))
    const res = await resolveEnvironmentData(client, expedition, 'Test League', false)
    expect(res.errors).toHaveLength(1)
    expect(res.errors[0].source).toBe('exchange:Verisium')
    expect(res.errors[0].message).toMatch(/Unexpected response shape/)
    expect(res.rows.some((r) => r.name === 'Perfect Flux')).toBe(true)
    expect(res.rows.some((r) => r.sourceType === 'Verisium')).toBe(false)
    expect(res.fetchedAt).toBeTypeOf('string')
    // the bad body was not cached: only the 4 good URLs are stored
    expect(store.entries.size).toBe(4)
  })

  it('reports fetchedAt = null when every source fails', async () => {
    const client = clientWith(() => new Response('', { status: 503 }))
    const res = await resolveEnvironmentData(client, expedition, 'Test League', false)
    expect(res.fetchedAt).toBeNull()
    expect(res.rows).toEqual([])
    expect(res.errors).toHaveLength(5)
  })
})

describe('fetchSources / buildResolved', () => {
  it('dedupes sources and keeps per-source errors, stale flags and the oldest fetchedAt', async () => {
    const client = clientWith((type) => (type === 'Verisium' ? new Response('', { status: 503 }) : exchangeFixture(type)))
    const sources = [...expedition.sources, expedition.sources[0]]
    const data = await fetchSources(client, 'Test League', sources, false)
    expect(Object.keys(data).sort()).toEqual([
      'exchange:Expedition',
      'exchange:Fragments',
      'exchange:Ritual',
      'exchange:Runes',
      'exchange:Verisium'
    ])
    expect(calls.filter((t) => t === 'Expedition')).toHaveLength(1)
    expect(data['exchange:Verisium'].body).toBeUndefined()
    expect(data['exchange:Verisium'].error).toMatch(/HTTP 503/)
    const res = buildResolved(expedition, 'Test League', data)
    expect(res.errors.map((e) => e.source)).toEqual(['exchange:Verisium'])
    expect(res.fetchedAt).toBeTypeOf('string')
  })

  it('buildResolved equals resolveEnvironmentData, and a transform is applied to each body', async () => {
    const client = clientWith((type) => exchangeFixture(type))
    const direct = await resolveEnvironmentData(client, expedition, 'Test League', false)
    const kinds: string[] = []
    store = new MemoryCacheStore() // a transform only applies to bodies fetched (not already cached)
    const projected = await fetchSources(clientWith((type) => exchangeFixture(type)), 'Test League', expedition.sources, false, (kind, body) => {
      kinds.push(kind)
      return body
    })
    expect(kinds).toHaveLength(5)
    // (fetchedAt differs: the two clients fetched at different moments)
    expect({ ...buildResolved(expedition, 'Test League', projected), fetchedAt: null }).toEqual({ ...direct, fetchedAt: null })
  })
})

describe('loadEnvironments', () => {
  const file = () => join(dir, 'environments.json')

  it('returns built-ins and no warnings without a file', () => {
    expect(loadEnvironments(file())).toEqual({ environments: BUILTIN_ENVIRONMENTS, warnings: [] })
  })

  it('reads a file with a BOM and trailing commas', async () => {
    const text =
      String.fromCharCode(0xfeff) +
      '[ { "id": "mine", "name": "Mine", "sources": [ { "kind": "exchange", "type": "Breach", }, ], }, ]'
    await writeFile(file(), text, 'utf8')
    const res = loadEnvironments(file())
    expect(res.warnings).toEqual([])
    expect(res.environments.map((e) => e.id)).toEqual([...builtinIds, 'mine'])
  })

  it('returns parse and validation warnings', async () => {
    await writeFile(
      file(),
      JSON.stringify([
        { id: 'bad', name: 'Bad', sources: [{ kind: 'exchange', type: 'Nope' }] },
        { id: 'dup', name: 'A', sources: [{ kind: 'exchange', type: 'Breach' }] },
        { id: 'dup', name: 'B', sources: [{ kind: 'exchange', type: 'Breach' }] }
      ])
    )
    const res = loadEnvironments(file())
    expect(res.warnings).toHaveLength(2)
    expect(res.environments.map((e) => e.name)).toEqual([...BUILTIN_ENVIRONMENTS.map((e) => e.name), 'A'])

    await writeFile(file(), '{ broken')
    expect(loadEnvironments(file()).warnings).toHaveLength(1)
  })

  it('creates the commented template once, and it loads cleanly', () => {
    ensureEnvironmentsFile(file())
    const res = loadEnvironments(file())
    expect(res).toEqual({ environments: BUILTIN_ENVIRONMENTS, warnings: [] })
  })

  it('reads the template text (creating the file) and saves edited text as-is', async () => {
    const text = readEnvironmentsText(file())
    expect(text).toContain('poe2-econ custom environments')
    const edited = '[ { "id": "mine", "name": "Mine", "sources": [ { "kind": "exchange", "type": "Breach", }, ], }, ]'
    const res = saveEnvironmentsText(file(), edited)
    expect(res.warnings).toEqual([])
    expect(res.environments.map((e) => e.id)).toEqual([...builtinIds, 'mine'])
    expect(readEnvironmentsText(file())).toBe(edited)
    // invalid text is still saved, with warnings
    expect(saveEnvironmentsText(file(), '{ broken').warnings).toHaveLength(1)
    expect(readEnvironmentsText(file())).toBe('{ broken')
  })
})
