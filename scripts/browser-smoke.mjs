import { chromium, expect } from '@playwright/test'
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
const nav = (name) => page.getByRole('link', { name, exact: true })
const confirmAction = async (name) => {
  const dialog = page.getByRole('alertdialog')
  await dialog.getByRole('button', { name, exact: true }).click()
  await expect(dialog).toHaveCount(0)
}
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
  // Keep the calendar on a month boundary regardless of the Worker's clock.
  await page.route('**/api/status', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), today: '2026-12-01' } })
  })
  await page.goto(origin + '/invoices')
  await page.getByLabel('Email').fill('fixture@example.org')
  await page.getByLabel('Password').fill('Temporary-test-password-43')
  await button('Sign in').click()
  await expect(page.getByRole('heading', { name: 'Invoices', exact: true })).toBeVisible()
  await expect(page).toHaveURL(origin + '/invoices')
  await expect(nav('Invoices')).toHaveAttribute('aria-current', 'page')
  await nav('Reports').click()
  await expect(page).toHaveURL(origin + '/reports')
  await page.goBack()
  await expect(page).toHaveURL(origin + '/invoices')
  await page.goForward()
  await expect(page).toHaveURL(origin + '/reports')
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Reports', exact: true })).toBeVisible()
  await page.goto(origin + '/#invoices')
  await expect(page).toHaveURL(origin + '/invoices')
  await nav('Settings').click()
  await expect(page).toHaveURL(origin + '/settings')
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
  await nav('Time tracking').click()
  await page.getByPlaceholder('What did you work on?').waitFor()
  console.log('Sign-in deep link, Back, Forward, reload and legacy bookmarks ok')
  const client = 'RM2'
  await nav('Clients').click()
  await button('Add client').click()
  await expect(page.getByLabel('Client name')).toBeFocused()
  await page.getByLabel('Client name').fill(client)
  await page.getByLabel('Hourly rate').fill('100')
  await page.getByRole('dialog').getByRole('button', { name: 'Add client' }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await nav('Time tracking').click()
  const description = page.getByRole('textbox', { name: 'Description' })
  const clients = page.getByRole('combobox', { name: 'Client' })
  const date = page.getByRole('button', { name: /^Date:/ })
  const hours = page.getByRole('textbox', { name: 'Hours' })
  const links = page.getByPlaceholder('Paste PR links')
  const tabTo = async (target, backwards = false) => {
    await page.keyboard.press(backwards ? 'Shift+Tab' : 'Tab')
    await expect(target).toBeFocused()
  }
  const showPrs = async () => {
    await button('Add column').click()
    await expect(button('Show pull requests')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(links).toBeVisible()
  }
  await expect(page.getByRole('columnheader')).toHaveText(['Work item', /^Hours/, 'Date', 'Add column'])
  await expect(links).toHaveCount(0)
  await description.fill('Audit and fixes')
  await tabTo(clients)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('option', { name: client })).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Escape')
  await expect(clients).toBeFocused()
  await expect(clients).toHaveText(client)
  await tabTo(date)
  await tabTo(hours)
  await tabTo(button('Log hours'))
  await tabTo(hours, true)
  await tabTo(date, true)
  await page.keyboard.press('Enter')
  const day = (name) => page.getByRole('gridcell', { name })
  await expect(day(/December 1, 2026/)).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(day(/November 30, 2026/)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(date).toBeFocused()
  await expect(date).toHaveText('Nov 30')
  await showPrs()
  await date.focus()
  await tabTo(links)
  const prs = ['https://github.com/example/project/pull/150', 'https://github.com/example/project/pull/155']
  await links.fill(prs.join(' '))
  await tabTo(hours)
  await hours.fill('39')
  await hours.press('Enter')
  await expect(description).toBeFocused()
  await expect(page.locator('.wbt-td-date')).toHaveText('Nov 30')
  await expect(page.locator('.wbt-td-prs a')).toHaveCount(2)
  await button('Pull requests').click()
  await page.getByRole('menuitem', { name: 'Hide pull requests' }).click()
  await expect(links).toHaveCount(0)
  await expect(page.locator('.wbt-td-prs')).toHaveCount(0)
  await expect(button('Add column')).toBeFocused()
  console.log('Keyboard entry, date selection and optional pull requests ok')
  const editor = page.getByRole('dialog', { name: 'Edit entry' })
  async function editEntry() {
    await button('Actions for Audit and fixes').click()
    await page.getByRole('menuitem', { name: 'Edit entry' }).click()
    await editor.waitFor()
  }
  await editEntry()
  await expect(editor.getByLabel(/Pull requests/)).toHaveCount(0)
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
  assert.deepEqual(entry.prs, prs)
  await showPrs()
  await expect(page.locator('.wbt-td-prs a')).toHaveCount(2)
  await nav('Clients').click()
  await nav('Time tracking').click()
  await expect(links).toBeVisible()
  await page.reload()
  await expect(clients).toHaveText(client)
  await expect(page.locator('.wbt-td-date')).toHaveText('Nov 30')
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
  await tabTo(page.getByRole('radio', { name: 'Text' }))
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('radio', { name: 'Number' })).toBeChecked()
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByRole('radio', { name: 'Text' })).toBeChecked()
  const addColumn = page.locator('.wbt-pop').getByRole('button', { name: 'Add column' })
  const primary = await button('Log hours').evaluate((element) => getComputedStyle(element).backgroundColor)
  await expect(addColumn).toHaveCSS('background-color', primary)
  await addColumn.click()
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
  await nav('Share & export').click()
  await expect(page).toHaveURL(/\/reports\/new\?/)
  await page.reload()
  await expect(page.locator('.report-top')).toContainText('November 2026')
  const includePrs = page.getByRole('checkbox', { name: 'Pull requests' })
  await expect(includePrs).not.toBeChecked()
  await expect(page.getByRole('checkbox', { name: 'Date' })).toBeChecked()
  await expect(page.getByRole('columnheader')).toHaveText(['Work item', 'Hours', 'Date'])
  await includePrs.check()
  await page.locator('.report').getByRole('button', { name: '2 PRs', exact: true }).first().click()
  await expect(page.locator('.report a').first()).toHaveAttribute('href', prs[0])
  await includePrs.uncheck()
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
  const publicCalls = []
  anon.on('request', (req) => {
    if (req.url().includes('/api/')) publicCalls.push(new URL(req.url()).pathname)
  })
  await anon.goto(link)
  await anon.getByText('103.5', { exact: true }).waitFor({ timeout: 8000 })
  const token = new URL(link).pathname.split('/').pop()
  assert.deepEqual(publicCalls, ['/api/shared/' + token])
  const json = await (await fetch(origin + '/api/shared/' + token)).text()
  assert(!/PRIVATE-NOTE|RM-284|github.com|Ticket|prCount/.test(json))
  console.log('Tracker, mobile, sharing and downloads ok')
  await button('Create invoice').click()
  await page.getByLabel('Bill from').fill('Fixture Inc.')
  await button('Create draft').click()
  await page.getByText('$10,350.00', { exact: true }).waitFor()
  await button('Issue invoice').click()
  await expect(page.getByRole('alertdialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await button('Issue invoice').click()
  await confirmAction('Issue invoice')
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
  await confirmAction('Revoke link')
  await button('New link').waitFor()
  assert.equal((await fetch(origin + '/api/shared/' + token)).status, 404)
  console.log('Invoice, attachment and revocation ok')

  await nav('Time tracking').click()
  await expect(clients).toHaveText(client)
  await expect(page.locator('.wbt-month')).toHaveText('November 2026')
  await nav('Share & export').click()
  await expect(includePrs).not.toBeChecked()
  await button('Save version').click()
  await page.getByText('Private version. No active link.').waitFor()
  assert.equal(await page.getByLabel('Link', { exact: true }).count(), 0)
  const saved = (await state()).publications.at(-1)
  await expect(page).toHaveURL(origin + '/reports/' + saved.id)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Work log · v2' })).toBeVisible()
  assert.equal(saved.active, false)
  assert.equal(saved.report.version, 2)
  await button('New link').click()
  const address = await page.getByLabel('Link', { exact: true }).inputValue()
  const shared = await fetch(origin + '/api/shared/' + new URL(address).pathname.split('/').pop())
  assert.deepEqual(await shared.json(), saved.report)
  await button('Revoke link').click()
  await confirmAction('Revoke link')
  await button('New link').waitFor()
  console.log('Private work log and optional link ok')
  await nav('Invoices').click()
  await expect(page).toHaveURL(origin + '/invoices')
  await page.reload()
  await nav('View work log').click()
  await expect(page).toHaveURL(/\/reports\/[a-z0-9-]+$/)
  await expect(page.getByRole('heading', { name: 'Work log · v1' })).toBeVisible()
  await nav('Back to reports').click()
  await expect(page).toHaveURL(origin + '/reports')
  await nav('Clients').click()
  await page
    .locator('.list')
    .filter({ hasText: client })
    .getByRole('link', { name: 'View work', exact: true })
    .click()
  await expect(clients).toHaveText(client)
  const missing = await page.goto(origin + '/missing-page')
  assert.equal(missing.status(), 404)
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible()
  await anon.bringToFront()
  await anon.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(anon.getByRole('alert')).toContainText('This report is no longer available.')
  console.log('Saved report, client routes, missing pages and revoked public links ok')
} catch (e) {
  await shot('error')
  console.error((await page.locator('body').innerText()).slice(0, 780))
  throw e
} finally {
  await browser.close()
}
