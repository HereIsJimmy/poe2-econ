import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { BUILTIN_ENVIRONMENTS, ENVIRONMENTS_FILE_TEMPLATE, environmentsFromText } from '@shared/environments'
import type { EnvironmentsResult } from '@shared/types'

/** Built-ins plus the optional user file; invalid user entries are skipped (console warning + returned warnings). */
export function loadEnvironments(userFile: string): EnvironmentsResult {
  if (!existsSync(userFile)) return { environments: BUILTIN_ENVIRONMENTS, warnings: [] }
  let text: string
  try {
    text = readFileSync(userFile, 'utf8')
  } catch (e) {
    const warning = `cannot read ${userFile}: ${(e as Error).message}`
    console.warn(`[environments] ${warning}`)
    return { environments: BUILTIN_ENVIRONMENTS, warnings: [warning] }
  }
  const res = environmentsFromText(text)
  for (const w of res.warnings) console.warn(`[environments] ${w}`)
  return res
}

/** Creates the user file with a commented example when it is missing. */
export function ensureEnvironmentsFile(userFile: string): void {
  if (existsSync(userFile)) return
  mkdirSync(dirname(userFile), { recursive: true })
  writeFileSync(userFile, ENVIRONMENTS_FILE_TEMPLATE, 'utf8')
}

/** The file's text for the in-app editor (BOM dropped); creates the commented template when it is missing. */
export function readEnvironmentsText(userFile: string): string {
  ensureEnvironmentsFile(userFile)
  const text = readFileSync(userFile, 'utf8')
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/** Writes `text` as-is (atomically) and returns the reloaded environments. Throws if the file cannot be written. */
export function saveEnvironmentsText(userFile: string, text: string): EnvironmentsResult {
  mkdirSync(dirname(userFile), { recursive: true })
  const tmp = `${userFile}.tmp`
  writeFileSync(tmp, text, 'utf8')
  renameSync(tmp, userFile)
  return loadEnvironments(userFile)
}
