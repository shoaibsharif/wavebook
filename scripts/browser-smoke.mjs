import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const origin = 'http://127.0.0.1:5173'
const dir = await mkdtemp(join(tmpdir(), 'wb-proof-'))
console.log(dir)
assert.equal((await (await fetch(origin + '/api/status')).json()).test, true)
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
const page = await browser.newPage({ viewport: { width: 1360, height: 1160 } })
page.setDefaultTimeout(6500)
page.on('pageerror', (err) => console.error(err.message))
page.on('console', (msg) => {
  if (msg.type() === 'error') console.error(msg.text().slice(0, 160))
})
const button = (name) => page.getByRole('button', { name, exact: true }).first()
const shot = async (name) => {
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: join(dir, name + '.png'), fullPage: true })
}
const file = async (btn, name) => {
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 25000 }),
    button(btn).click(),
  ])
  await download.saveAs(join(dir, name))
}
try {
  await page.goto(origin)
  await page.getByLabel('Email').fill('fixture@example.org')
  await page.getByLabel('Password').fill('Temporary-test-password-43')
  await button('Sign in').click()
  await page.getByPlaceholder('What did you work on?').waitFor()
  const client = 'RM2'
  await button('Clients').click()
  await button('Add client').click()
  await page.getByLabel('Client name').fill(client)
  await page.getByLabel('Hourly rate').fill('100')
  await page.getByRole('dialog').getByRole('button', { name: 'Add client' }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await button('Time tracking').click()
  await page.getByPlaceholder('What did you work on?').fill('Audit and fixes')
  await page
    .getByPlaceholder('Paste PR links')
    .fill('https://github.com/example/project/pull/150 https://github.com/example/project/pull/155')
  await page.locator('input[type=date]').fill('2026-11-30')
  await page.getByPlaceholder('0.0').fill('39')
  await button('Log hours').click()
  await page.getByText('Audit and fixes', { exact: true }).first().waitFor()
  const editor = page.getByRole('dialog', { name: 'Edit entry' })
  async function editEntry() {
    await button('Actions for Audit and fixes').click()
    await page.getByRole('menuitem', { name: 'Edit entry' }).click()
    await editor.waitFor()
  }
  await editEntry()
  await editor.getByLabel('Description').fill('Discard this change')
  await editor.getByRole('button', { name: 'Cancel' }).click()
  await editor.waitFor({ state: 'hidden' })
  await editEntry()
  assert.equal(await editor.getByLabel('Description').inputValue(), 'Audit and fixes')
  assert.equal(await editor.getByLabel('Hours').inputValue(), '39')
  await editor.getByLabel('Hours').fill('40')
  await editor.getByRole('button', { name: 'Save' }).click()
  await editor.waitFor({ state: 'hidden' })
  const state = async () => await (await page.request.get(origin + '/api/workspace')).json()
  const run = async (data) => {
    const res = await page.request.post(origin + '/api/run', {
      headers: { origin },
      data: { requestId: crypto.randomUUID(), ...data },
    })
    assert(res.ok(), await res.text())
    return res.json()
  }
  const current = await state(),
    id = current.clients.find((c) => c.name === client).id
  const entry = current.entries.find((e) => e.clientId === id)
  assert.equal(entry.minutes, 2400)
  console.log('Cancel, reopen and save an entry ok')
  const other = [24, 24, 3, 3, 3, 2, 2, 1, 0.5, 0.5, 0.5]
  const labels = [
    'Migrate apps to Railway',
    'Filter invalid watch readings',
    'Improve device setup',
    'Speed up assistant replies',
    'Improve watch pairing',
    'Migrate watch relays',
    'Clean up the device database',
    'Set up connectivity',
    'Configure the default model',
    'Update mobile audio',
    'Polish notifications',
  ]
  for (const [i, duration] of other.entries())
    await run({
      op: 'log',
      entry: {
        clientId: id,
        date: entry.date,
        description: labels[i],
        minutes: duration * 60,
        prs: Array.from(
          { length: [34, 1, 2, 2, 2, 2, 3, 2, 1, 1, 3][i] },
          (_, k) => 'https://github.com/example/logger/pull/' + (i * 100 + k + 1),
        ),
        note: 'PRIVATE-NOTE',
      },
    })
  await button('Add column').click()
  const field = 'Ticket'
  await page.getByPlaceholder('e.g. Ticket, Notes, Project').fill(field)
  await page.locator('.wbt-pop').getByRole('button', { name: 'Add column' }).click()
  await page.getByRole('button', { name: 'Add ' + field + ' for Audit and fixes' }).click()
  await page.getByPlaceholder('Add value').fill('RM-284')
  await page.getByPlaceholder('Add value').press('Enter')
  await page.getByText('RM-284', { exact: true }).first().waitFor()
  await page.locator('.wbt-title').click()
  await page.locator('.wbt-toast').waitFor({ state: 'hidden' })
  await shot('tracker')
  await page.setViewportSize({ width: 390, height: 844 })
  await shot('mobile')
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.setViewportSize({ width: 1360, height: 1100 })
  await button('Share & export').click()
  await page.getByRole('checkbox', { name: 'Pull requests' }).uncheck()
  await page.getByRole('checkbox', { name: 'Hours' }).uncheck()
  await page.getByRole('checkbox', { name: 'Ticket' }).check()
  await file('Export CSV', 'ticket-only.csv')
  const hiddenHours = await readFile(join(dir, 'ticket-only.csv'), 'utf8')
  assert(hiddenHours.includes('RM-284') && !/103.5|Hours|PRIVATE-NOTE|github.com/.test(hiddenHours))
  await page.getByRole('checkbox', { name: 'Ticket' }).uncheck()
  await page.getByRole('checkbox', { name: 'Hours' }).check()
  await shot('share')
  await file('Export CSV', 'work.csv')
  const csv = await readFile(join(dir, 'work.csv'), 'utf8')
  assert(!/RM-284|PRIVATE-NOTE|github.com/.test(csv))
  await file('Download PDF', 'work.pdf')
  await button('Publish link').click()
  const link = await page.getByLabel('Link', { exact: true }).inputValue()
  await file('Download PDF', 'published.pdf')
  const anon = await browser.newPage()
  await anon.goto(link)
  await anon.getByText('103.5', { exact: true }).waitFor({ timeout: 8000 })
  const token = new URL(link).pathname.split('/').pop()
  const json = await (await fetch(origin + '/api/shared/' + token)).text()
  assert(!/PRIVATE-NOTE|RM-284|github.com|Ticket|prCount/.test(json))
  console.log('Tracker, mobile, sharing and downloads ok')
  await button('Create invoice').click()
  await page.getByLabel('Bill from').fill('Fixture Inc.')
  await button('Create draft').click()
  await page.getByText('$10,350.00', { exact: true }).waitFor()
  page.on('dialog', (dialog) => dialog.accept())
  await button('Issue invoice').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Append this work log to the PDF').check()
  await dialog.getByLabel('Include the active work log link').check()
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 20000 }),
    dialog.getByRole('button', { name: 'Download PDF' }).click(),
  ])
  await download.saveAs(join(dir, 'invoice.pdf'))
  await button('Close').click()
  await button('Revoke link').click()
  await button('New link').waitFor()
  assert.equal((await fetch(origin + '/api/shared/' + token)).status, 404)
  console.log('Invoice, attachment and revocation ok')

  await button('Time tracking').click()
  await button('Share & export').click()
  await page.getByRole('checkbox', { name: 'Pull requests' }).uncheck()
  await button('Save version').click()
  await page.getByText('Private version. No active link.').waitFor()
  assert.equal(await page.getByLabel('Link', { exact: true }).count(), 0)
  const saved = (await state()).publications.at(-1)
  assert.equal(saved.active, false)
  assert.equal(saved.report.version, 2)
  await button('New link').click()
  const address = await page.getByLabel('Link', { exact: true }).inputValue()
  const shared = await fetch(origin + '/api/shared/' + new URL(address).pathname.split('/').pop())
  assert.deepEqual(await shared.json(), saved.report)
  await button('Revoke link').click()
  await button('New link').waitFor()
  console.log('Private work log and optional link ok')
} catch (e) {
  await shot('error')
  console.error((await page.locator('body').innerText()).slice(0, 780))
  throw e
} finally {
  await browser.close()
}
