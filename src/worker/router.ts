import { handleApi, type ProxyLike } from './api'
import { handleIcons, type IconBucket } from './icons'

/** What the Worker's routing needs (injected so it is testable without workerd). */
export interface RouteDeps {
  /** The poe.ninja proxy Durable Object stub; only asked for on /api requests. */
  proxy: () => ProxyLike
  icons: IconBucket
  assets: { fetch(request: Request): Promise<Response> }
}

export async function routeRequest(request: Request, deps: RouteDeps): Promise<Response> {
  const { pathname } = new URL(request.url)
  if (pathname === '/api' || pathname.startsWith('/api/')) return handleApi(request, deps.proxy())
  if (pathname.startsWith('/icons/')) return handleIcons(request, deps.icons)
  // Normally unreachable (run_worker_first only routes /api/* and /icons/*), but keeps the Worker correct on its own.
  return deps.assets.fetch(request)
}
