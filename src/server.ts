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
  WAVEBOOK_RECOVERY?: string
  WAVEBOOK_TIMEZONE?: string
}
export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url)
    const api = url.pathname.startsWith('/api/') || url.pathname.startsWith('/.well-known/')
    if (api && !env.WAVEBOOK_ORIGIN) {
      return Response.json(
        {
          error: `Set WAVEBOOK_ORIGIN to ${url.origin}, plus BETTER_AUTH_SECRET and WAVEBOOK_SETUP_KEY, in Cloudflare Worker Settings -> Variables and Secrets.`,
        },
        { status: 503 },
      )
    }
    if (api && url.origin !== env.WAVEBOOK_ORIGIN) {
      return Response.json(
        { error: 'Open WaveBook at the address configured in WAVEBOOK_ORIGIN, including the port.' },
        { status: 503 },
      )
    }
    if (api && (!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32)) {
      return Response.json({ error: 'Set BETTER_AUTH_SECRET to at least 32 characters.' }, { status: 503 })
    }
    // Canonicalize local page visits before the app requests a session. API requests stay origin-bound.
    if (!api && request.method === 'GET' && url.hostname === 'localhost') {
      url.hostname = '127.0.0.1'
      if (url.origin === env.WAVEBOOK_ORIGIN) {
        return new Response(null, {
          status: 302,
          headers: { Location: url.href, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
        })
      }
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
