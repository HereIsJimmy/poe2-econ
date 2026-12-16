import { BUILTIN_ENVIRONMENTS, ENVIRONMENTS_FILE_TEMPLATE, environmentsFromText } from '@shared/environments'
import type { Api } from '@shared/ipc'
import { environmentLimitErrors } from '@shared/limits'
import { DEFAULT_SETTINGS, validateSettingsPatch } from '@shared/settings'
import type { EnvironmentsResult, LeaguesResult, ResolvedEnvironment, ResolveRequest, Settings } from '@shared/types'
import type { WebResolveBody } from '@shared/webApi'

export const SETTINGS_KEY = 'poe2-econ:settings'
export const ENVIRONMENTS_KEY = 'poe2-econ:environments'

/** The part of `localStorage` the adapter needs (also lets tests inject a fake). */
export interface WebStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export interface WebApiDeps {
  /** Defaults to `localStorage` (or an in-memory store when it is unavailable). */
  storage?: WebStorage
  fetchImpl?: typeof fetch
  /** Prefix of the API paths; empty = same origin. */
  baseUrl?: string
  /** Gives up on a request after this long (default 30 s). */
  timeoutMs?: number
}

export const REQUEST_TIMEOUT_MS = 30_000

function defaultStorage(): WebStorage {
  try {
    const ls = (globalThis as { localStorage?: WebStorage }).localStorage
    if (ls) return ls
  } catch {
    /* blocked by the browser: fall back to memory */
  }
  const mem = new Map<string, string>()
  return { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v) }
}

/** Turns a failed response into a readable message using the Worker's `{ error, messages? }` body when present. */
async function describeFailure(res: Response): Promise<string> {
  let detail = ''
  try {
    const body = (await res.json()) as { error?: unknown; messages?: unknown }
    if (typeof body.error === 'string') detail = body.error
    if (Array.isArray(body.messages) && body.messages.length)
      detail += `: ${body.messages.filter((m) => typeof m === 'string').join('; ')}`
  } catch {
    /* not JSON (proxy or CDN error page) */
  }
  return detail || `Request failed (HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''})`
}

export function createWebApi(deps: WebApiDeps = {}): Api {
  const storage = deps.storage ?? defaultStorage()
  const fetchImpl = deps.fetchImpl ?? ((...args) => fetch(...args))
  const base = deps.baseUrl ?? ''
  const timeoutMs = deps.timeoutMs ?? REQUEST_TIMEOUT_MS

  const read = (key: string): string | null => {
    try {
      return storage.getItem(key)
    } catch {
      return null
    }
  }

  async function call<T>(path: string, init?: RequestInit): Promise<T> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      let res: Response
      try {
        res = await fetchImpl(`${base}${path}`, { ...init, signal: controller.signal })
      } catch (e) {
        if (controller.signal.aborted) throw new Error(`The server did not respond within ${Math.round(timeoutMs / 1000)} s`)
        throw new Error(`Could not reach the server: ${e instanceof Error ? e.message : String(e)}`)
      }
      if (!res.ok) throw new Error(await describeFailure(res))
      try {
        // The body is read inside the timeout window too.
        return (await res.json()) as T
      } catch {
        if (controller.signal.aborted) throw new Error(`The server did not respond within ${Math.round(timeoutMs / 1000)} s`)
        throw new Error('The server sent an unreadable response')
      }
    } finally {
      clearTimeout(timer)
    }
  }

  let settings: Settings = loadSettings()

  function loadSettings(): Settings {
    const raw = read(SETTINGS_KEY)
    if (!raw) return { ...DEFAULT_SETTINGS }
    try {
      return { ...DEFAULT_SETTINGS, ...validateSettingsPatch(JSON.parse(raw)).valid }
    } catch {
      return { ...DEFAULT_SETTINGS }
    }
  }

  const loadEnvironments = (): EnvironmentsResult => {
    const text = read(ENVIRONMENTS_KEY)
    // The server's limits are applied here too, so the editor shows them up front instead of at selection time.
    return text === null
      ? { environments: BUILTIN_ENVIRONMENTS, warnings: [] }
      : environmentsFromText(text, BUILTIN_ENVIRONMENTS, environmentLimitErrors)
  }

  return {
    platform: 'web',

    getLeagues: () => call<LeaguesResult>('/api/leagues'),

    async getSettings() {
      return { ...settings }
    },

    async updateSettings(patch) {
      const { valid, errors } = validateSettingsPatch(patch)
      if (errors.length) throw new Error(`Invalid settings: ${errors.join('; ')}`)
      settings = { ...settings, ...valid }
      try {
        storage.setItem(SETTINGS_KEY, JSON.stringify(settings))
      } catch (e) {
        console.warn(`[settings] could not persist: ${(e as Error).message}`)
      }
      return { ...settings }
    },

    async listEnvironments() {
      return loadEnvironments()
    },

    async readEnvironmentsText() {
      return read(ENVIRONMENTS_KEY) ?? ENVIRONMENTS_FILE_TEMPLATE
    },

    async saveEnvironmentsText(text) {
      try {
        storage.setItem(ENVIRONMENTS_KEY, text)
      } catch (e) {
        throw new Error(`Could not save in this browser: ${(e as Error).message}`)
      }
      return loadEnvironments()
    },

    async resolveEnvironment(req: ResolveRequest): Promise<ResolvedEnvironment> {
      const environment = loadEnvironments().environments.find((e) => e.id === req.envId)
      if (!environment) throw new Error(`Unknown environment "${req.envId}"`)
      const body: WebResolveBody = { league: req.league, environment, force: req.force }
      return call<ResolvedEnvironment>('/api/resolve', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      })
    },

    async openEnvironmentsFile() {
      throw new Error('Opening an external editor is only available in the desktop app')
    },

    notifyRendered() {
      /* only used by the Electron smoke-screenshot mode */
    }
  }
}
