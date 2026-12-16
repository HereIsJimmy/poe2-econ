import { handleApi } from './api'

export { NinjaProxy } from './ninjaProxy'

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url)
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      const proxy = env.NINJA_PROXY.get(env.NINJA_PROXY.idFromName('global'))
      return handleApi(request, proxy)
    }
    // Normally unreachable (run_worker_first only routes /api/*), but keeps the Worker correct on its own.
    return env.ASSETS.fetch(request)
  }
} satisfies ExportedHandler<Env>
