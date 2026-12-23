import { chromium, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { join } from 'node:path'
const origin = 'http://127.0.0.1:' + Number(process.env.WAVEBOOK_TEST_PORT ?? 5173)
const status = await (await fetch(origin + '/api/status')).json()
assert.equal(status.test, true)
const name = 'Kettle & Leaf Tea Co.'
const project = 'Website redesign'
const note = 'Homepage wireframes'
if (status.setup) {
  const { WAVEBOOK_SETUP_KEY } = parseEnv(readFileSync('.dev.vars', 'utf8'))
  const res = await fetch(origin + '/api/setup', {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      key: WAVEBOOK_SETUP_KEY,
      name: 'Demo Owner',
      email: 'fixture@example.org',
      password: 'Temporary-test-password-43',
    }),
  })
  assert.equal(res.status, 200)
}
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
const page = await browser.newPage({ viewport: { width: 1360, height: 960 } })
page.setDefaultTimeout(12000)
page.on('pageerror', (err) => console.error(err.message))
page.on('console', (msg) => {
  if (msg.type() === 'error') console.error(msg.text().slice(0, 160))
})
const button = (name) => page.getByRole('button', { name, exact: true }).first()
const nav = (name) => page.getByRole('link', { name, exact: true })
try {
  await page.goto(origin + '/invoices')
  await page.getByLabel('Email').fill('fixture@example.org')
  await page.getByLabel('Password').fill('Temporary-test-password-43')
  await button('Sign in').click()
  await expect(page.getByRole('heading', { name: 'Invoices', exact: true })).toBeVisible()
  await expect(page).toHaveURL(origin + '/invoices')
  await expect(nav('Invoices')).toHaveAttribute('aria-current', 'page')
  const header = page.locator('header.bar')
  await expect(header).not.toContainText('WaveBook')
  await expect(header.locator('img[src="/wave.svg"]')).toHaveCount(0)
  await expect(header.locator('nav a')).toHaveText(['Clients', 'Time tracking', 'Invoices', 'Reports'])
  await nav('Reports').click()
  await expect(page).toHaveURL(origin + '/reports')
  await expect(page.getByRole('heading', { name: 'Reports', exact: true })).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(origin + '/invoices')
  await expect(page.getByRole('heading', { name: 'Invoices', exact: true })).toBeVisible()
  await page.goForward()
  await expect(page).toHaveURL(origin + '/reports')
  await expect(page.getByRole('heading', { name: 'Reports', exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Reports', exact: true })).toBeVisible()
  await page.goto(origin + '/#invoices')
  await expect(page).toHaveURL(origin + '/invoices')
  await nav('Settings').click()
  await expect(page).toHaveURL(origin + '/settings')
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
  await nav('Time tracking').click()
  await expect(page.getByRole('heading', { name: 'Time tracking' })).toBeVisible()
  await nav('Clients').click()
  await button('Add client').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Client name').fill(name)
  await dialog.getByLabel('Billing email').fill('billing@example.org')
  await dialog.getByLabel('Billing address').fill('1 Example Road\nSeattle, WA')
  await dialog.getByLabel('Default hourly rate').fill('125')
  await dialog.getByLabel('Payment terms (days)').fill('30')
  await dialog.getByRole('button', { name: 'Add client' }).click()
  const client = page.locator('section').filter({ has: page.getByRole('heading', { name }) })
  await client.getByRole('button', { name: 'Add project' }).click()
  await dialog.getByLabel('Project name').fill('Website redesign')
  await dialog.getByRole('combobox', { name: 'Billing method' }).click()
  await page.getByRole('option', { name: 'Service rates' }).click()
  await dialog.getByRole('button', { name: 'Add project' }).click()
  await expect(client).toContainText('Website redesign')
  await page.reload()
  for (const text of [
    'billing@example.org',
    '1 Example Road',
    'Seattle, WA',
    '$125.00/hr USD',
    'Net 30',
    'Website redesign',
    'Service rates',
  ]) {
    await expect(client).toContainText(text)
  }
  await nav('Settings').click()
  await page.getByLabel('Business name', { exact: true }).fill('Acme Studio')
  await page
    .getByLabel('Business details')
    .fill('Acme Studio\n100 Example Avenue, Suite 4\nSpringfield, OR 97000')
  await page
    .getByLabel('Default payment details')
    .fill('Please pay by bank transfer using the invoice number as the reference.')
  await page.getByRole('combobox', { name: 'Week starts on' }).click()
  await page.getByRole('option', { name: 'Monday' }).click()
  await button('Save billing defaults').click()
  await expect(page.getByRole('status')).toHaveText('Billing defaults saved.')
  for (const [serviceName, rate] of [
    ['Design', '120'],
    ['Development', '140'],
  ]) {
    await button('Add service').click()
    await dialog.getByLabel('Service name').fill(serviceName)
    await dialog.getByLabel('Hourly rate').fill(rate)
    await dialog.getByRole('button', { name: 'Add service' }).click()
    const service = page.locator('.list').filter({ hasText: serviceName })
    await expect(service).toContainText('$' + rate + '.00/hr')
    await page.reload()
    await expect(service).toContainText('Billable')
  }
  await expect(header.locator('.brand-plain')).toHaveText('Acme Studio')
  await expect(page.getByRole('combobox', { name: 'Week starts on' })).toHaveText('Monday')
  console.log('Sign-in, navigation, history, bookmarks, clients, projects, billing defaults and services ok')
  async function choose(label, value) {
    await page.getByRole('combobox', { name: label, exact: true }).click()
    await page.getByRole('option', { name: value, exact: true }).click()
  }
  async function assign(service) {
    await choose('Client', name)
    await choose('Project', project)
    await choose('Service', service)
  }
  async function shot(view) {
    await page.evaluate(() => document.fonts.ready)
    const dir = process.env.WAVEBOOK_SCREENSHOTS
    if (dir) await page.screenshot({ path: join(dir, 'pr3-' + view + '.png') })
  }
  const { today } = status
  await nav('Time tracking').click()
  await button('New entry').click()
  await assign('Design')
  await page.getByLabel('Duration').fill('1:30')
  await page.getByLabel('Note', { exact: true }).fill(note)
  await button('Save entry').click()
  await expect(page.locator('.day-row').filter({ hasText: note })).toContainText('1:30')
  await expect(page.locator('.week-strip [aria-pressed=true]')).toContainText('1:30')
  await shot('day-desktop')
  await page.setViewportSize({ width: 390, height: 844 })
  await shot('mobile')
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.setViewportSize({ width: 1360, height: 960 })
  console.log('Day entry, strip and mobile width ok')
  await button('Week').click()
  const design = page.getByRole('row').filter({ hasText: 'Service: Design' })
  await expect(design).toContainText(name + ' — ' + project)
  const todayIndex = (new Date(today).getUTCDay() + 6) % 7
  const other = (todayIndex + 1) % 7
  const cell = design.getByRole('textbox').nth(other)
  await expect(design.getByRole('textbox').nth(todayIndex)).toHaveValue('1:30')
  await cell.fill('2:00')
  await cell.press('Tab')
  await expect(design.locator('strong')).toHaveText('3:30')
  await page.reload()
  await expect(cell).toHaveValue('2:00')
  await cell.fill('bad')
  await cell.press('Tab')
  await expect(cell).toHaveAttribute('aria-invalid', 'true')
  await cell.press('Escape')
  await expect(cell).toHaveValue('2:00')
  await button('Add row').click()
  await assign('Development')
  await button('Save row').click()
  const dev = page
    .getByRole('row')
    .filter({ hasText: 'Service: Development' })
    .getByRole('textbox')
    .nth(todayIndex)
  await dev.fill('4:00')
  await dev.press('Enter')
  const weekTotal = page.locator('.matrix tfoot strong')
  await expect(weekTotal).toHaveText('7:30')
  await expect(page.locator('.matrix tfoot td').nth(todayIndex)).toHaveText('5:30')
  await expect(page.locator('.matrix tfoot td').nth(other)).toHaveText('2:00')
  await shot('week-desktop')
  await button('Next week').click()
  await button('Copy previous week').click()
  await expect(weekTotal).toHaveText('7:30')
  await expect(dev).toHaveValue('4:00')
  await button('Next week').click()
  await button('Copy rows from last timesheet').click()
  await expect(dev).toHaveValue('')
  await expect(weekTotal).toHaveText('0:00')
  await button('Today').click()
  await expect(weekTotal).toHaveText('7:30')
  console.log('Blur, reload, invalid input, Escape, Enter, totals, copy week and copy rows ok')
  await button('Month').click()
  const week = page.locator('.month-week').filter({ has: page.locator('[aria-current=date]') })
  await expect(week.locator(':scope > strong')).toHaveText('7:30')
  await week.getByRole('button').nth(other).click()
  await expect(page.locator('.day-row')).toContainText('2:00')
  await button('Today').click()
  await expect(page.locator('.day-row').filter({ hasText: note })).toBeVisible()
  await button('All').click()
  await button('Date Range, All Dates').click()
  await choose('Preset', 'This Month')
  await button('Apply').click()
  const search = page.getByLabel('Search time entries')
  await search.pressSequentially('wireframes')
  await expect(page).toHaveURL(/q=wireframes/)
  await page.reload()
  await expect(search).toHaveValue('wireframes')
  const params = new URL(page.url()).searchParams
  assert.equal(params.get('view'), 'all')
  assert.equal(params.get('from'), today.slice(0, 8) + '01')
  assert.equal(params.get('to').slice(0, 7), today.slice(0, 7))
  const rows = page.locator('.all-entries tbody tr')
  await expect(rows.first()).toContainText(note)
  await button('Clear search').click()
  await expect(search).toHaveValue('')
  await shot('all-desktop')
  await page.setViewportSize({ width: 390, height: 844 })
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.setViewportSize({ width: 1360, height: 960 })
  await choose('Client', name)
  await choose('Status', 'Unbilled')
  await page.reload()
  await expect(page.getByRole('combobox', { name: 'Client', exact: true })).toHaveText(name)
  await expect(page.getByRole('combobox', { name: 'Status', exact: true })).toHaveText('Unbilled')
  await button('Date Range, This Month').click()
  await choose('Preset', 'Custom')
  await page.getByLabel('Start Date', { exact: true }).fill('2027-02-01')
  await page.getByLabel('End Date', { exact: true }).fill('2027-01-01')
  await expect(button('Apply')).toBeDisabled()
  await button('Clear').click()
  await button('Clear filters').click()
  const download = page.waitForEvent('download')
  await button('Export CSV').click()
  const csv = readFileSync(await (await download).path(), 'utf8')
  assert(
    csv.startsWith('"Date","Client","Project","Service","Note","Duration","Value","Currency","Status"\r\n'),
  )
  assert(csv.includes('"Homepage wireframes","1:30","180.00","USD","Unbilled"\r\n'))
  assert(csv.includes('"Development","","4:00","560.00"'))
  console.log('Month calendar, day details, All URL, date preset, search, clear and CSV ok')
  const checkboxes = rows.filter({ hasText: note }).getByRole('checkbox')
  await expect(checkboxes.first()).toBeDisabled()
  await checkboxes.last().click()
  await button('Generate invoice for selected').click()
  await expect(dialog).toContainText('Review unbilled time')
  await expect(dialog).toContainText('$180.00')
  await button('Cancel').click()
  await button('Start timer').click()
  await expect(page.getByRole('timer')).toBeVisible()
  await page.waitForTimeout(1200)
  await button('Pause').click()
  await expect(button('Resume')).toBeVisible()
  await page.reload()
  await button('Resume').click()
  await expect(button('Pause')).toBeVisible()
  await button('Log time').click()
  await expect(button('Start timer')).toBeVisible()
  await expect(rows.filter({ hasText: 'Internal' })).toContainText('0:01')
  await button('Generate invoice').click()
  await dialog.getByLabel('Search clients').fill('kettle')
  await dialog.getByRole('radio').click()
  await button('Review unbilled time').click()
  await choose('Format', 'Detailed (one line per entry)')
  const lines = dialog.locator('.invoice-preview .list')
  await expect(lines).toHaveCount(7)
  await choose('Format', 'Simple (one line per project)')
  await expect(lines).toHaveCount(2)
  await choose('Format', 'Grouped (by project and service)')
  await expect(lines).toHaveCount(3)
  await expect(dialog).toContainText('Website redesign — Design')
  await expect(dialog).toContainText('Website redesign — Development')
  await expect(dialog).toContainText('$1,960.00')
  const override = dialog.getByLabel('Hourly rate override')
  await override.fill('100')
  await expect(dialog).toContainText('$1,500.00')
  await override.fill('')
  await expect(dialog).toContainText('$1,960.00')
  await button('Create draft invoice').click()
  await expect(page).toHaveURL(/\/invoices\/[\w-]+$/)
  const timeDraft = page.url()
  await expect(page.locator('.paper-total')).toContainText('$1,960.00')
  await expect(page.getByLabel('Bill to', { exact: true })).toHaveValue(/Kettle/)
  await nav('Time tracking').click()
  const billed = page.locator('.day-row').filter({ hasText: note })
  await expect(billed).toContainText('Billed')
  await expect(billed.getByRole('button', { name: 'Edit' })).toBeDisabled()
  await expect(billed.getByRole('button', { name: 'Delete' })).toBeDisabled()
  await button('Week').click()
  await expect(dev).toHaveJSProperty('readOnly', true)
  console.log('Selected invoice, timer pause/reload/resume/log, all formats, draft, billed locks ok')
  const evidence = process.env.WAVEBOOK_SCREENSHOTS
  async function capture(file, height, width = 1360, tab = page) {
    await tab.setViewportSize({ width, height })
    await tab.evaluate(async () => {
      await document.fonts.ready
      window.scrollTo(0, 0)
    })
    assert(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth), file + ' overflows')
    if (evidence) await tab.screenshot({ path: join(evidence, file + '.png') })
  }
  const field = (label) => page.getByLabel(label, { exact: true })
  const confirm = async (action) => {
    await button(action).click()
    await page.getByRole('alertdialog').getByRole('button', { name: action, exact: true }).click()
  }
  const offset = (days) => new Date(Date.parse(today) + days * 86400000).toISOString().slice(0, 10)
  await nav('Invoices').click()
  await button('From unbilled time').click()
  await expect(dialog.getByRole('radio', { name: /Kettle/ })).toBeDisabled()
  await button('Cancel').click()
  await button('New invoice').click()
  await dialog.getByRole('combobox', { name: 'Client' }).click()
  await page.getByRole('option', { name, exact: true }).click()
  await button('Create draft invoice').click()
  await expect(page).toHaveURL(/\/invoices\/[\w-]+$/)
  const draftUrl = page.url()
  assert.notEqual(timeDraft, draftUrl)
  await expect(field('Bill to')).toHaveValue(name + '\n1 Example Road\nSeattle, WA\nbilling@example.org')
  await expect(field('Business details')).toHaveValue(/Acme Studio/)
  await expect(field('Invoice title')).toHaveValue('INVOICE')
  await expect(field('Due date')).toHaveValue(offset(30))
  await expect(page.locator('.paper-brand')).toBeEmpty()
  await button('Net 14').click()
  await expect(field('Due date')).toHaveValue(offset(14))
  await button('Clear').click()
  await expect(field('Due date')).toHaveValue('')
  await button('Add line item').click()
  await choose('Discount type', 'Percent %')
  const edits = {
    'Invoice title': 'TAX INVOICE',
    Subtitle: 'Website redesign',
    'Invoice #': 'INV-0042',
    'PO #': 'PO-6231',
    'Issue date': offset(-21),
    'Due date': offset(-7),
    'From label': 'Supplier',
    'Bill to label': 'Billed to',
    'description column label': 'Services',
    'quantity column label': 'Hours',
    'rate column label': 'Hourly rate',
    'amount column label': 'Line total',
    'Line 1 title': 'Design',
    'Line 1 description': 'Homepage wireframes\nResponsive layouts',
    'Line 1 quantity': '16',
    'Line 1 unit': 'hrs',
    'Line 1 rate': '120',
    'Line 2 title': 'Development',
    'Line 2 description': 'Storefront implementation',
    'Line 2 quantity': '12',
    'Line 2 unit': 'hrs',
    'Line 2 rate': '140',
    'Discount value': '10',
    'Discount label': 'Partner discount',
    'Tax label': 'Sales Tax',
    'Tax rate (%)': '8.25',
    'Tax number': 'OR-12345',
    'Total label': 'Total due',
    'Payment details label': 'Payment instructions',
    'Notes label': 'Project notes',
    Notes: 'Thank you for working with us.',
    Footer: 'Acme Studio · Springfield, Oregon',
    'Accent color': '#135b52',
  }
  for (const [label, value] of Object.entries(edits)) await field(label).fill(value)
  await button('Move line 2 up').click()
  await expect(field('Line 1 title')).toHaveValue('Development')
  await expect(button('Move line 1 up')).toBeDisabled()
  await button('Move line 1 down').click()
  const paper = page.locator('.invoice-paper')
  await choose('Template', 'Modern')
  await expect(paper).toHaveCSS('border-top-width', '6px')
  await choose('Template', 'Plain')
  await expect(paper).toHaveCSS('border-top-width', '1px')
  await expect(page.getByText('Unsaved changes')).toBeVisible()
  await expect(paper.locator('.paper-total')).toContainText('$3,507.30')
  await button('Save draft').click()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await page.reload()
  for (const [label, value] of Object.entries(edits)) await expect(field(label)).toHaveValue(value)
  await expect(page.getByRole('combobox', { name: 'Discount type' })).toHaveText('Percent %')
  await expect(page.getByRole('combobox', { name: 'Template' })).toHaveText('Plain')
  await expect(paper.locator('.paper-total')).toContainText('$3,507.30')
  await button('Save as defaults').click()
  await expect(page.getByText('Saved as billing defaults')).toBeVisible()
  await capture('pr4-draft-editor', 1200)
  await capture('pr4-mobile-draft', 844, 390)
  await page.setViewportSize({ width: 1360, height: 1100 })
  async function downloadPdf(tab) {
    const event = tab.waitForEvent('download')
    await tab.getByRole('button', { name: 'Download PDF' }).click()
    const pdf = await event
    assert.equal(
      readFileSync(await pdf.path())
        .subarray(0, 5)
        .toString(),
      '%PDF-',
    )
    return pdf
  }
  const pdf = await downloadPdf(page)
  if (evidence) await pdf.saveAs(join(evidence, 'pr4-invoice.pdf'))
  console.log(
    'Direct time draft, standalone defaults, edits, reorder, discount, tax, reload, mobile and PDF ok',
  )
  await field('Notes').fill('Thank you for working with us. Please keep a copy for your records.')
  await confirm('Issue invoice')
  await expect(paper).toContainText('Please keep a copy for your records.')
  await expect(page.locator('.invoice-header .invoice-status')).toHaveText('Overdue')
  await expect(page.locator('main input,main textarea,main [role=combobox]')).toHaveCount(0)
  await expect(paper).toContainText('TAX INVOICE')
  await expect(paper).not.toContainText('WaveBook')
  await expect(paper).toContainText('OR-12345')
  await capture('pr4-issued-view', 1100)
  await capture('pr4-mobile-issued', 844, 390)
  await page.setViewportSize({ width: 1360, height: 960 })
  await nav('Back to invoices').click()
  const kpi = (name) => page.locator('.invoice-kpis button').filter({ hasText: name })
  await expect(kpi('Overdue')).toContainText('$3,507.30')
  await expect(kpi('Outstanding')).toContainText('$3,507.30')
  await expect(kpi('Draft')).toContainText('$1,960.00')
  await kpi('Overdue').click()
  await expect(page).toHaveURL(/status=overdue/)
  await expect(page.locator('.invoices-table tbody tr')).toHaveCount(1)
  await kpi('Overdue').click()
  await field('Search invoices').fill('PO-6231')
  await choose('Client', name)
  await choose('Status', 'Outstanding')
  await button('Date Range, All Dates').click()
  await choose('Preset', 'This Year')
  await button('Apply').click()
  await expect(page).toHaveURL(/from=/)
  await page.reload()
  await expect(field('Search invoices')).toHaveValue('PO-6231')
  await expect(page.getByRole('combobox', { name: 'Status' })).toHaveText('Outstanding')
  await button('Clear filters').click()
  await nav('View').click()
  await button('Mark as sent').click()
  await expect(button('Mark as sent')).toHaveCount(0)
  await button('Create share link').click()
  await expect(field('Link')).toHaveValue(/^http:\/\/127\.0\.0\.1:\d+\/i\/[\w-]+$/)
  const firstLink = await field('Link').inputValue()
  await page.reload()
  await expect(page.getByText(/An active share link exists/)).toBeVisible()
  await confirm('Replace link')
  await expect(field('Link')).toBeVisible()
  const link = await field('Link').inputValue()
  assert.notEqual(link, firstLink)
  const token = new URL(link).pathname.split('/').at(-1)
  const sharedApi = '/api/shared-invoice/' + token
  const anonymous = await browser.newContext()
  assert.deepEqual(await anonymous.cookies(), [])
  const apiCalls = []
  anonymous.on('request', (request) => {
    const { pathname } = new URL(request.url())
    if (pathname.startsWith('/api/')) apiCalls.push(pathname)
  })
  const visitor = await anonymous.newPage()
  const publicSheet = visitor.getByRole('article', { name: 'Invoice sheet' })
  const publicBar = visitor.getByRole('banner')
  const banner = visitor.getByRole('status')
  const howToPay = visitor.getByRole('heading', { name: 'How to pay' })
  async function checkPublicText() {
    const text = await visitor.locator('body').innerText()
    assert.doesNotMatch(text, /WaveBook|ACH transfer|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/i)
    assert(!text.includes(token))
  }
  await visitor.goto(link)
  await expect(visitor).toHaveTitle('Invoice')
  await expect(publicBar).toContainText('Acme Studio')
  await expect(publicBar.getByRole('button', { name: 'Print' })).toBeVisible()
  await expect(banner).toContainText('$3,507.30 overdue (due ')
  await expect(howToPay).toBeVisible()
  await expect(publicSheet).toHaveText(await paper.innerText(), { useInnerText: true })
  await checkPublicText()
  await capture('pr5-public-desktop', 1100, 1360, visitor)
  await capture('pr5-public-mobile', 844, 390, visitor)
  await visitor.emulateMedia({ media: 'print' })
  await capture('pr5-public-print', 1056, 816, visitor)
  await expect(publicBar).toBeHidden()
  await expect(banner).toBeHidden()
  await expect(howToPay).toBeHidden()
  await expect(publicSheet).toBeVisible()
  await visitor.emulateMedia({ media: 'screen' })
  assert.equal((await downloadPdf(visitor)).suggestedFilename(), 'INV-0042.pdf')
  assert.deepEqual(apiCalls, [sharedApi])
  async function pay() {
    await button('Mark as paid').click()
    await expect(dialog.getByLabel('Paid date')).toHaveValue(today)
    await dialog.getByLabel('Paid date').fill(offset(-1))
    await dialog.getByLabel('Payment note').fill('ACH transfer')
    await dialog.getByRole('button', { name: 'Mark as paid' }).click()
    await expect(page.locator('.invoice-header .invoice-status')).toHaveText('Paid')
    await expect(page.locator('.invoice-lock')).toContainText(offset(-1) + ' · ACH transfer')
    await expect(paper).not.toContainText('ACH transfer')
  }
  await pay()
  await visitor.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(banner).toHaveText(/^Paid on .+ · \$3,507\.30$/)
  await checkPublicText()
  await confirm('Revoke link')
  await expect(button('Create share link')).toBeVisible()
  await visitor.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(visitor.getByRole('alert')).toHaveText('This invoice is no longer available.')
  await expect(publicSheet).toHaveCount(0)
  await checkPublicText()
  assert.deepEqual(apiCalls, [sharedApi, sharedApi, sharedApi])
  assert.deepEqual(await anonymous.cookies(), [])
  await anonymous.close()
  console.log('Anonymous invoice, isolated API, mobile, print, PDF, payment update and revocation ok')
  await confirm('Mark as unpaid')
  await expect(page.locator('.invoice-header .invoice-status')).toHaveText('Overdue')
  await pay()
  await nav('Back to invoices').click()
  await expect(kpi('Overdue')).toContainText('$0.00')
  await expect(kpi('Outstanding')).toContainText('$0.00')
  await expect(kpi('Paid')).toContainText('$3,507.30')
  await capture('pr4-invoices-list', 960)
  await capture('pr4-mobile', 844, 390)
  assert.equal(await nav('INV-0042').evaluate((el) => el.getClientRects().length), 1)
  await page.setViewportSize({ width: 1360, height: 960 })
  await nav('Edit draft').click()
  await expect(page).toHaveURL(timeDraft)
  await field('Currency').fill('EUR')
  await button('Save draft').click()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await nav('Back to invoices').click()
  await expect(kpi('Draft')).toContainText('$0.00')
  await choose('Currency', 'EUR')
  await expect(kpi('Draft')).toContainText('€1,960.00')
  await expect(kpi('Paid')).toContainText('€0.00')
  await nav('Edit draft').click()
  await confirm('Discard draft')
  await expect(page).toHaveURL(origin + '/invoices')
  await button('From unbilled time').click()
  await expect(dialog.getByRole('radio', { name: /Kettle/ })).toBeEnabled()
  await dialog.getByRole('radio', { name: /Kettle/ }).click()
  await button('Review unbilled time').click()
  await button('Create draft invoice').click()
  await expect(field('Tax rate (%)')).toHaveValue('8.25')
  await expect(field('Footer')).toHaveValue(edits.Footer)
  await expect(field('Notes')).toHaveValue(edits.Notes)
  await choose('Top-left header', 'Business name')
  await expect(field('Business name')).toHaveValue('Acme Studio')
  const logo = await header.locator('.brand-plain').screenshot()
  await choose('Top-left header', 'Logo')
  await paper
    .locator('input[type=file]')
    .setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: logo })
  await expect(paper.getByRole('img', { name: 'Business logo' })).toBeVisible()
  await button('Remove logo').click()
  await expect(paper.getByRole('img')).toHaveCount(0)
  await choose('Top-left header', 'Plain (none)')
  await choose('Font', 'Serif')
  await choose('Template', 'Classic')
  await page.getByRole('checkbox', { name: 'Show quantity and rate columns' }).click()
  await expect(paper.locator('thead th')).toHaveCount(2)
  await field('Invoice #').fill('TIME-0043')
  await confirm('Issue invoice')
  await expect(paper).toHaveClass(/classic serif/)
  await expect(paper.locator('thead th')).toHaveCount(2)
  await expect(page.getByText('6 time entries locked to this invoice.')).toBeVisible()
  await nav('View billed time').click()
  await expect(page).toHaveURL(/time-tracking\?view=all&status=billed/)
  await expect(rows.filter({ hasText: note }).last()).toContainText('Billed')
  // Leave the shared test workspace at the original zero tax rate for the domain smoke fixture.
  await nav('Settings').click()
  await field('Tax rate (%)').fill('0')
  await button('Save billing defaults').click()
  await expect(page.getByRole('status')).toHaveText('Billing defaults saved.')
  console.log(
    'Issue lock, overdue, list filters, link rotation, paid/unpaid, KPI currencies and discard release ok',
  )
} finally {
  await browser.close()
}
