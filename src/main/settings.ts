import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { DEFAULT_SETTINGS, validateSettingsPatch } from '@shared/settings'
import type { Settings } from '@shared/types'

/** Settings persisted as JSON at `file` (<userData>/settings.json). */
export class SettingsStore {
  private current: Settings

  constructor(private readonly file: string) {
    this.current = { ...DEFAULT_SETTINGS }
    try {
      const { valid } = validateSettingsPatch(JSON.parse(readFileSync(file, 'utf8')), { lenient: true })
      this.current = { ...DEFAULT_SETTINGS, ...valid }
    } catch {
      /* missing or corrupt file: defaults */
    }
  }

  get(): Settings {
    return { ...this.current }
  }

  /** Throws when the patch contains invalid values (nothing is applied in that case). */
  update(patch: unknown): Settings {
    const { valid, errors } = validateSettingsPatch(patch)
    if (errors.length) throw new Error(`Invalid settings: ${errors.join('; ')}`)
    this.current = { ...this.current, ...valid }
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      const tmp = `${this.file}.tmp`
      writeFileSync(tmp, JSON.stringify(this.current, null, 2))
      renameSync(tmp, this.file)
    } catch (e) {
      console.warn(`[settings] could not persist: ${(e as Error).message}`)
    }
    return this.get()
  }
}
