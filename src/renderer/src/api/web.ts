import { environmentFromItems } from '@shared/customEnvironments'
import { BUILTIN_ENVIRONMENTS } from '@shared/environments'
import type { Api } from '@shared/ipc'
import { DEFAULT_SETTINGS, validateSettingsPatch } from '@shared/settings'
import type { LeaguesResult, ResolvedEnvironment, ResolveRequest, Settings } from '@shared/types'
import type { WebResolveBody } from '@shared/webApi'

const NOT_ON_THE_WEB = 'Editing categories is not available in the web version (use the desktop app)'

export const SETTINGS_KEY = 'poe2-econ:settings'

/** The part of `localStorage` the adapter needs (also lets tests inject a fake). */
export interface WebStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/** The part of `window` the adapter listens to (the `storage` event other tabs fire); tests inject a fake. */
export interface StorageEvents {
  addEventListener(type: 'storage', listener: (e: { key: string | null; newValue: string | null }) => void): void
}

export interface WebApiDeps {
  /** Defaults to `localStorage` (or an in-memory store when it is unavailable). */
  storage?: WebStorage
  /** Where `storage` events come from; defaults to `window` when there is one. */
  events?: StorageEvents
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

  /** Saved settings, validated leniently (one bad entry never wipes the rest); null when `raw` is not usable JSON. */
  function parseSettings(raw: string): Settings | null {
    try {
      return { ...DEFAULT_SETTINGS, ...validateSettingsPatch(JSON.parse(raw), { lenient: true }).valid }
    } catch {
      return null
    }
  }

  const stored = read(SETTINGS_KEY)
  let settings: Settings = (stored ? parseSettings(stored) : null) ?? { ...DEFAULT_SETTINGS }

  // Another tab saved: take its settings over (no store notification; the next update merges onto them anyway).
  const events: StorageEvents | undefined =
    deps.events ?? (typeof (globalThis as { addEventListener?: unknown }).addEventListener === 'function' ? (globalThis as unknown as StorageEvents) : undefined)
  events?.addEventListener('storage', (e) => {
    if (e.key !== SETTINGS_KEY) return
    settings = (e.newValue ? parseSettings(e.newValue) : null) ?? { ...DEFAULT_SETTINGS }
  })

  return {
    platform: 'web',

    getLeagues: () => call<LeaguesResult>('/api/leagues'),

    async getSettings() {
      return { ...settings }
    },

    async updateSettings(patch) {
      const { valid, errors } = validateSettingsPatch(patch)
      if (errors.length) throw new Error(`Invalid settings: ${errors.join('; ')}`)
      // Another tab may have saved since this one last did: merge onto what is stored now, not onto a stale copy.
      const latest = read(SETTINGS_KEY)
      if (latest) settings = parseSettings(latest) ?? settings
      settings = { ...settings, ...valid }
      try {
        storage.setItem(SETTINGS_KEY, JSON.stringify(settings))
      } catch (e) {
        console.warn(`[settings] could not persist: ${(e as Error).message}`)
      }
      return { ...settings }
    },

    // The web version lists the built-in environments only: no environments.json editor. Environments the user makes
    // in the form live in the settings (`customEnvironments`, localStorage) and are added by the store.
    async listEnvironments() {
      return { environments: BUILTIN_ENVIRONMENTS, warnings: [] }
    },

    async readEnvironmentsText() {
      throw new Error(NOT_ON_THE_WEB)
    },

    async saveEnvironmentsText() {
      throw new Error(NOT_ON_THE_WEB)
    },

    async resolveEnvironment(req: ResolveRequest): Promise<ResolvedEnvironment> {
      if (req.items !== undefined) {
        // A user-made environment: the same check the server makes, so a bad request fails without a round trip.
        const r = environmentFromItems(req.envId, req.items)
        if (!r.env) throw new Error(`Invalid environment: ${r.error}`)
      } else if (!BUILTIN_ENVIRONMENTS.some((e) => e.id === req.envId)) {
        throw new Error(`Unknown category "${req.envId}"`)
      }
      const body: WebResolveBody = { league: req.league, envId: req.envId, force: req.force }
      if (req.items !== undefined) body.items = [...req.items]
      return call<ResolvedEnvironment>('/api/resolve', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      })
    },

    async openEnvironmentsFile() {
      throw new Error(NOT_ON_THE_WEB)
    },

    notifyRendered() {
      /* only used by the Electron smoke-screenshot mode */
    },

    // The link panel is a desktop feature: on the web, Wiki / PoE2DB stay plain links that open a new tab.
    hasLinkPanel: false,
    openLinkPanel() {},
    closeLinkPanel() {},
    setLinkPanelBounds() {},
    linkPanelBack() {},
    linkPanelOpenExternal() {},
    onLinkPanelState: () => () => {},
    onLinkPanelSmokeOpen: () => () => {}
  }
}
