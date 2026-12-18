import type { Api } from '@shared/ipc'
import { createWebApi } from './web'

/** `window.api` (preload) on Electron, the HTTP/localStorage implementation in a plain browser. */
// (read through globalThis so the file also type-checks where there is no DOM lib, e.g. under the store tests)
export const api: Api = (globalThis as { window?: { api?: Api } }).window?.api ?? createWebApi()
