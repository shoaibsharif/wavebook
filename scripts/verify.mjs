import './init.mjs'
import { verifyInvoice, verifyRestore } from './domain-smoke.mjs'
import { chromium } from '@playwright/test'
import { createServer } from 'vite'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { parseEnv, promisify } from 'node:util'
import { execFile } from 'node:child_process'
import assert from 'node:assert/strict'
import { verifyPasswords } from './password-smoke.mjs'

const origin = 'http://127.0.0.1:5173'
const config = parseEnv(readFileSync('.dev.vars', 'utf8'))
assert.equal(config.WAVEBOOK_ORIGIN, origin, 'Verification needs the standard local origin.')
const login = { email: 'fixture@example.org', password: 'Temporary-test-password-43' }
async function fixture(fn) {
  process.env.WAVEBOOK_TEST = randomUUID()
  const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', strictPort: true } })
  try {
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
      const alias = 'http://localhost:5173'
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
    await server.close()
  }
}
const saved = await fixture(async (api) => {
  for (const script of ['local-smoke', 'oauth-browser', 'browser-smoke']) {
    try {
      const r = await promisify(execFile)(process.execPath, ['scripts/' + script + '.mjs'], {
        timeout: 100000,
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
await fixture((api) => verifyRestore(api, origin, saved))
await verifyPasswords({ origin, login, config, backup: saved.backup })
