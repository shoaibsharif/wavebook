import { DurableObject } from 'cloudflare:workers'
import { betterAuth } from 'better-auth/minimal'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { requireMcpAuth } from '@better-auth/mcp'
import { drizzle } from 'drizzle-orm/durable-sqlite'
import { z } from 'zod'
import type { Env } from '../server'
import { options, scopes } from './options'
import * as schema from './auth-schema'
import initial from './auth-initial.json'
import { Store, InputError } from './store'
import { tools } from './mcp'
import { ownerRecovery } from './recovery'

function authFor(env: Env, storage: DurableObjectStorage, setup = false) {
  const config = options(env.WAVEBOOK_ORIGIN)
  return betterAuth({
    ...config,
    plugins: [...config.plugins, ownerRecovery(env.WAVEBOOK_RECOVERY, storage)],
    secret: env.BETTER_AUTH_SECRET,
    emailAndPassword: { ...config.emailAndPassword, disableSignUp: !setup, autoSignIn: false },
    database: drizzleAdapter(drizzle(storage), { provider: 'sqlite', schema }),
    rateLimit: {
      enabled: true,
      window: 60,
      max: 120,
      customRules: {
        '/sign-in/email': { window: 60, max: 10 },
        '/change-password': { window: 60, max: 5 },
        '/recover-owner': { window: 60, max: 10 },
        '/oauth2/register': { window: 60, max: 15 },
      },
    },
  })
}
const fail = (error: string, status = 400) => Response.json({ error }, { status })
const authRoutes = new Set([
  'sign-in/email',
  'get-session',
  'sign-out',
  'change-password',
  'recover-owner',
  'jwks',
  'oauth2/register',
  'oauth2/token',
  'oauth2/authorize',
  'oauth2/consent',
  'oauth2/revoke',
  'oauth2/public-client',
])
export class WorkspaceObject extends DurableObject<Env> {
  private store: Store
  private auth: ReturnType<typeof authFor>
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    const { storage } = ctx
    storage.transactionSync(() => {
      const sql = storage.sql
      sql.exec('CREATE TABLE IF NOT EXISTS auth_migrations (version INTEGER PRIMARY KEY)')
      if (!sql.exec('SELECT version FROM auth_migrations WHERE version=1').toArray().length) {
        for (const stmt of initial) sql.exec(stmt)
        sql.exec('INSERT INTO auth_migrations VALUES(1)')
      }
    })
    this.store = new Store(storage, env.WAVEBOOK_TIMEZONE || 'UTC')
    this.auth = authFor(env, storage)
  }
  private get owner() {
    return this.ctx.storage.sql.exec('SELECT id FROM user LIMIT 1').toArray()[0]
  }
  async fetch(req: Request): Promise<Response> {
    try {
      return await this.route(req)
    } catch (err) {
      if (err instanceof InputError) return fail(err.message, 409)
      if (err instanceof z.ZodError || err instanceof SyntaxError)
        return fail('Invalid request. Check the submitted values.')
      console.error('Workspace request failed', err instanceof Error ? err.name : 'Unknown')
      return fail('Could not complete this request.', 500)
    }
  }
  private async route(req: Request) {
    const { pathname: path, origin } = new URL(req.url)
    const sql = this.ctx.storage.sql
    const post = req.method === 'POST'
    if (path === '/api/mcp') {
      if (req.headers.has('origin') && req.headers.get('origin') !== origin)
        return fail('Invalid origin.', 403)
      if (!post) return new Response(null, { status: 405, headers: { Allow: 'POST' } })
      return requireMcpAuth(
        this.auth,
        async (request, claims) => {
          if (typeof claims.azp !== 'string' || !claims.sub || claims.sub !== this.owner?.id)
            return fail('Invalid grant.', 401)
          const [grant] = sql
            .exec('SELECT scopes FROM oauth_consent WHERE client_id=? AND user_id=?', claims.azp, claims.sub)
            .toArray()
          if (!grant) return fail('Connection revoked.', 401)
          const allowed = JSON.parse(String(grant.scopes)) as string[]
          if (!allowed.includes('work:read')) return fail('Read access required.', 403)
          return tools(
            request,
            this.store,
            allowed.includes('work:write') && String(claims.scope).split(' ').includes('work:write'),
          )
        },
        { resource: origin + '/api/mcp', requiredScopes: ['work:read'], challengeScopes: scopes },
      )(req)
    }
    if (path.startsWith('/.well-known/')) {
      if (
        path === '/.well-known/oauth-authorization-server/api/auth' ||
        path === '/.well-known/oauth-authorization-server'
      ) {
        return Response.json(await this.auth.api.getOAuthServerConfig())
      }
      if (
        ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/api/mcp'].includes(
          path,
        )
      )
        return this.auth.handler(req)
      return fail('Not found.', 404)
    }
    if (path.startsWith('/api/auth/')) {
      const action = path.slice('/api/auth/'.length)
      if (!authRoutes.has(action)) return fail('Not found.', 404)
      if (action === 'recover-owner' || action === 'change-password') {
        if (
          !post ||
          req.headers.get('origin') !== origin ||
          !req.headers.get('content-type')?.startsWith('application/json')
        )
          return fail('Invalid origin or content type.', 403)
        if (action === 'change-password') {
          const body = await req.clone().json<{ revokeOtherSessions?: boolean }>()
          if (body?.revokeOtherSessions !== true)
            return fail('Sign out other sessions when changing password.')
        }
        return this.ctx.blockConcurrencyWhile(async () => {
          const response = await this.auth.handler(req)
          if (!response.ok || action === 'recover-owner') return response
          return Response.json({ ok: true }, { headers: response.headers })
        })
      }
      if (action === 'oauth2/register' && post) {
        const body = (await req.clone().json()) as Record<string, unknown>
        if (body.jwks_uri || body.backchannel_logout_uri || body.client_id || body.software_statement)
          return fail('Unsupported registration.')
      }
      return this.auth.handler(req)
    }
    if (path.startsWith('/api/shared-invoice/') && req.method === 'GET') {
      const invoice = await this.store.publicInvoice(path.slice('/api/shared-invoice/'.length))
      return invoice ? Response.json(invoice) : fail('This invoice is no longer available.', 404)
    }
    if (path === '/api/status' && req.method === 'GET') {
      const session = await this.auth.api.getSession({ headers: req.headers })
      const timezone = this.env.WAVEBOOK_TIMEZONE || 'UTC'
      return Response.json({
        test: this.env.WORKSPACE_ID.startsWith('test-'),
        setup: !this.owner,
        owner: session?.user.id === this.owner?.id ? session?.user.name : null,
        today: new Intl.DateTimeFormat('sv-SE', { timeZone: timezone }).format(new Date()),
        timezone,
      })
    }
    if (
      post &&
      (req.headers.get('origin') !== origin ||
        !req.headers.get('content-type')?.startsWith('application/json'))
    )
      return fail('Invalid origin or content type.', 403)
    if (path === '/api/setup' && post) {
      const { key, ...body } = z
        .object({
          key: z.string(),
          name: z.string().trim().min(1).max(80),
          email: z.email(),
          password: z.string().min(12).max(128),
        })
        .parse(await req.json())
      if (
        !this.env.WAVEBOOK_SETUP_KEY ||
        this.env.WAVEBOOK_SETUP_KEY.length < 32 ||
        key !== this.env.WAVEBOOK_SETUP_KEY
      )
        return fail('Check the setup key.', 403)
      return this.ctx.blockConcurrencyWhile(async () => {
        if (this.owner) return fail('Already configured.', 409)
        await authFor(this.env, this.ctx.storage, true).api.signUpEmail({ body })
        return Response.json({ ok: true })
      })
    }
    const session = await this.auth.api.getSession({ headers: req.headers })
    if (!session || session.user.id !== this.owner?.id) return fail('Sign in to continue.', 401)
    if (req.method === 'GET') {
      if (path === '/api/revision') return Response.json(this.store.revision)
      if (path === '/api/workspace') return Response.json(this.store.read())
      if (path === '/api/connections')
        return Response.json(
          sql
            .exec(
              'SELECT c.client_id AS id,c.name,g.scopes FROM oauth_client c JOIN oauth_consent g ON g.client_id=c.client_id',
            )
            .toArray(),
        )
      if (path === '/api/backup')
        return Response.json(this.store.backup(), {
          headers: { 'Content-Disposition': 'attachment; filename="backup-wavebook.json"' },
        })
    }
    if (post) {
      if (path === '/api/run') return Response.json(await this.store.run(await req.json()))
      if (path === '/api/restore') {
        this.store.restore(await req.json())
        return Response.json({ ok: true })
      }
      if (path === '/api/disconnect') {
        const { id } = z.object({ id: z.string() }).parse(await req.json())
        sql.exec('DELETE FROM oauth_client WHERE client_id=?', id)
        return Response.json({ ok: true })
      }
    }
    return fail('Not found.', 404)
  }
}
