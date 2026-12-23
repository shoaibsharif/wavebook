import { chromium } from '@playwright/test'
import { createHash, randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
const origin = process.env.ORIGIN || 'http://127.0.0.1:5173'
assert.equal((await (await fetch(origin + '/api/status')).json()).test, true)
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
const page = await browser.newPage()
page.setDefaultTimeout(9000)
const redirect_uri = 'http://127.0.0.1:9078/callback'
const scope = 'work:read work:write offline_access'
const resource = origin + '/api/mcp'
const secret = () => randomBytes(40).toString('base64url')
const code_verifier = secret(),
  state = secret()
try {
  const registration = await page.request.post(origin + '/api/auth/oauth2/register', {
    data: {
      client_name: 'WaveBook Desktop Test',
      redirect_uris: [redirect_uri],
      grant_types: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_method: 'none',
      response_types: ['code'],
      scope,
    },
  })
  assert.ok(registration.ok(), (await registration.text()).slice(0, 90))
  const { client_id } = await registration.json()
  const query = new URLSearchParams({
    state,
    client_id,
    redirect_uri,
    response_type: 'code',
    resource,
    scope,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(code_verifier).digest('base64url'),
  })
  await page.route(redirect_uri + '*', (r) => r.fulfill({ body: 'Connected' }))
  await page.goto(origin + '/api/auth/oauth2/authorize?' + query)
  await page.getByLabel('Email').fill('fixture@example.org')
  await page.getByLabel('Password').fill('Temporary-test-password-43')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('checkbox').uncheck()
  await page.getByRole('button', { name: 'Allow access' }).click()
  await page.waitForURL(redirect_uri + '*')
  const callback = new URL(page.url())
  assert.equal(callback.searchParams.get('state'), state)
  const token = await page.request.post(origin + '/api/auth/oauth2/token', {
    headers: { origin },
    form: {
      code: callback.searchParams.get('code'),
      client_id,
      redirect_uri,
      code_verifier,
      resource,
      grant_type: 'authorization_code',
    },
  })
  if (!token.ok())
    throw Error(
      JSON.stringify([
        callback.searchParams.get('error'),
        callback.searchParams.get('error_description'),
        await token.text(),
      ]),
    )
  const granted = await token.json()
  assert(granted.scope.includes('work:read') && !granted.scope.includes('work:write'))
  await page.goto(origin + '/#settings')
  const disconnect = page.getByRole('button', { name: 'Disconnect' })
  await disconnect.first().waitFor()
  for (let remaining = await disconnect.count(); remaining > 0; remaining--) {
    await disconnect.first().click()
    await disconnect.nth(remaining - 1).waitFor({ state: 'detached' })
  }
  await page.getByText('No connected apps yet.').waitFor()
  console.log('Browser consent, reduced scopes and disconnect ok')
} catch (e) {
  console.error(new URL(page.url()).pathname, (await page.locator('body').innerText()).slice(0, 270))
  throw e
} finally {
  await browser.close()
}
