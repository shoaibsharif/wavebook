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
  RESEND_API_KEY?: string
  WAVEBOOK_EMAIL_FROM?: string
  WAVEBOOK_RESEND_URL?: string
}

const PUBLIC_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/
const MAX_PUBLIC_RESPOND_BYTES = 8_192
const publicReadIpHits = new Map<string, { count: number; resetAt: number }>()
const publicWriteIpHits = new Map<string, { count: number; resetAt: number }>()

function allowPublicIpBucket(
  bucket: Map<string, { count: number; resetAt: number }>,
  limit: number,
  request: Request,
): boolean {
  const now = Date.now()
  if (bucket.size > 500) {
    for (const [key, entry] of bucket) {
      if (entry.resetAt <= now) bucket.delete(key)
    }
  }
  const key = request.headers.get('cf-connecting-ip') || 'local'
  const entry = bucket.get(key)
  if (!entry || entry.resetAt <= now) {
    bucket.set(key, { count: 1, resetAt: now + 60_000 })
    return true
  }
  if (entry.count >= limit) return false
  entry.count++
  return true
}

const allowPublicReadIp = (request: Request) => allowPublicIpBucket(publicReadIpHits, 120, request)
const allowPublicWriteIp = (request: Request) => allowPublicIpBucket(publicWriteIpHits, 30, request)

function isJsonMediaType(header: string | null) {
  return !!header && header.split(';', 1)[0].trim().toLowerCase() === 'application/json'
}

function isPublicSharePath(pathname: string) {
  return (
    pathname.startsWith('/e/') ||
    pathname.startsWith('/i/') ||
    pathname.startsWith('/c/') ||
    pathname.startsWith('/api/shared-estimate/') ||
    pathname.startsWith('/api/shared-invoice/') ||
    pathname.startsWith('/api/portal/')
  )
}

function applyHeaders(response: Response, pathname: string) {
  const reply = new Response(response.body, response)
  reply.headers.set('Referrer-Policy', 'no-referrer')
  reply.headers.set('X-Content-Type-Options', 'nosniff')
  reply.headers.set('X-Frame-Options', 'DENY')
  if (isPublicSharePath(pathname)) {
    reply.headers.set('Cache-Control', 'no-store')
    reply.headers.set('Content-Security-Policy', "frame-ancestors 'none'")
    reply.headers.set('X-Robots-Tag', 'noindex, nofollow')
  } else {
    reply.headers.set('Cache-Control', 'private, no-store')
  }
  return reply
}

async function readBoundedBytes(request: Request, maxBytes: number): Promise<Uint8Array | null> {
  const lenHeader = request.headers.get('content-length')
  if (lenHeader) {
    const parsed = Number(lenHeader)
    if (Number.isFinite(parsed) && parsed > maxBytes) return null
  }
  if (!request.body) return new Uint8Array(0)
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

async function guardPublicRespond(
  request: Request,
  url: URL,
  token: string,
  notFoundMessage: string,
): Promise<{ ok: true; request: Request } | { ok: false; response: Response }> {
  if (!PUBLIC_TOKEN_RE.test(token)) {
    return {
      ok: false,
      response: applyHeaders(Response.json({ error: notFoundMessage }, { status: 404 }), url.pathname),
    }
  }
  if (request.headers.get('origin') !== url.origin || !isJsonMediaType(request.headers.get('content-type'))) {
    return {
      ok: false,
      response: applyHeaders(
        Response.json({ error: 'Invalid origin or content type.' }, { status: 403 }),
        url.pathname,
      ),
    }
  }
  if (!allowPublicWriteIp(request)) {
    return {
      ok: false,
      response: applyHeaders(
        Response.json({ error: 'Too many requests. Please wait a moment and try again.' }, { status: 429 }),
        url.pathname,
      ),
    }
  }
  const bytes = await readBoundedBytes(request, MAX_PUBLIC_RESPOND_BYTES)
  if (bytes === null) {
    return {
      ok: false,
      response: applyHeaders(
        Response.json({ error: 'Request payload is too large.' }, { status: 413 }),
        url.pathname,
      ),
    }
  }
  return {
    ok: true,
    request: new Request(request.url, {
      method: 'POST',
      headers: request.headers,
      body: new Uint8Array(bytes),
    }),
  }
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

    // Worker-side pre-DO guards for public share endpoints (token format, method, size, IP limit).
    let forwarded = request
    if (url.pathname.startsWith('/api/shared-invoice/')) {
      const token = url.pathname.slice('/api/shared-invoice/'.length)
      if (!PUBLIC_TOKEN_RE.test(token)) {
        return applyHeaders(
          Response.json({ error: 'This invoice is no longer available.' }, { status: 404 }),
          url.pathname,
        )
      }
      if (request.method !== 'GET') {
        return applyHeaders(new Response(null, { status: 405, headers: { Allow: 'GET' } }), url.pathname)
      }
      if (!allowPublicReadIp(request)) {
        return applyHeaders(
          Response.json({ error: 'Too many requests. Please wait a moment and try again.' }, { status: 429 }),
          url.pathname,
        )
      }
    } else if (url.pathname.startsWith('/api/shared-estimate/')) {
      const rest = url.pathname.slice('/api/shared-estimate/'.length)
      if (rest.endsWith('/respond')) {
        const token = rest.slice(0, -'/respond'.length)
        if (!PUBLIC_TOKEN_RE.test(token)) {
          return applyHeaders(
            Response.json({ error: 'This estimate is no longer available.' }, { status: 404 }),
            url.pathname,
          )
        }
        if (request.method !== 'POST') {
          return applyHeaders(new Response(null, { status: 405, headers: { Allow: 'POST' } }), url.pathname)
        }
        const guarded = await guardPublicRespond(request, url, token, 'This estimate is no longer available.')
        if (!guarded.ok) return guarded.response
        forwarded = guarded.request
      } else if (PUBLIC_TOKEN_RE.test(rest)) {
        if (request.method !== 'GET') {
          return applyHeaders(new Response(null, { status: 405, headers: { Allow: 'GET' } }), url.pathname)
        }
        if (!allowPublicReadIp(request)) {
          return applyHeaders(
            Response.json(
              { error: 'Too many requests. Please wait a moment and try again.' },
              { status: 429 },
            ),
            url.pathname,
          )
        }
      } else {
        return applyHeaders(
          Response.json({ error: 'This estimate is no longer available.' }, { status: 404 }),
          url.pathname,
        )
      }
    } else if (url.pathname.startsWith('/api/portal/')) {
      const rest = url.pathname.slice('/api/portal/'.length)
      if (rest.endsWith('/respond')) {
        const token = rest.slice(0, -'/respond'.length)
        if (!PUBLIC_TOKEN_RE.test(token)) {
          return applyHeaders(
            Response.json({ error: 'This client portal is no longer available.' }, { status: 404 }),
            url.pathname,
          )
        }
        if (request.method !== 'POST') {
          return applyHeaders(new Response(null, { status: 405, headers: { Allow: 'POST' } }), url.pathname)
        }
        const guarded = await guardPublicRespond(
          request,
          url,
          token,
          'This client portal is no longer available.',
        )
        if (!guarded.ok) return guarded.response
        forwarded = guarded.request
      } else if (PUBLIC_TOKEN_RE.test(rest)) {
        if (request.method !== 'GET') {
          return applyHeaders(new Response(null, { status: 405, headers: { Allow: 'GET' } }), url.pathname)
        }
        if (!allowPublicReadIp(request)) {
          return applyHeaders(
            Response.json(
              { error: 'Too many requests. Please wait a moment and try again.' },
              { status: 429 },
            ),
            url.pathname,
          )
        }
      } else {
        return applyHeaders(
          Response.json({ error: 'This client portal is no longer available.' }, { status: 404 }),
          url.pathname,
        )
      }
    }

    const response = api
      ? await workerExports.WorkspaceObject.getByName(env.WORKSPACE_ID).fetch(forwarded)
      : await start.fetch(request)
    return applyHeaders(response, url.pathname)
  },
}
