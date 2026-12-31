import { handleApi, type ProxyLike } from './api'

/** What the Worker's routing needs (injected so it is testable without workerd). */
export interface RouteDeps {
  /** The poe.ninja proxy Durable Object stub; only asked for on /api requests. */
  proxy: () => ProxyLike
  assets: { fetch(request: Request): Promise<Response> }
}

export async function routeRequest(request: Request, deps: RouteDeps): Promise<Response> {
  const { pathname } = new URL(request.url)
  if (pathname === '/api' || pathname.startsWith('/api/')) return handleApi(request, deps.proxy())
  // Normally unreachable (run_worker_first only routes /api/*), but keeps the Worker correct on its own.
  return deps.assets.fetch(request)
}
