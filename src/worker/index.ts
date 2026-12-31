import { routeRequest } from './router'

export { NinjaProxy } from './ninjaProxy'

export default {
  async fetch(request, env): Promise<Response> {
    return routeRequest(request, {
      proxy: () => env.NINJA_PROXY.get(env.NINJA_PROXY.idFromName('global')),
      icons: env.ICONS,
      assets: env.ASSETS
    })
  }
} satisfies ExportedHandler<Env>
