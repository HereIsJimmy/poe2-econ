import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { reactive } from 'vue'
import { DEFAULT_SETTINGS } from '@shared/settings'
import type { Settings } from '@shared/types'
import {
  applyViewToAll,
  hasEnvironmentView,
  setEnvironmentView,
  viewDiffersFromAll,
  viewSettingsFor
} from '@shared/viewSettings'
import { SettingsStore } from '../src/main/settings'

const base: Settings = { ...DEFAULT_SETTINGS, environmentViews: {} }
const defaults = { displayCurrency: 'exalted', lootThreshold: 10, lootCurrency: 'exalted' } as const

describe('viewSettingsFor', () => {
  it('returns the defaults when the environment has no override, or when none is selected', () => {
    expect(viewSettingsFor(base, 'expedition')).toEqual(defaults)
    expect(viewSettingsFor(base, null)).toEqual(defaults)
    expect(hasEnvironmentView(base, 'expedition')).toBe(false)
  })

  it('overlays only the fields the override names', () => {
    const s: Settings = { ...base, environmentViews: { abyssal: { lootThreshold: 50 } } }
    expect(viewSettingsFor(s, 'abyssal')).toEqual({ ...defaults, lootThreshold: 50 })
    expect(viewSettingsFor(s, 'currency')).toEqual(defaults)
    expect(hasEnvironmentView(s, 'abyssal')).toBe(true)
  })

  it('ignores inherited properties of the overrides map', () => {
    expect(viewSettingsFor(base, 'toString')).toEqual(defaults)
    expect(hasEnvironmentView(base, 'constructor')).toBe(false)
  })
})

describe('setEnvironmentView', () => {
  it('stores only the fields that differ from the defaults and never changes the defaults', () => {
    const patch = setEnvironmentView(base, 'expedition', { displayCurrency: 'divine', lootThreshold: 10 })
    expect(patch).toEqual({ environmentViews: { expedition: { displayCurrency: 'divine' } } })
  })

  it('merges with the existing override and keeps the other environments', () => {
    const s: Settings = {
      ...base,
      environmentViews: { expedition: { displayCurrency: 'divine' }, currency: { lootThreshold: 1000 } }
    }
    expect(setEnvironmentView(s, 'expedition', { lootCurrency: 'chaos' })).toEqual({
      environmentViews: {
        currency: { lootThreshold: 1000 },
        expedition: { displayCurrency: 'divine', lootCurrency: 'chaos' }
      }
    })
  })

  it('returns plain data even from reactive settings (Electron IPC structured-clones the patch)', () => {
    // Regression: the kept overrides used to be passed through as Vue proxies, so customizing a second environment
    // failed on desktop with "could not be cloned".
    const s = reactive<Settings>({ ...base, environmentViews: { expedition: { displayCurrency: 'divine' } } })
    const patch = setEnvironmentView(s, 'abyssal', { lootThreshold: 50 })
    expect(() => structuredClone(patch)).not.toThrow()
    expect(structuredClone(patch)).toEqual({
      environmentViews: { expedition: { displayCurrency: 'divine' }, abyssal: { lootThreshold: 50 } }
    })
    expect(() => structuredClone(applyViewToAll(s, viewSettingsFor(s, 'expedition')))).not.toThrow()
  })

  it('drops an environment whose override matches the defaults again', () => {
    const s: Settings = { ...base, environmentViews: { expedition: { displayCurrency: 'divine' }, abyssal: { lootThreshold: 2 } } }
    expect(setEnvironmentView(s, 'expedition', { displayCurrency: 'exalted' })).toEqual({
      environmentViews: { abyssal: { lootThreshold: 2 } }
    })
  })
})

describe('Set to All environments', () => {
  it('makes the current view the default and clears every override', () => {
    const s: Settings = { ...base, environmentViews: { expedition: { displayCurrency: 'divine', lootThreshold: 1 }, currency: { lootThreshold: 500 } } }
    const view = viewSettingsFor(s, 'expedition')
    const patch = applyViewToAll(s, view)
    expect(patch).toEqual({ displayCurrency: 'divine', lootThreshold: 1, lootCurrency: 'exalted', environmentViews: {} })
    const after: Settings = { ...s, ...patch }
    for (const id of ['expedition', 'currency', 'a-user-environment']) expect(viewSettingsFor(after, id)).toEqual(view)
  })

  it('says whether it would change anything', () => {
    expect(viewDiffersFromAll(base, viewSettingsFor(base, 'expedition'))).toBe(false)
    const custom: Settings = { ...base, environmentViews: { abyssal: { lootThreshold: 2 } } }
    // another environment still differs, even when the current one uses the defaults
    expect(viewDiffersFromAll(custom, viewSettingsFor(custom, 'expedition'))).toBe(true)
    expect(viewDiffersFromAll(base, { ...defaults, lootCurrency: 'divine' })).toBe(true)
  })

  it('ignores overrides of environments that no longer exist', () => {
    const stale: Settings = { ...base, environmentViews: { 'deleted-user-env': { lootThreshold: 2 } } }
    const view = viewSettingsFor(stale, 'expedition')
    expect(viewDiffersFromAll(stale, view, ['expedition', 'currency'])).toBe(false)
    expect(viewDiffersFromAll(stale, view, ['expedition', 'deleted-user-env'])).toBe(true)
    expect(viewDiffersFromAll(stale, view)).toBe(true) // without the list every override counts
  })
})

describe('desktop settings file', () => {
  let dir = ''
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = ''
  })

  it('loads an old settings.json without environmentViews and uses its values as the defaults', () => {
    dir = mkdtempSync(join(tmpdir(), 'poe2econ-settings-'))
    const file = join(dir, 'settings.json')
    writeFileSync(file, JSON.stringify({ displayCurrency: 'divine', lootThreshold: 2, lootCurrency: 'divine' }))
    const s = new SettingsStore(file).get()
    expect(s).toEqual({ ...DEFAULT_SETTINGS, displayCurrency: 'divine', lootThreshold: 2, lootCurrency: 'divine', environmentViews: {} })
    expect(viewSettingsFor(s, 'currency')).toEqual({ displayCurrency: 'divine', lootThreshold: 2, lootCurrency: 'divine' })
  })

  it('loads displayMode as normal when it is missing or invalid, keeping the other valid values', () => {
    dir = mkdtempSync(join(tmpdir(), 'poe2econ-settings-'))
    const file = join(dir, 'settings.json')
    writeFileSync(file, JSON.stringify({ lootThreshold: 3 }))
    expect(new SettingsStore(file).get().displayMode).toBe('normal')

    writeFileSync(file, JSON.stringify({ displayMode: 'tiny', lootThreshold: 3, displayCurrency: 'divine' }))
    expect(new SettingsStore(file).get()).toEqual({ ...DEFAULT_SETTINGS, lootThreshold: 3, displayCurrency: 'divine' })

    writeFileSync(file, JSON.stringify({ displayMode: 'compact' }))
    expect(new SettingsStore(file).get().displayMode).toBe('compact')
  })

  it('persists displayMode across store instances', () => {
    dir = mkdtempSync(join(tmpdir(), 'poe2econ-settings-'))
    const file = join(dir, 'settings.json')
    new SettingsStore(file).update({ displayMode: 'compact' })
    expect(new SettingsStore(file).get().displayMode).toBe('compact')
  })

  it('persists customEnvironments and categoryOrder across store instances', () => {
    dir = mkdtempSync(join(tmpdir(), 'poe2econ-settings-'))
    const file = join(dir, 'settings.json')
    const custom = [
      { id: 'env-mine-ab12', name: 'Mine', description: 'd', items: ['currency:Currency', 'abyssal:Abyss'] },
      { id: 'env-other', name: 'Other', icon: 'https://assets.poe.ninja/poe2/items/stackablecurrency/preservedjawbone.webp', items: ['expedition:Runes'] }
    ]
    const store = new SettingsStore(file)
    expect(store.get()).toMatchObject({ customEnvironments: [], categoryOrder: [] })
    store.update({ customEnvironments: custom, categoryOrder: ['env-other', 'currency'] })

    const reloaded = new SettingsStore(file).get()
    expect(reloaded.customEnvironments).toEqual(custom)
    expect(reloaded.categoryOrder).toEqual(['env-other', 'currency'])
  })

  it('rejects an invalid customEnvironments patch without touching the saved ones, and drops bad saved entries', () => {
    dir = mkdtempSync(join(tmpdir(), 'poe2econ-settings-'))
    const file = join(dir, 'settings.json')
    const store = new SettingsStore(file)
    store.update({ customEnvironments: [{ id: 'env-a', name: 'A', items: ['currency:Currency'] }] })
    expect(() => store.update({ customEnvironments: [{ id: 'env-b', name: 'B', items: ['nope'] }] })).toThrow(/Invalid settings/)
    expect(() => store.update({ categoryOrder: ['x', 'x'] })).toThrow(/categoryOrder/)
    expect(new SettingsStore(file).get().customEnvironments.map((c) => c.id)).toEqual(['env-a'])

    writeFileSync(
      file,
      JSON.stringify({
        categoryOrder: ['a', 5, 'a', 'b'],
        customEnvironments: [{ id: 'env-ok', name: 'Ok', items: ['currency:Currency', 'gone:Type'] }, { id: 'nope', name: 'x', items: [] }]
      })
    )
    const loaded = new SettingsStore(file).get()
    expect(loaded.categoryOrder).toEqual(['a', 'b'])
    // an item type this build does not know is kept: it must not be lost the next time the settings are saved
    expect(loaded.customEnvironments).toEqual([{ id: 'env-ok', name: 'Ok', items: ['currency:Currency', 'gone:Type'] }])
  })

  it('keeps the valid overrides when one saved override is invalid', () => {
    dir = mkdtempSync(join(tmpdir(), 'poe2econ-settings-'))
    const file = join(dir, 'settings.json')
    writeFileSync(
      file,
      JSON.stringify({
        lootThreshold: 5,
        environmentViews: { expedition: { displayCurrency: 'divine' }, broken: { lootThreshold: -1 }, other: { renamed: 1 } }
      })
    )
    const s = new SettingsStore(file).get()
    expect(s.lootThreshold).toBe(5)
    expect(s.environmentViews).toEqual({ expedition: { displayCurrency: 'divine' } })
  })

  it('persists per-environment views and Set to All across reloads', () => {
    dir = mkdtempSync(join(tmpdir(), 'poe2econ-settings-'))
    const file = join(dir, 'settings.json')
    const store = new SettingsStore(file)
    store.update(setEnvironmentView(store.get(), 'abyssal', { lootThreshold: 50 }))

    const reloaded = new SettingsStore(file).get()
    expect(reloaded.environmentViews).toEqual({ abyssal: { lootThreshold: 50 } })
    expect(viewSettingsFor(reloaded, 'abyssal').lootThreshold).toBe(50)
    expect(viewSettingsFor(reloaded, 'expedition').lootThreshold).toBe(10)

    store.update(applyViewToAll(reloaded, viewSettingsFor(reloaded, 'abyssal')))
    const all = new SettingsStore(file).get()
    expect(all.environmentViews).toEqual({})
    expect(viewSettingsFor(all, 'expedition').lootThreshold).toBe(50)
  })
})
