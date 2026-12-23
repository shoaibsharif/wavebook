import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { createHash, randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const env = parseEnv(readFileSync('.dev.vars', 'utf8'))
const origin = 'http://127.0.0.1:5173'
const email = 'fixture@example.org',
  password = 'Temporary-test-password-43'
let cookie = ''
const raw = async (path, body, form = false) =>
  fetch(origin + path, {
    method: body ? 'POST' : 'GET',
    redirect: 'manual',
    headers: {
      origin,
      accept: 'application/json',
      cookie,
      'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json',
    },
    body: !body ? undefined : form ? new URLSearchParams(body) : JSON.stringify(body),
  })
async function call(path, body, form = false) {
  const r = await raw(path, body, form)
  const text = await r.text()
  if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0]
  if (!r.ok) throw Error(path + ' ' + r.status + ' ' + text.slice(0, 190))
  return JSON.parse(text)
}
const status = await call('/api/status')
assert.equal(status.test, true, 'Run the disposable test server first')
if (status.setup)
  await call('/api/setup', { name: 'Demo Owner', email, password, key: env.WAVEBOOK_SETUP_KEY })
await call('/api/auth/sign-in/email', { email, password })
assert.equal((await call('/api/status')).owner, 'Demo Owner')
const run = (action) => call('/api/run', { ...action, requestId: crypto.randomUUID() })
const state = () => call('/api/workspace')
const clientId =
  (await state()).clients[0]?.id ??
  (await run({ op: 'addClient', name: 'Field Office', currency: 'USD', rateCents: 10000, projects: [] })).id
console.log('Sign-in and workspace ok')
const resource = origin + '/api/mcp'
const auth = await call('/.well-known/oauth-authorization-server/api/auth')
assert.equal((await call('/.well-known/oauth-protected-resource/api/mcp')).resource, resource)
assert.equal((await raw('/api/mcp', {})).status, 401)
const redirect_uri = 'http://127.0.0.1:8999/callback'
const pkce = () => randomBytes(40).toString('base64url')
async function connect(scope) {
  const registration = await call(new URL(auth.registration_endpoint).pathname, {
    client_name: 'Test MCP client',
    redirect_uris: [redirect_uri],
    grant_types: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_method: 'none',
    response_types: ['code'],
    scope,
  })
  const client_id = registration.client_id
  const code_verifier = pkce(),
    state = pkce()
  const url = new URL(auth.authorization_endpoint)
  url.search = new URLSearchParams({
    state,
    client_id,
    redirect_uri,
    response_type: 'code',
    resource,
    scope,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(code_verifier).digest('base64url'),
  })
  const decision = await call(url.pathname + url.search)
  const query = new URL(decision.url, origin)
  assert.equal(query.pathname, '/connect')
  const { url: done } = await call('/api/auth/oauth2/consent', {
    accept: true,
    oauth_query: query.search.slice(1),
  })
  const callback = new URL(done)
  assert.equal(callback.searchParams.get('state'), state)
  const token = await call(
    '/api/auth/oauth2/token',
    {
      client_id,
      grant_type: 'authorization_code',
      code: callback.searchParams.get('code'),
      redirect_uri,
      code_verifier,
      resource,
    },
    true,
  )
  return { token, client_id }
}
async function mcp(access_token) {
  const m = new Client({ name: 'WaveBook smoke', version: '1' })
  await m.connect(
    new StreamableHTTPClientTransport(new URL(resource), {
      requestInit: { headers: { Authorization: 'Bearer ' + access_token } },
    }),
  )
  return m
}
const read = await connect('work:read')
const limited = await mcp(read.token.access_token)
assert.equal(
  (await limited.listTools()).tools.some((tool) => tool.name === 'log_work'),
  false,
)
await limited.close()
await call('/api/disconnect', { id: read.client_id })
await assert.rejects(() => mcp(read.token.access_token))
console.log('Read scope and disconnect ok')
const { token, client_id } = await connect('work:read work:write offline_access')
const bot = await mcp(token.access_token)
const args = {
  requestId: crypto.randomUUID(),
  clientId,
  description: 'Review deployment',
  date: '2026-11-12',
  minutes: 30,
  prs: ['https://github.com/example/project/pull/150'],
}
const log = async () =>
  JSON.parse((await bot.callTool({ name: 'log_work', arguments: args })).content[0].text)
const entry = await log()
assert.ok(entry.id, JSON.stringify(entry))
assert.equal((await log()).id, entry.id)
await bot.close()
const next = await call(
  '/api/auth/oauth2/token',
  { client_id, grant_type: 'refresh_token', refresh_token: token.refresh_token, resource },
  true,
)
const bot2 = await mcp(next.access_token)
const response = await bot2.callTool({
  name: 'update_work',
  arguments: {
    ...args,
    id: entry.id,
    expectedRevision: entry.revision,
    requestId: crypto.randomUUID(),
    minutes: 60,
  },
})
assert.equal(JSON.parse(response.content[0].text).revision, entry.revision + 1)
await bot2.close()
await call('/api/disconnect', { id: client_id })
console.log('OAuth, MCP write, retry, refresh and edit ok')
