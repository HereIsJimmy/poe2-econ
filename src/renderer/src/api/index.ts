import type { Api } from '@shared/ipc'
import { createWebApi } from './web'

/** `window.api` (preload) on Electron, the HTTP/localStorage implementation in a plain browser. */
export const api: Api = typeof window !== 'undefined' && window.api ? window.api : createWebApi()
