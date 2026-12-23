import { chromium, expect } from '@playwright/test'
import { createServer } from 'vite'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'

// Reopen the restored test workspace with a temporary, operator-issued recovery key.
export async function verifyPasswords({ origin, login, config, backup }) {
  assert(process.env.WAVEBOOK_TEST)
  const envDir = mkdtempSync(join(tmpdir(), 'wavebook-password-'))
  let server
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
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
    const issueKey = async () => {
      await server?.close()
      const output = execFileSync(process.execPath, [resolve('scripts/recovery-key.mjs'), '--local'], {
        cwd: envDir,
        encoding: 'utf8',
        env: { ...process.env, HOME: envDir },
      })
      const path = output.match(/saved to (.+)/)[1]
      const key = readFileSync(path, 'utf8').trim()
      assert(!output.includes(key) && !readFileSync(join(envDir, '.dev.vars'), 'utf8').includes(key))
      server = await createServer({
        envDir,
        logLevel: 'error',
        server: { host: '127.0.0.1', port: Number(new URL(origin).port), strictPort: true },
      })
      await server.listen()
      const status = await (await fetch(origin + '/api/status')).json()
      assert(status.test && !status.setup)
      return key
    }
    const page = await browser.newPage()
    page.setDefaultTimeout(12000)
    const other = await browser.newContext()
    const post = (context, path, data) =>
      context.request.post(origin + '/api/auth/' + path, {
        headers: { origin },
        data,
      })
    const change = 'new owner password 123'
    const reset = 'reset owner password 321'
    const key = await issueKey()
    assert((await post(other, 'sign-in/email', login)).ok())
    assert((await post(page, 'sign-in/email', login)).ok())
    await page.goto(origin + '/settings')
    await page.getByRole('button', { name: 'Change password' }).click()
    const button = page.getByRole('button', { name: 'Save new password' })
    await page.getByLabel('Current password').fill('wrong password')
    await page.getByLabel('New password', { exact: true }).fill(change)
    await page.getByLabel('Confirm new password').fill(change)
    await button.click()
    await expect(page.getByRole('alert')).toBeVisible()
    await page.getByLabel('Current password').fill(login.password)
    await button.click()
    await expect(page.getByText(/Password changed/)).toBeVisible()
    const workspace = origin + '/api/workspace'
    assert.equal((await page.request.get(workspace)).status(), 200)
    assert.equal((await other.request.get(workspace)).status(), 401)
    assert.equal((await post(other, 'sign-in/email', login)).status(), 401)
    assert.equal((await post(other, 'recover-owner', { key, newPassword: reset })).status(), 400)

    const fresh = await issueKey()
    const crossOrigin = await other.request.post(origin + '/api/auth/recover-owner', {
      headers: { origin: 'https://example.org' },
      data: { key: fresh, newPassword: reset },
    })
    assert.equal(crossOrigin.status(), 403)
    assert.equal(
      (
        await post(other, 'change-password', {
          currentPassword: change,
          newPassword: reset,
          revokeOtherSessions: true,
        })
      ).status(),
      401,
    )
    assert.equal(
      (await post(other, 'recover-owner', { key: config.WAVEBOOK_SETUP_KEY, newPassword: reset })).status(),
      400,
    )
    assert.equal((await post(other, 'recover-owner', { key: fresh, newPassword: 'short' })).status(), 400)
    const locked = await other.newPage()
    await locked.goto(origin + '/time-tracking')
    await locked.getByRole('link', { name: 'Forgot password?' }).click()
    await locked.getByLabel('Recovery key').fill(fresh)
    await locked.getByLabel('New password', { exact: true }).fill(reset)
    await locked.getByLabel('Confirm new password').fill(change)
    const submit = locked.getByRole('button', { name: 'Reset password' })
    await submit.click()
    await expect(locked.getByRole('alert')).toContainText('don’t match')
    await locked.getByLabel('Confirm new password').fill(reset)
    await submit.click()
    await expect(locked.getByRole('heading', { name: 'Password reset' })).toBeVisible()
    assert.equal((await page.request.get(workspace)).status(), 401)
    assert.equal((await other.request.get(workspace)).status(), 401)
    assert.equal((await post(other, 'recover-owner', { key: fresh, newPassword: change })).status(), 400)
    assert.equal((await post(other, 'sign-in/email', { ...login, password: change })).status(), 401)
    await locked.getByRole('link', { name: 'Sign in' }).click()
    await locked.getByLabel('Email').fill(login.email)
    await locked.getByLabel('Password', { exact: true }).fill(reset)
    await locked.getByRole('button', { name: 'Sign in' }).click()
    await expect(locked.getByRole('heading', { name: 'Time tracking' })).toBeVisible()
    assert.deepEqual(await (await other.request.get(origin + '/api/backup')).json(), backup)
    console.log('Password change, recovery, session revocation, replay denial and unchanged business data ok')
  } finally {
    await browser.close()
    await server?.close()
    rmSync(envDir, { recursive: true, force: true })
  }
}
