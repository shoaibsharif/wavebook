import { exports as workerExports } from 'cloudflare:workers'
import start from '@tanstack/react-start/server-entry'
export { WorkspaceObject } from './server/workspace'
declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof import('./server')
      durableNamespaces: 'WorkspaceObject'
    }
  }
}
export interface Env {
  WORKSPACE_ID: string
  BETTER_AUTH_SECRET: string
  WAVEBOOK_ORIGIN: string
  WAVEBOOK_SETUP_KEY?: string
  WAVEBOOK_TIMEZONE?: string
}
export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url)
    const api = url.pathname.startsWith('/api/') || url.pathname.startsWith('/.well-known/')
    if (
      api &&
      (url.origin !== env.WAVEBOOK_ORIGIN || !env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32)
    ) {
      return Response.json(
        { error: 'Set WAVEBOOK_ORIGIN to the exact application origin and configure the auth secret.' },
        { status: 503 },
      )
    }
    const response = api
      ? await workerExports.WorkspaceObject.getByName(env.WORKSPACE_ID).fetch(request)
      : await start.fetch(request)
    const reply = new Response(response.body, response)
    reply.headers.set('Referrer-Policy', 'no-referrer')
    reply.headers.set('X-Content-Type-Options', 'nosniff')
    reply.headers.set('X-Frame-Options', 'DENY')
    reply.headers.set('Cache-Control', 'private, no-store')
    return reply
  },
}
