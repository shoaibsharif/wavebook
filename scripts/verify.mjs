import './init.mjs'
import { verifyInvoice, verifyRestore } from './domain-smoke.mjs'
import { verifyResendFixture } from './resend-smoke.mjs'
import { chromium } from '@playwright/test'
import { createServer } from 'vite'
import { createServer as createHttpServer } from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer as createSocket } from 'node:net'
import { once } from 'node:events'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import assert from 'node:assert/strict'
import { verifyPasswords } from './password-smoke.mjs'

// Avoid logging disposable requests to the local Cloudflare trace database during latency tests.
process.env.X_LOCAL_OBSERVABILITY = 'false'

// Keep the development server and its origin-bound workspace untouched.
const socket = createSocket().listen(0, '127.0.0.1')
await once(socket, 'listening')
const { port } = socket.address()
await new Promise((resolve) => socket.close(resolve))
const origin = 'http://127.0.0.1:' + port
const config = {
  BETTER_AUTH_SECRET: randomBytes(32).toString('base64url'),
  WAVEBOOK_SETUP_KEY: randomBytes(32).toString('base64url'),
}
const envDir = mkdtempSync(join(tmpdir(), 'wavebook-verify-'))
const login = { email: 'fixture@example.org', password: 'Temporary-test-password-43' }
async function startMockResendServer() {
  const requests = []
  const queue = []
  let nextStatus = 200
  let nextPayload = { id: 're_mock_default' }
  const httpServer = createHttpServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      let body = {}
      try {
        body = JSON.parse(raw)
      } catch {
        // Ignore malformed test body.
      }
      requests.push({
        method: req.method,
        url: req.url,
        auth: req.headers.authorization || '',
        idempotencyKey: req.headers['idempotency-key'] || '',
        body,
      })
      if (req.method !== 'POST' || req.url !== '/emails') {
        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ name: 'not_found', message: 'Not found' }))
        return
      }
      const response = queue.length > 0 ? queue.shift() : { status: nextStatus, payload: nextPayload }
      res.writeHead(response.status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(response.payload))
    })
  })
  httpServer.listen(0, '127.0.0.1')
  await once(httpServer, 'listening')
  const { port: mockPort } = httpServer.address()
  return {
    url: 'http://127.0.0.1:' + mockPort,
    requests,
    setNextResponse(status, payload) {
      nextStatus = status
      nextPayload = payload
    },
    enqueueResponse(status, payload) {
      queue.push({ status, payload })
    },
    close: () => new Promise((resolve) => httpServer.close(resolve)),
  }
}

async function fixture(fn, extraEnv = {}) {
  const prevEnv = {}
  let server = null
  try {
    for (const key of ['RESEND_API_KEY', 'WAVEBOOK_EMAIL_FROM', 'WAVEBOOK_RESEND_URL']) {
      prevEnv[key] = process.env[key]
      if (extraEnv[key] === undefined) delete process.env[key]
      else process.env[key] = extraEnv[key]
    }
    process.env.WAVEBOOK_TEST = randomUUID()
    server = await createServer({
      envDir,
      logLevel: 'error',
      server: { host: '127.0.0.1', port, strictPort: true },
    })
    await server.listen()
    const status = await (await fetch(origin + '/api/status')).json()
    assert(status.test && status.setup, 'Refusing to write to an existing workspace')
    let cookie = ''
    async function api(path, body, expected = 200) {
      const res = await fetch(origin + '/api/' + path, {
        method: body ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json', cookie, origin },
        body: body ? JSON.stringify(body) : undefined,
      })
      assert.equal(res.status, expected, path + ' returned ' + res.status)
      if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0]
      return res.json()
    }
    await api('workspace', undefined, 401)
    await api('auth/sign-up/email', {}, 404)
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
    try {
      const page = await browser.newPage()
      page.setDefaultTimeout(12000)
      const alias = 'http://localhost:' + port
      await page.goto(alias + '/?view=setup#clients')
      await page.waitForURL(origin + '/clients')
      await page.getByLabel('Setup key', { exact: true }).waitFor()
      for (const path of ['/clients', '/connect?state=test', '/invoices', '/?view=setup']) {
        const res = await page.request.get(alias + path, { maxRedirects: 0 })
        assert.equal(res.status(), 302)
        assert.equal(res.headers().location, origin + path)
      }
      for (const path of ['/api/status', '/.well-known/oauth-authorization-server']) {
        const res = await page.request.get(alias + path, { maxRedirects: 0 })
        assert.equal(res.status(), 503)
        assert.match((await res.json()).error, /WAVEBOOK_ORIGIN/)
      }
      const post = await page.request.post(alias + '/api/setup', { data: {}, maxRedirects: 0 })
      assert.equal(post.status(), 503)
      console.log('Local page redirect and strict API origin ok')
      await page.goto(origin)
      await page.getByLabel('Setup key', { exact: true }).fill(config.WAVEBOOK_SETUP_KEY)
      await page.getByLabel('Your name').fill('Demo Owner')
      await page.getByLabel('Email').fill(login.email)
      await page.getByLabel('Password').fill(login.password)
      await page.getByRole('button', { name: 'Create owner account' }).click()
      await page.getByRole('heading', { name: 'Time tracking' }).waitFor()
      console.log('Browser setup and sign-in ok')
    } finally {
      await browser.close()
    }
    await api('setup', { ...login, key: config.WAVEBOOK_SETUP_KEY, name: 'Another Owner' }, 409)
    await api('auth/sign-in/email', login)
    return await fn(api)
  } finally {
    if (server) await server.close()
    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key]
      else process.env[key] = val
    }
  }
}
try {
  writeFileSync(
    join(envDir, '.dev.vars'),
    [
      'WAVEBOOK_ORIGIN=' + origin,
      'BETTER_AUTH_SECRET=' + config.BETTER_AUTH_SECRET,
      'WAVEBOOK_SETUP_KEY=' + config.WAVEBOOK_SETUP_KEY,
    ].join('\n'),
    { mode: 0o600 },
  )
  const saved = await fixture(async (api) => {
    for (const script of ['local-smoke', 'oauth-browser', 'browser-smoke']) {
      try {
        const r = await promisify(execFile)(process.execPath, ['scripts/' + script + '.mjs'], {
          env: { ...process.env, ORIGIN: origin },
          timeout: 150000,
        })
        process.stdout.write(r.stdout)
        if (r.stderr) process.stderr.write(r.stderr)
      } catch (e) {
        console.error(e.stdout)
        throw e
      }
    }
    return verifyInvoice(api, origin)
  })
  const restoredBackup = await fixture((api) => verifyRestore(api, origin, saved))
  await verifyPasswords({ origin, login, config, backup: restoredBackup })
  const mockResend = await startMockResendServer()
  try {
    await fixture((api) => verifyResendFixture({ origin, api, login, mockResend }), {
      RESEND_API_KEY: 're_mock_test_key',
      WAVEBOOK_EMAIL_FROM: 'billing@mock-studio.example',
      WAVEBOOK_RESEND_URL: mockResend.url,
    })
  } finally {
    await mockResend.close()
  }
} finally {
  rmSync(envDir, { recursive: true, force: true })
}
