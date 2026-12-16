import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BUILTIN_ENVIRONMENTS } from '@shared/environments'
import { NinjaClient } from '../src/main/ninja/client'
import { ensureEnvironmentsFile, loadEnvironments } from '../src/main/environments'
import { resolveEnvironmentData } from '../src/main/resolveService'
import { exchangeFixture } from './helpers'

const expedition = BUILTIN_ENVIRONMENTS[0]
let dir: string
let calls: string[]

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'poe2econ-svc-'))
  calls = []
})
afterEach(() => rm(dir, { recursive: true, force: true }))

function clientWith(respond: (type: string) => unknown | Response): NinjaClient {
  const fetchImpl = (async (input: unknown) => {
    const url = new URL(String(input))
    calls.push(url.searchParams.get('type')!)
    const out = respond(url.searchParams.get('type')!)
    return out instanceof Response ? out : new Response(JSON.stringify(out), { status: 200 })
  }) as unknown as typeof fetch
  return new NinjaClient({ cacheDir: join(dir, 'cache'), userAgent: () => 'test', fetchImpl })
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
    // the bad body was not cached: only the 4 good URLs are on disk
    const { readdirSync } = await import('node:fs')
    expect(readdirSync(join(dir, 'cache'))).toHaveLength(4)
  })

  it('reports fetchedAt = null when every source fails', async () => {
    const client = clientWith(() => new Response('', { status: 503 }))
    const res = await resolveEnvironmentData(client, expedition, 'Test League', false)
    expect(res.fetchedAt).toBeNull()
    expect(res.rows).toEqual([])
    expect(res.errors).toHaveLength(5)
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
    expect(res.environments.map((e) => e.id)).toEqual(['expedition', 'mine'])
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
    expect(res.environments.map((e) => e.name)).toEqual(['Expedition', 'A'])

    await writeFile(file(), '{ broken')
    expect(loadEnvironments(file()).warnings).toHaveLength(1)
  })

  it('creates the commented template once, and it loads cleanly', () => {
    ensureEnvironmentsFile(file())
    const res = loadEnvironments(file())
    expect(res).toEqual({ environments: BUILTIN_ENVIRONMENTS, warnings: [] })
  })
})
