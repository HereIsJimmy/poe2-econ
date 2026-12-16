import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  BUILTIN_ENVIRONMENTS,
  ENVIRONMENTS_FILE_TEMPLATE,
  mergeEnvironments,
  parseUserEnvironments
} from '@shared/environments'
import type { EnvironmentsResult } from '@shared/types'

/** Built-ins plus the optional user file; invalid user entries are skipped (console warning + returned warnings). */
export function loadEnvironments(userFile: string): EnvironmentsResult {
  const warnings: string[] = []
  const warn = (m: string): void => {
    console.warn(`[environments] ${m}`)
    warnings.push(m)
  }
  if (!existsSync(userFile)) return { environments: BUILTIN_ENVIRONMENTS, warnings }
  let text: string
  try {
    text = readFileSync(userFile, 'utf8')
  } catch (e) {
    warn(`cannot read ${userFile}: ${(e as Error).message}`)
    return { environments: BUILTIN_ENVIRONMENTS, warnings }
  }
  const user = parseUserEnvironments(text, warn)
  return { environments: mergeEnvironments(BUILTIN_ENVIRONMENTS, user), warnings }
}

/** Creates the user file with a commented example when it is missing. */
export function ensureEnvironmentsFile(userFile: string): void {
  if (existsSync(userFile)) return
  mkdirSync(dirname(userFile), { recursive: true })
  writeFileSync(userFile, ENVIRONMENTS_FILE_TEMPLATE, 'utf8')
}
