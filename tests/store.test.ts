import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { BUILTIN_ENVIRONMENTS } from '@shared/environments'
import { DEFAULT_SETTINGS, validateSettingsPatch } from '@shared/settings'
import type { Environment, ResolveRequest, ResolvedEnvironment, Settings } from '@shared/types'

// The store talks to `api` only: a fake one with in-memory settings stands in for the desktop / web adapters.
const fake = vi.hoisted(() => ({
  settings: null as unknown as Settings,
  resolves: [] as ResolveRequest[],
  saves: 0,
  extra: [] as Environment[] // environments.json entries (desktop)
}))

vi.mock('../src/renderer/src/api', () => ({
  api: {
    platform: 'web',
    hasLinkPanel: false,
    getSettings: async () => ({ ...fake.settings }),
    // like the real adapters: a patch is validated, merged and returned (after a tick, so calls can overlap)
    updateSettings: async (patch: Partial<Settings>) => {
      await new Promise((r) => setTimeout(r, 1))
      const { valid, errors } = validateSettingsPatch(patch)
      if (errors.length) throw new Error(`Invalid settings: ${errors.join('; ')}`)
      fake.saves++
      fake.settings = { ...fake.settings, ...valid }
      return { ...fake.settings }
    },
    listEnvironments: async () => ({ environments: [...BUILTIN_ENVIRONMENTS, ...fake.extra], warnings: [] }),
    getLeagues: async () => ({ leagues: [{ id: 'Standard', name: 'Standard' }], fetchedAt: '', stale: false }),
    resolveEnvironment: async (req: ResolveRequest): Promise<ResolvedEnvironment> => {
      fake.resolves.push(req)
      return { envId: req.envId, rows: [], errors: [] } as unknown as ResolvedEnvironment
    },
    notifyRendered: () => {},
    onLinkPanelState: () => () => {},
    onLinkPanelSmokeOpen: () => () => {},
    openLinkPanel: () => {},
    closeLinkPanel: () => {}
  }
}))

const { useAppStore } = await import('../src/renderer/src/stores/app')

const BUILTIN_IDS = BUILTIN_ENVIRONMENTS.map((e) => e.id)
const mine = (extra = {}) => ({ id: 'env-mine', name: 'Mine', items: ['currency:Currency'], ...extra })

async function setup(settings: Partial<Settings> = {}, extra: Environment[] = []) {
  fake.settings = { ...DEFAULT_SETTINGS, ...settings }
  fake.resolves = []
  fake.saves = 0
  fake.extra = extra
  setActivePinia(createPinia())
  const store = useAppStore()
  await store.init()
  return store
}

beforeEach(() => vi.useRealTimers())

describe('store: moveCategory', () => {
  it('moves a category to an index of the list shown and saves the whole order', async () => {
    const store = await setup()
    const r = await store.moveCategory(BUILTIN_IDS[0], 2)
    expect(r).toMatchObject({ error: null, moved: true, index: 2, total: BUILTIN_IDS.length })
    expect(store.environments.map((e) => e.id).slice(0, 3)).toEqual([BUILTIN_IDS[1], BUILTIN_IDS[2], BUILTIN_IDS[0]])
    expect(fake.settings.categoryOrder).toEqual(store.environments.map((e) => e.id))
  })

  it('does nothing (and saves nothing) for an unknown id or the place it already has', async () => {
    const store = await setup()
    expect((await store.moveCategory('zzz', 1)).moved).toBe(false)
    expect((await store.moveCategory(BUILTIN_IDS[0], 0)).moved).toBe(false)
    expect((await store.moveCategory(BUILTIN_IDS[0], -1, true)).moved).toBe(false)
    expect(fake.saves).toBe(0)
  })

  it('serializes quick repeated moves: each one is built from the settings the previous one saved', async () => {
    const store = await setup()
    // three Alt+ArrowDown presses before the first save has finished
    const all = await Promise.all([1, 2, 3].map(() => store.moveCategory(BUILTIN_IDS[0], 1, true)))
    expect(all.map((r) => r.index)).toEqual([1, 2, 3])
    expect(store.environments.map((e) => e.id).indexOf(BUILTIN_IDS[0])).toBe(3)
    expect(fake.saves).toBe(3)
  })

  it('leaves ids that are too long for the settings out of the saved order instead of failing', async () => {
    const long = 'x'.repeat(101)
    const store = await setup({}, [{ id: long, name: 'Long', sources: [{ kind: 'exchange', type: 'Currency' }] }])
    const r = await store.moveCategory(BUILTIN_IDS[1], 0)
    expect(r.error).toBeNull()
    expect(r.moved).toBe(true)
    expect(fake.settings.categoryOrder[0]).toBe(BUILTIN_IDS[1])
    expect(fake.settings.categoryOrder).not.toContain(long)
  })
})

describe('store: custom environments', () => {
  it('resolves only the item types this build knows, and shows an error when none is left', async () => {
    const store = await setup({
      customEnvironments: [mine({ items: ['gone:Removed', 'currency:Currency'] }), mine({ id: 'env-gone', name: 'Gone', items: ['gone:Removed'] })]
    })
    await store.selectEnvironment('env-mine')
    expect(fake.resolves.at(-1)).toMatchObject({ envId: 'env-mine', items: ['currency:Currency'] })

    fake.resolves = []
    await store.selectEnvironment('env-gone')
    expect(fake.resolves).toEqual([])
    expect(store.error).toMatch(/None of this environment's item types exist anymore; edit it to pick new ones/)
    expect(store.resolved).toBeNull()
    expect(store.loading).toBe(false)
    // and the next environment clears the error
    await store.selectEnvironment('env-mine')
    expect(store.error).toBeNull()
  })

  it('does not resolve the selected environment again when only its name, description or icon changed', async () => {
    const store = await setup({ customEnvironments: [mine()] })
    await store.selectEnvironment('env-mine')
    fake.resolves = []
    expect(await store.saveCustomEnvironment(mine({ name: 'Renamed', description: 'd' }))).toBeNull()
    await vi.waitFor(() => expect(store.settings.customEnvironments[0].name).toBe('Renamed'))
    expect(fake.resolves).toEqual([])

    expect(await store.saveCustomEnvironment(mine({ items: ['currency:Currency', 'abyssal:Abyss'] }))).toBeNull()
    await vi.waitFor(() => expect(fake.resolves).toHaveLength(1))
    expect(fake.resolves[0].items).toEqual(['currency:Currency', 'abyssal:Abyss'])
  })

  it('drops the order entry and view override of a deleted environment in one save', async () => {
    const store = await setup({ customEnvironments: [mine()], categoryOrder: ['env-mine', 'currency'], environmentViews: { 'env-mine': { lootThreshold: 5 } } })
    fake.saves = 0
    expect(await store.deleteCustomEnvironment('env-mine')).toBeNull()
    expect(fake.saves).toBe(1)
    expect(fake.settings).toMatchObject({ customEnvironments: [], categoryOrder: ['currency'], environmentViews: {} })
  })
})
