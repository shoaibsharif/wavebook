import { chromium, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { join } from 'node:path'
const origin = process.env.ORIGIN || 'http://127.0.0.1:' + Number(process.env.WAVEBOOK_TEST_PORT ?? 5173)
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
  const header = page.locator('header.bar')
  await expect(header.locator('nav').getByRole('link', { name: 'Invoices', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  )
  const billingSwitch = page.locator('.billing-switch')
  await expect(billingSwitch.getByRole('link')).toHaveText(['Invoices', 'Estimates', 'Recurring'])
  await expect(billingSwitch.getByRole('link', { name: 'Invoices', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await expect(header).not.toContainText('WaveBook')
  await expect(header.locator('img[src="/wave.svg"]')).toHaveCount(0)
  await expect(header.locator('nav a')).toHaveText([
    'Clients',
    'Time tracking',
    'Expenses',
    'Invoices',
    'Reports',
  ])
  // Verify desktop nav renders "Time tracking" with preserved whitespace (P4 nav flex fix).
  assert.equal(await header.locator('nav a').nth(1).innerText(), 'Time tracking')
  // Verify 5-item nav fits cleanly with zero horizontal overflow at 320px, 360px, and 390px (S14).
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 844 })
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `header nav overflows at ${width}px`,
    )
  }
  await page.setViewportSize({ width: 1360, height: 960 })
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
  const directoryRow = page.locator('.clients-table tbody tr').filter({ hasText: name })
  for (const text of ['billing@example.org', '$125.00/hr', 'Net 30', 'No projects', '$0.00']) {
    await expect(directoryRow).toContainText(text)
  }
  await directoryRow.getByRole('link', { name, exact: true }).click()
  await expect(page).toHaveURL(/\/clients\/[\w-]+$/)
  const clientDetailUrl = page.url()
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
  await button('Add project').click()
  await dialog.getByLabel('Project name').fill('Website redesign')
  await dialog.getByRole('combobox', { name: 'Billing method' }).click()
  await page.getByRole('option', { name: 'Service rates' }).click()
  await dialog.getByRole('combobox', { name: 'Project budget' }).click()
  await page.getByRole('option', { name: 'Hours budget' }).click()
  await dialog.getByLabel('Budget (hours)').fill('20')
  await dialog.getByRole('button', { name: 'Add project' }).click()
  const projectItem = page.locator('.project-row').filter({ hasText: 'Website redesign' })
  await expect(projectItem).toContainText('Website redesign')
  await expect(projectItem).toContainText('0:00 / 20:00 (0%)')
  await page.reload()
  for (const text of [
    'billing@example.org',
    '1 Example Road',
    'Seattle, WA',
    '$125.00/hr USD',
    'Net 30',
    'Website redesign',
    'Service rates',
    '0:00 / 20:00 (0%)',
  ]) {
    await expect(page.locator('.client-detail')).toContainText(text)
  }
  await nav('Back to clients').click()
  await expect(page).toHaveURL(origin + '/clients')
  await expect(directoryRow).toContainText('1 active')
  await page.setViewportSize({ width: 390, height: 844 })
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.setViewportSize({ width: 1360, height: 960 })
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
  const logoPreview = page.getByRole('img', { name: 'Business logo preview' })
  await page.getByLabel('Upload logo').setInputFiles({
    name: 'studio.png',
    mimeType: 'image/png',
    buffer: await header.locator('.brand-plain').screenshot(),
  })
  await expect(logoPreview).toBeVisible()
  await button('Save billing defaults').click()
  await expect(page.getByRole('status')).toHaveText('Billing defaults saved.')
  await page.reload()
  await expect(logoPreview).toBeVisible()
  await expect(header.locator('img')).toHaveCount(0)
  await button('Remove logo').click()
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
  const dayEntryRow = page.locator('.day-row').filter({ hasText: note })
  await expect(dayEntryRow).toContainText('1:30')
  await expect(dayEntryRow.locator('.budget-compact')).toContainText('1:30 / 20:00')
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
  await expect(design.locator('.budget-compact')).toContainText('1:30 / 20:00')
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
  await expect(page.locator('input[type="date"]')).toHaveCount(0)
  await page.getByLabel('Start Date', { exact: true }).fill('2027-02-01')
  await page.getByLabel('End Date', { exact: true }).fill('2027-01-01')
  await page.getByLabel('End Date', { exact: true }).press('Enter')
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
  await expect(dialog).toContainText('Review unbilled work')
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
  await expect(rows.filter({ hasText: 'Internal' }).filter({ hasText: '0:01' })).toHaveCount(1)
  await button('Generate invoice').click()
  await dialog.getByLabel('Search clients').fill('kettle')
  await dialog.getByRole('radio').click()
  await button('Review unbilled work').click()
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
    if (evidence) await tab.screenshot({ path: join(evidence, file + '.png'), animations: 'disabled' })
  }
  const field = (label) => page.getByLabel(label, { exact: true })
  const confirm = async (action) => {
    await button(action).click()
    await page.getByRole('alertdialog').getByRole('button', { name: action, exact: true }).click()
  }
  const offset = (days) => new Date(Date.parse(today) + days * 86400000).toISOString().slice(0, 10)
  const formatPickerDate = async (iso) =>
    page.evaluate(
      (d) =>
        new Intl.DateTimeFormat(undefined, {
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          timeZone: 'UTC',
        })
          .format(new Date(d + 'T00:00:00Z'))
          .replace(/[\u200e\u200f]/g, ''),
      iso,
    )
  await nav('Invoices').click()
  await button('From unbilled work').click()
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
  await expect(page.locator('input[type="date"]')).toHaveCount(0)
  await expect(field('Due date')).toHaveValue(await formatPickerDate(offset(30)))
  await expect(page.locator('.paper-brand')).toBeEmpty()
  await button('Net 14').click()
  await expect(field('Due date')).toHaveValue(await formatPickerDate(offset(14)))
  // Verify the integrated DatePicker calendar popup opens and selects a date cleanly.
  await page
    .locator('.paper-date-row', { hasText: 'Due date' })
    .getByRole('button', { name: 'Open calendar' })
    .click()
  await expect(page.locator('.time-picker [role="grid"]')).toBeVisible()
  await page.locator(`.time-picker td[data-value="${offset(14)}"]`).click()
  await expect(page.locator('.time-picker [role="grid"]')).toHaveCount(0)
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
  for (const [label, value] of Object.entries(edits)) {
    const expected = label === 'Issue date' || label === 'Due date' ? await formatPickerDate(value) : value
    await expect(field(label)).toHaveValue(expected)
  }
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
  await expect(button('Edit invoice')).toBeVisible()
  await button('Edit invoice').click()
  await field('Notes').fill('Updated before sending. Please keep a copy for your records.')
  await button('Save changes').click()
  await expect(paper).toContainText('Updated before sending. Please keep a copy for your records.')
  await button('Mark as sent').click()
  await expect(button('Mark as sent')).toHaveCount(0)
  await expect(button('Edit invoice')).toHaveCount(0)
  await expect(page.locator('.invoice-lock')).toContainText('Sent and locked')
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
    assert.doesNotMatch(
      text,
      /WaveBook|ACH transfer|Deposit wire note|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/i,
    )
    assert(!text.includes(token))
  }
  await visitor.goto(link)
  await expect(visitor).toHaveTitle('Invoice')
  await expect(publicBar).toContainText('Acme Studio')
  await expect(publicBar.getByRole('button', { name: 'Print' })).toBeVisible()
  await expect(banner).toContainText('$3,507.30 overdue (due ')
  await expect(howToPay).toBeVisible()
  await expect(publicSheet).not.toContainText('Amount Paid')
  await expect(publicSheet).not.toContainText('Balance Due')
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

  async function recordPayment({ amount, date, method, note: paymentNote }) {
    await button('Record payment').click()
    await expect(dialog.locator('input[type="date"]')).toHaveCount(0)
    const amountField = dialog.getByLabel('Amount (USD)')
    await expect(dialog.getByLabel('Payment date')).toHaveValue(await formatPickerDate(today))
    if (amount !== undefined) await amountField.fill(amount)
    await dialog.getByLabel('Payment date').fill(date)
    if (method) {
      await dialog.getByRole('combobox', { name: 'Method' }).click()
      await page.getByRole('option', { name: method, exact: true }).click()
    }
    if (paymentNote !== undefined) await dialog.getByLabel('Payment note').fill(paymentNote)
    await dialog.getByRole('button', { name: 'Record payment' }).click()
  }

  // Record a $1,000.00 partial payment / deposit first and verify progressive disclosure everywhere.
  await recordPayment({
    amount: '1000.00',
    date: offset(-2),
    method: 'Bank transfer',
    note: 'Deposit wire note',
  })
  await expect(page.locator('.invoice-lock')).toContainText('$1,000.00 paid · $2,507.30 due')
  await expect(paper).toContainText('Balance Due (USD)')
  await expect(paper).toContainText('Amount Paid')
  await expect(paper).toContainText('−$1,000.00')
  await expect(paper).toContainText('$2,507.30')
  await expect(paper).toContainText('Bank transfer')
  await expect(paper).not.toContainText('Deposit wire note')
  await visitor.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(banner).toContainText('$2,507.30 balance due')
  await expect(banner).toContainText('overdue')
  await expect(banner).toContainText('$1,000.00 paid')
  await expect(publicSheet).toContainText('Balance Due (USD)')
  await expect(publicSheet).toContainText('−$1,000.00')
  await expect(publicSheet).toContainText('Bank transfer')
  await checkPublicText()
  assert.equal((await downloadPdf(visitor)).suggestedFilename(), 'INV-0042.pdf')

  // Verify InvoicesPage KPIs reflect partial payment and clicking Collected displays the partial invoice.
  await nav('Back to invoices').click()
  await expect(kpi('Overdue')).toContainText('$2,507.30')
  await expect(kpi('Outstanding')).toContainText('$2,507.30')
  await expect(kpi('Collected')).toContainText('$1,000.00')
  await expect(kpi('Collected')).toContainText('1 · 1 partial')
  await kpi('Collected').click()
  await expect(page).toHaveURL(/status=collected/)
  await expect(page.locator('.invoices-table tbody tr')).toHaveCount(1)
  await expect(page.locator('.invoices-table')).toContainText('INV-0042')
  await kpi('Collected').click()
  await expect(page.locator('.invoices-table')).toContainText('$2,507.30 due')
  await nav('View').click()

  // Complete payment using the default remaining balance ($2,507.30).
  const finalPayDate = offset(-1)
  const expectedPaidLabel = new Date(finalPayDate).toLocaleDateString('en-US', {
    dateStyle: 'medium',
    timeZone: 'UTC',
  })
  await button('Record payment').click()
  await expect(dialog.getByLabel('Amount (USD)')).toHaveValue('2507.30')
  await dialog.getByLabel('Payment date').fill(finalPayDate)
  await dialog.getByRole('combobox', { name: 'Method' }).click()
  await page.getByRole('option', { name: 'Card', exact: true }).click()
  await dialog.getByLabel('Payment note').fill('ACH transfer')
  await dialog.getByRole('button', { name: 'Record payment' }).click()
  await expect(page.locator('.invoice-header .invoice-status')).toHaveText('Paid')
  await expect(page.locator('.invoice-lock')).toContainText('Paid ' + finalPayDate)
  await expect(paper).toContainText('Balance Due')
  await expect(paper).toContainText('$0.00')
  await expect(paper).not.toContainText('ACH transfer')

  await visitor.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(banner).toHaveText(`Paid on ${expectedPaidLabel} · $3,507.30`)
  await checkPublicText()
  await confirm('Revoke link')
  await expect(button('Create share link')).toBeVisible()
  await visitor.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(visitor.getByRole('alert')).toHaveText('This invoice is no longer available.')
  await expect(publicSheet).toHaveCount(0)
  await checkPublicText()
  assert.deepEqual(apiCalls, [sharedApi, sharedApi, sharedApi, sharedApi])
  assert.deepEqual(await anonymous.cookies(), [])
  await anonymous.close()
  console.log(
    'Anonymous invoice, partial balance, isolated API, mobile, print, PDF, payment update and revocation ok',
  )

  // Reverse the final payment, verify balance reopens, then re-record it.
  await page.getByRole('button', { name: `Remove payment of $2,507.30 on ${offset(-1)}` }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove payment', exact: true }).click()
  await expect(page.locator('.invoice-header .invoice-status')).toHaveText('Overdue')
  await expect(page.locator('.invoice-lock')).toContainText('$1,000.00 paid · $2,507.30 due')
  await recordPayment({ date: offset(-1), method: 'Card', note: 'ACH transfer' })
  await expect(page.locator('.invoice-header .invoice-status')).toHaveText('Paid')

  // Duplicate paid invoice into a fresh draft with cleared number, today's date, recalculated due date, zero payments.
  await button('Duplicate').click()
  await expect(page).not.toHaveURL(draftUrl)
  await expect(page).toHaveURL(/\/invoices\/[\w-]+$/)
  await expect(page.locator('.invoice-header .invoice-status')).toHaveText('Draft')
  await expect(field('Invoice #')).toHaveValue('')
  await expect(field('Issue date')).toHaveValue(await formatPickerDate(today))
  await expect(field('Due date')).toHaveValue(await formatPickerDate(offset(30)))
  await expect(field('Tax rate (%)')).toHaveValue('8.25')
  await expect(field('Discount value')).toHaveValue('10')
  await expect(paper.locator('.paper-total')).toContainText('$3,507.30')
  await confirm('Discard draft')
  await expect(page).toHaveURL(origin + '/invoices')
  await expect(kpi('Overdue')).toContainText('$0.00')
  await expect(kpi('Outstanding')).toContainText('$0.00')
  await expect(kpi('Collected')).toContainText('$3,507.30')
  await capture('pr4-invoices-list', 960)
  await capture('pr4-mobile', 844, 390)
  assert.equal(await nav('INV-0042').evaluate((el) => el.getClientRects().length), 1)
  await page.setViewportSize({ width: 1360, height: 960 })
  await nav('Edit draft').click()
  await expect(page).toHaveURL(timeDraft)
  // Drafts with claimed time or expenses lock currency (B5).
  await expect(field('Currency')).toBeDisabled()
  await confirm('Discard draft')
  await expect(page).toHaveURL(origin + '/invoices')
  // Unclaimed standalone draft allows currency edits and drives multi-currency KPI filtering.
  await button('New invoice').click()
  await dialog.getByRole('combobox', { name: 'Client' }).click()
  await page.getByRole('option', { name, exact: true }).click()
  await button('Create draft invoice').click()
  await field('Line 1 title').fill('Euro consulting')
  await field('Line 1 rate').fill('100')
  await field('Currency').fill('EUR')
  await button('Save draft').click()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await nav('Back to invoices').click()
  await expect(kpi('Draft')).toContainText('$0.00')
  await choose('Currency', 'EUR')
  await expect(kpi('Draft')).toContainText('€108.25')
  await expect(kpi('Collected')).toContainText('€0.00')
  await nav('Edit draft').click()
  await confirm('Discard draft')
  await expect(page).toHaveURL(origin + '/invoices')
  await button('From unbilled work').click()
  await expect(dialog.getByRole('radio', { name: /Kettle/ })).toBeEnabled()
  await dialog.getByRole('radio', { name: /Kettle/ }).click()
  await button('Review unbilled work').click()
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
  await nav('Reports').click()
  const hub = page.locator('.report-grid a')
  await expect(hub).toHaveCount(8)
  await expect(page.getByRole('heading', { name: 'Billing and payments' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Expenses and profit' })).toBeVisible()
  await page.mouse.move(0, 0)
  await capture('pr7-reports-hub', 960)
  await capture('pr7-reports-mobile', 844, 390)
  await page.setViewportSize({ width: 1360, height: 1100 })
  const reportTable = page.locator('.report-table')
  const metrics = page.locator('.report-metrics')
  async function openReport(kind, title) {
    await hub.filter({ hasText: title }).click()
    await expect(page).toHaveURL(origin + '/reports/' + kind)
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible()
    if (kind !== 'accounts-aging') {
      await button('Date Range, This Year').click()
      await choose('Preset', 'All Time')
      await button('Apply').click()
    }
    await expect(button('Date Range, All Dates')).toBeVisible()
    await expect(reportTable.locator('tfoot')).toContainText(
      kind === 'profit-and-loss' ? 'Net profit' : 'Total',
    )
  }
  const back = () => nav('Back to reports').click()
  await openReport('revenue-by-client', 'Revenue by Client')
  await expect(metrics.locator('dd')).toHaveText(['$5,629.00', '$3,507.30', '$2,121.70', '1'])
  await expect(reportTable.locator('tbody tr')).toContainText(name)
  const currency = page.getByRole('combobox', { name: 'Currency' })
  if (await currency.count()) {
    await choose('Currency', 'CAD')
    await expect(metrics).toContainText('CA$94.50')
    await page.reload()
    await expect(currency).toHaveText('CAD')
    await choose('Currency', 'USD')
  }
  await expect(reportTable.locator('tfoot')).toContainText('$5,629.00')
  await back()
  await openReport('invoice-details', 'Invoice Details')
  await expect(reportTable.locator('tbody tr')).toHaveCount(2)
  await expect(nav('INV-0042')).toHaveAttribute('href', new URL(draftUrl).pathname)
  await page.mouse.move(0, 0)
  await capture('pr7-report-detail', 1100)
  await capture('pr7-detail-mobile', 844, 390)
  await page.setViewportSize({ width: 1360, height: 1100 })
  const reportPdf = await downloadPdf(page)
  assert.equal(reportPdf.suggestedFilename(), 'invoice-details-USD.pdf')
  if (evidence) await reportPdf.saveAs(join(evidence, 'pr7-report.pdf'))
  await choose('Client', name)
  await choose('Status', 'Paid')
  await button('Date Range, All Dates').click()
  await choose('Preset', 'Custom')
  await field('Start Date').fill(offset(-21))
  await field('End Date').fill(today)
  await button('Apply').click()
  await expect(page).toHaveURL(/status=paid/)
  await page.reload()
  await expect(page.getByRole('combobox', { name: 'Client' })).toHaveText(name)
  await expect(page.getByRole('combobox', { name: 'Status' })).toHaveText('Paid')
  assert.equal(new URL(page.url()).searchParams.get('from'), offset(-21))
  assert.equal(new URL(page.url()).searchParams.get('to'), today)
  await expect(reportTable.locator('tbody tr')).toHaveCount(1)
  await expect(reportTable.locator('tfoot')).toContainText('$3,507.30')
  const exportEvent = page.waitForEvent('download')
  await button('Export CSV').click()
  const exported = readFileSync(await (await exportEvent).path(), 'utf8')
  assert(exported.startsWith('\ufeff"Invoice #","Client","Issue date"'))
  assert(exported.includes('"INV-0042","' + name + '"') && !exported.includes('TIME-0043'))
  assert(exported.endsWith('"$3,507.30","$3,507.30","$0.00",""\r\n'))
  await button('Clear filters').click()
  await page.reload()
  await expect(button('Date Range, All Dates')).toBeVisible()
  await expect(reportTable.locator('tbody tr')).toHaveCount(2)
  await back()
  await openReport('accounts-aging', 'Accounts Aging')
  await expect(reportTable.locator('tbody td').nth(1)).toHaveText('$2,121.70')
  await expect(metrics).toContainText('Overdue$0.00')
  await button('Date Range, All Dates').click()
  await field('End Date').fill(offset(31))
  await button('Apply').click()
  await expect(reportTable.locator('tbody td').nth(2)).toHaveText('$2,121.70')
  await back()
  await openReport('payments-collected', 'Payments Collected')
  await expect(reportTable.locator('tbody tr')).toHaveCount(2)
  await expect(reportTable).toContainText('Bank transfer')
  await expect(reportTable).toContainText('Deposit wire note')
  await expect(reportTable).toContainText('ACH transfer')
  await expect(reportTable.locator('tfoot')).toContainText('$3,507.30')
  await nav('INV-0042').first().click()
  await expect(page).toHaveURL(draftUrl)
  await page.goBack()
  await expect(reportTable).toContainText('ACH transfer')
  await back()
  await openReport('tax-summary', 'Sales Tax Summary')
  await expect(reportTable).toContainText('OR-12345')
  await expect(reportTable.locator('tfoot')).toContainText('$429.00')
  await back()
  await openReport('time-entry-details', 'Time Entry Details')
  await choose('Client', name)
  await choose('Status', 'Billed')
  await expect(page).toHaveURL(/billingStatus=billed/)
  await page.reload()
  await expect(reportTable.locator('tbody tr')).toHaveCount(6)
  await expect(metrics).toContainText('Billed hours15:00')
  await expect(reportTable.locator('tfoot')).toContainText('$1,960.00')
  await field('Search time entries').fill('wireframes')
  await expect(reportTable.locator('tfoot')).toContainText('$360.00')
  await page.goto(origin + '/reports/unknown')
  await expect(page.getByRole('heading', { name: 'Report not found' })).toBeVisible()
  await back()
  await expect(hub).toHaveCount(8)
  console.log(
    'Reports hub, six existing live reports, mobile width, URL filters, invoice links, CSV and PDF ok',
  )
  // Verify client directory and detail page reflect live metrics, project budget progress, invoices, and time.
  await nav('Clients').click()
  await expect(directoryRow).toContainText('$2,121.70')
  await page.goto(clientDetailUrl)
  await expect(page.locator('.report-metrics dd')).toHaveText([
    '0:00 $0.00',
    '$2,121.70',
    '$5,629.00',
    '$3,507.30',
  ])
  await expect(page.locator('.project-row')).toContainText('15:00 / 20:00 (75%)')
  await expect(page.locator('.client-detail')).toContainText('INV-0042')
  await expect(page.locator('.client-detail')).toContainText('TIME-0043')
  await expect(page.locator('.client-detail')).toContainText(note)
  await page.setViewportSize({ width: 390, height: 844 })
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.setViewportSize({ width: 1360, height: 960 })
  console.log('Client directory, client detail metrics, project budget progress, invoices and recent time ok')
  // Verify deleting an issued invoice from the invoice page releases claimed time and removes it.
  await nav('Invoices').click()
  await button('New invoice').click()
  await dialog.getByRole('combobox', { name: 'Client' }).click()
  await page.getByRole('option', { name, exact: true }).click()
  await button('Create draft invoice').click()
  await field('Line 1 title').fill('Temporary item')
  await field('Line 1 rate').fill('50')
  await field('Invoice #').fill('TEMP-DEL')
  await confirm('Issue invoice')
  await button('Mark as sent').click()
  await confirm('Delete invoice')
  await expect(page).toHaveURL(origin + '/invoices')
  await expect(page.locator('.invoices-table')).not.toContainText('TEMP-DEL')

  // ---- Milestone 2: Bulk PDF ZIP (selected + filtered), Estimates + /e/:token + Convert, Recurring + DO Alarm ----
  // 1. Bulk PDF ZIP download (selected subset and filtered all-visible) + mobile width check.
  await page.getByRole('checkbox', { name: 'Select INV-0042' }).click()
  await expect(page.locator('.action-strip')).toContainText('1 invoice selected')
  const selectedZipEvent = page.waitForEvent('download')
  await button('Download PDFs (.zip)').click()
  const selectedZip = await selectedZipEvent
  assert.match(selectedZip.suggestedFilename(), /^invoices-.*\.zip$/)
  const selectedZipPath = await selectedZip.path()
  assert.equal(readFileSync(selectedZipPath).subarray(0, 4).toString('hex'), '504b0304')
  const selectedUnzip = execFileSync('unzip', ['-l', selectedZipPath], { encoding: 'utf8' })
  assert.match(selectedUnzip, /INV-0042-.*\.pdf/)
  assert.doesNotMatch(selectedUnzip, /TIME-0043/)
  await button('Clear').click()
  const allZipEvent = page.waitForEvent('download')
  await button('Download ZIP').click()
  const allZip = await allZipEvent
  const allZipPath = await allZip.path()
  const allUnzipTest = execFileSync('unzip', ['-t', allZipPath], { encoding: 'utf8' })
  assert.match(allUnzipTest, /No errors detected/)
  const allUnzipList = execFileSync('unzip', ['-l', allZipPath], { encoding: 'utf8' })
  assert.match(allUnzipList, /INV-0042-.*\.pdf/)
  assert.match(allUnzipList, /TIME-0043-.*\.pdf/)
  await page.setViewportSize({ width: 390, height: 844 })
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.setViewportSize({ width: 1360, height: 960 })
  console.log('Bulk PDF ZIP (selected + filtered, unzip -t verified) and invoices mobile width ok')

  // 2. Estimates switcher, create/send/share, anonymous /e/:token (headers, PDF, print, stale 409, changes_requested, resend, accept, convert).
  await billingSwitch.getByRole('link', { name: 'Estimates', exact: true }).click()
  await expect(page).toHaveURL(origin + '/invoices/estimates')
  await expect(header.locator('nav').getByRole('link', { name: 'Invoices', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await expect(billingSwitch.getByRole('link', { name: 'Estimates', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await page.setViewportSize({ width: 390, height: 844 })
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.setViewportSize({ width: 1360, height: 960 })
  await button('New estimate').click()
  await dialog.getByRole('combobox', { name: 'Client' }).click()
  await page.getByRole('option', { name, exact: true }).click()
  await button('Create draft estimate').click()
  await expect(page).toHaveURL(/\/invoices\/estimates\/[\w-]+$/)
  const estimateUrl = page.url()
  await field('Line 1 title').fill('Brand Strategy')
  await field('Line 1 quantity').fill('2')
  await field('Line 1 rate').fill('500')
  await field('Scope & terms').fill('Two discovery workshops.')
  await button('Save draft').click()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await confirm('Mark as sent')
  await expect(page.getByRole('heading', { name: 'Estimate EST-0001' })).toBeVisible()
  await button('Create share link').click()
  await expect(field('Link')).toHaveValue(/^http:\/\/127\.0\.0\.1:\d+\/e\/[\w-]+$/)
  const estLink = await field('Link').inputValue()
  const estToken = new URL(estLink).pathname.split('/').at(-1)

  const anonEst = await browser.newContext()
  const estVisitor = await anonEst.newPage()
  await estVisitor.goto(estLink)
  await expect(estVisitor).toHaveTitle('Estimate')
  await expect(estVisitor.getByRole('banner')).toContainText('Acme Studio')
  await expect(estVisitor.getByRole('article', { name: 'Estimate sheet' })).toContainText('EST-0001')
  await expect(estVisitor.getByRole('article', { name: 'Estimate sheet' })).toContainText('Brand Strategy')
  const estVisitorText = await estVisitor.locator('body').innerText()
  assert.doesNotMatch(estVisitorText, /WaveBook|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/i)
  const estPdf = await downloadPdf(estVisitor)
  assert.equal(estPdf.suggestedFilename(), 'EST-0001.pdf')
  await estVisitor.setViewportSize({ width: 390, height: 844 })
  assert(await estVisitor.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await estVisitor.setViewportSize({ width: 1360, height: 960 })
  await estVisitor.emulateMedia({ media: 'print' })
  await expect(estVisitor.getByRole('banner')).toBeHidden()
  await expect(estVisitor.getByRole('article', { name: 'Estimate sheet' })).toBeVisible()
  await estVisitor.emulateMedia({ media: 'screen' })

  // Verify security headers on /e/:token page and API (P4-S8).
  const estPageHeaders = await estVisitor.request.get(estLink)
  assert.equal(estPageHeaders.headers()['content-security-policy'], "frame-ancestors 'none'")
  assert.equal(estPageHeaders.headers()['x-robots-tag'], 'noindex, nofollow')
  assert.equal(estPageHeaders.headers()['cache-control'], 'no-store')
  assert.equal(estPageHeaders.headers()['referrer-policy'], 'no-referrer')

  // Stale revision conflict (B3 / P3-B1): visitor opens Accept form first, owner edits rate,
  // visitor tab fires visibilitychange refresh, and submitting still gets 409 for the reviewed revision.
  await estVisitor.getByRole('button', { name: 'Accept estimate', exact: true }).click()
  await estVisitor.getByLabel('Your name').fill('Jordan Lee')

  await button('Edit estimate').click()
  await field('Line 1 rate').fill('600')
  await button('Save changes').click()
  await expect(page.locator('.invoice-paper')).toContainText('$1,299.00')

  await estVisitor.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(estVisitor.getByRole('article', { name: 'Estimate sheet' })).toContainText('$1,299.00')
  await estVisitor.getByRole('button', { name: 'Confirm acceptance', exact: true }).click()
  await expect(estVisitor.getByRole('alert')).toContainText('This estimate was updated')
  await expect(estVisitor.getByRole('article', { name: 'Estimate sheet' })).toContainText('$1,299.00')

  // Visitor requests changes on updated revision.
  await estVisitor.getByRole('button', { name: 'Request changes / Decline', exact: true }).click()
  await estVisitor.getByLabel('Your name (optional)').fill('Jordan Lee')
  await estVisitor.getByLabel('What needs to change?').fill('Please adjust to 1.5 workshops.')
  await estVisitor.getByRole('button', { name: 'Send change request', exact: true }).click()
  await expect(estVisitor.getByRole('status')).toContainText('Changes requested')

  // Owner revises and resends; visitor reloads and accepts.
  await page.reload()
  await expect(page.locator('.invoice-header .estimate-status')).toHaveText('Changes requested')
  await expect(page.locator('main')).toContainText('Please adjust to 1.5 workshops.')
  await button('Edit estimate').click()
  await field('Line 1 quantity').fill('1.5')
  await button('Save changes').click()
  await confirm('Resend estimate')
  await expect(page.locator('.invoice-header .estimate-status')).toHaveText('Sent')

  await estVisitor.reload()
  await estVisitor.getByRole('button', { name: 'Accept estimate', exact: true }).click()
  await estVisitor.getByLabel('Your name').fill('Jordan Lee')
  await estVisitor.getByRole('button', { name: 'Confirm acceptance', exact: true }).click()
  await expect(estVisitor.getByRole('status')).toContainText('Accepted on')
  await expect(estVisitor.getByRole('status')).toContainText('by Jordan Lee')
  await anonEst.close()
  assert(estToken)

  // Owner reloads, sees Accepted, converts to draft invoice, verifies no double conversion.
  await page.reload()
  await expect(page.locator('.invoice-header .estimate-status')).toHaveText('Accepted')
  await expect(page.locator('.invoice-lock')).toContainText('Accepted by Jordan Lee')
  await confirm('Convert to invoice')
  await expect(page).toHaveURL(/\/invoices\/[\w-]+$/)
  await expect(field('Line 1 title')).toHaveValue('Brand Strategy')
  await page.goto(estimateUrl)
  await expect(page.locator('.invoice-header .estimate-status')).toHaveText('Invoiced')
  await expect(page.getByRole('button', { name: 'Convert to invoice', exact: true })).toHaveCount(0)
  await expect(page.getByRole('link', { name: /Open invoice/ })).toBeVisible()
  console.log('Estimates lifecycle, /e/:token headers/PDF/print/conflict/changes/accept, and conversion ok')

  // 3. Recurring schedules + real Miniflare Durable Object alarm execution.
  await page.goto(origin + '/invoices/recurring')
  await expect(page.getByRole('heading', { name: 'Recurring', exact: true })).toBeVisible()
  await expect(header.locator('nav').getByRole('link', { name: 'Invoices', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await page.setViewportSize({ width: 390, height: 844 })
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.setViewportSize({ width: 1360, height: 960 })

  await button('New recurring invoice').click()
  await dialog.getByRole('combobox', { name: 'Client' }).click()
  await page.getByRole('option', { name, exact: true }).click()
  await button('Create recurring schedule').click()
  await expect(page).toHaveURL(/\/invoices\/recurring\/[\w-]+$/)
  await expect(page.locator('input[type="date"]')).toHaveCount(0)
  await field('Line 1 title').fill('Monthly Retainer')
  await field('Line 1 rate').fill('750')
  await choose('When due', 'Issue automatically (you still send it)')
  await button('Save & activate').click()
  await expect(page.locator('.invoice-header .invoice-status')).toHaveText('Active')

  // Wait for real Cloudflare DO alarm() to fire (~1s) and generate exactly 1 invoice.
  let alarmFired = false
  for (let attempt = 0; attempt < 10; attempt++) {
    await page.waitForTimeout(800)
    await page.reload()
    await page.getByRole('heading', { name: 'Generated invoices' }).waitFor()
    if ((await page.locator('main').innerText()).includes('1 invoice generated')) {
      alarmFired = true
      break
    }
  }
  assert(alarmFired, 'Durable Object alarm did not generate the due recurring invoice')
  // Wait again and verify idempotency (no duplicate invoice).
  await page.waitForTimeout(1500)
  await page.reload()
  await page.getByRole('heading', { name: 'Generated invoices' }).waitFor()
  await expect(page.locator('main')).toContainText('1 invoice generated')
  // Pause the schedule before finishing so it does not fire during subsequent smoke steps.
  await button('Pause').click()
  await expect(page.locator('.invoice-header .invoice-status')).toHaveText('Paused')
  console.log('Recurring template editor, live DO alarm execution, and idempotency ok')

  // 4. Client detail page shows compact Estimates and Recurring filtered links; BillingSwitch preserves aria-current on filtered URLs (P3-B2).
  await page.goto(clientDetailUrl)
  await expect(page.getByRole('link', { name: 'Estimates (1)', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Recurring (1)', exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Estimates (1)', exact: true }).click()
  await expect(page).toHaveURL(/\/invoices\/estimates\?clientId=/)
  await expect(billingSwitch.getByRole('link', { name: 'Estimates', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await expect(page.locator('.invoices-table tbody tr')).toHaveCount(1)
  await page.goto(page.url() + '&status=draft')
  await expect(billingSwitch.getByRole('link', { name: 'Estimates', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  )
  console.log(
    'Client detail Estimates and Recurring filtered links and filtered BillingSwitch aria-current ok',
  )

  // ---- Milestone 3: Expenses, Mileage, Billable Reimbursements on Invoices, P&L & Expense Details ----
  await nav('Expenses').click()
  await expect(page).toHaveURL(origin + '/expenses')
  await expect(page.getByRole('heading', { name: 'Expenses', exact: true })).toBeVisible()
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 844 })
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `expenses page overflows at ${width}px`,
    )
  }
  await page.setViewportSize({ width: 1360, height: 960 })

  // 1. Log standard billable tax-inclusive expense with https:// receipt link.
  await button('New expense').click()
  await dialog.getByLabel('Vendor').fill('Delta Air')
  await dialog.getByRole('combobox', { name: 'Category' }).click()
  await page.getByRole('option', { name: 'Travel', exact: true }).click()
  await dialog.getByLabel('Amount (incl. tax)').fill('450')
  await dialog.getByLabel('Tax included').fill('35')
  await dialog.getByRole('combobox', { name: 'Client' }).click()
  await page.getByRole('option', { name, exact: true }).click()
  await dialog.getByRole('checkbox', { name: 'Billable to client' }).click()
  await dialog.getByLabel('Description / Note').fill('Kickoff client flight')
  await dialog.getByLabel('Receipt reference').fill('https://receipts.example/delta-1')
  await dialog.getByRole('button', { name: 'Save expense' }).click()
  const deltaRow = page.locator('.expenses-table tbody tr').filter({ hasText: 'Delta Air' })
  await expect(deltaRow).toContainText('$450.00')
  await expect(deltaRow).toContainText('Incl. $35.00 tax')
  await expect(deltaRow).toContainText('Unbilled')
  await expect(deltaRow.getByRole('link', { name: /Receipt/ })).toHaveAttribute(
    'href',
    'https://receipts.example/delta-1',
  )

  // 2. Log mileage billable expense using exact 3-decimal rate ($0.725/mi * 120 mi = $87.00).
  await button('New expense').click()
  await dialog.getByRole('button', { name: 'Mileage', exact: true }).click()
  await dialog.getByLabel('Trip / Destination').fill('Onsite kickoff drive')
  await dialog.getByLabel('Distance').fill('120')
  await dialog.getByLabel('Rate (USD/mi)').fill('0.725')
  await expect(dialog.locator('.summary-box')).toContainText('$87.00')
  await dialog.getByRole('combobox', { name: 'Client' }).click()
  await page.getByRole('option', { name, exact: true }).click()
  await dialog.getByRole('checkbox', { name: 'Billable to client' }).click()
  await dialog.getByRole('button', { name: 'Save expense' }).click()
  const mileRow = page.locator('.expenses-table tbody tr').filter({ hasText: 'Onsite kickoff drive' })
  await expect(mileRow).toContainText('$87.00')
  await expect(mileRow).toContainText('120 mi @ $0.725/mi')

  // 3. Log overhead non-billable expense with javascript: receiptRef (must render as plain text, never <a>).
  // C-S3: Measure the dialog box itself (not just documentElement) at 320/360/390px in both Expense and Mileage modes.
  await button('New expense').click()
  for (const modeLabel of ['Expense', 'Mileage']) {
    await dialog.getByRole('button', { name: modeLabel, exact: true }).click()
    for (const width of [320, 360, 390]) {
      await page.setViewportSize({ width, height: 844 })
      const fit = await dialog.evaluate((el) => {
        const rect = el.getBoundingClientRect()
        return {
          ok: el.scrollWidth <= el.clientWidth + 1 && rect.left >= -1 && rect.right <= window.innerWidth + 1,
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
          left: rect.left,
          right: rect.right,
          innerWidth: window.innerWidth,
        }
      })
      assert(fit.ok, `expense modal (${modeLabel}) overflows at ${width}px: ${JSON.stringify(fit)}`)
    }
  }
  await dialog.getByRole('button', { name: 'Expense', exact: true }).click()
  await page.setViewportSize({ width: 1360, height: 960 })
  await dialog.getByLabel('Vendor').fill('Cloudflare')
  await dialog.getByLabel('Amount (incl. tax)').fill('50')
  await dialog.getByLabel('Receipt reference').fill('javascript:alert(1)')
  await dialog.getByRole('button', { name: 'Save expense' }).click()
  const cloudflareRow = page.locator('.expenses-table tbody tr').filter({ hasText: 'Cloudflare' })
  await expect(cloudflareRow).toContainText('Non-billable')
  await expect(cloudflareRow).toContainText('Receipt: javascript:alert(1)')
  await expect(cloudflareRow.locator('a')).toHaveCount(0)

  // URL-persisted filters, reload, and CSV export on /expenses.
  await choose('Category', 'Travel')
  await expect(page).toHaveURL(/category=Travel/)
  await page.reload()
  await expect(page.locator('.expenses-table tbody tr')).toHaveCount(1)
  await button('Clear filters').click()
  await expect(page.locator('.expenses-table tbody tr')).toHaveCount(3)
  const expCsvEvent = page.waitForEvent('download')
  await button('Export CSV').click()
  const expCsv = readFileSync(await (await expCsvEvent).path(), 'utf8')
  assert(expCsv.startsWith('\ufeff"Date","Vendor","Category"'))
  assert(expCsv.includes('"Delta Air"') && expCsv.includes('"Onsite kickoff drive"'))

  // 4. Verify mobile select-all bar hidden on desktop and visible on mobile (B-1), select 2 billable expenses, attach to draft.
  await expect(page.locator('.expenses-mobile-select')).toBeHidden()
  await deltaRow.getByRole('checkbox').click()
  await mileRow.getByRole('checkbox').click()
  await expect(page.locator('.action-strip')).toContainText('2 selected · $537.00')
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 844 })
    await expect(page.locator('.expenses-mobile-select')).toBeVisible()
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `populated expenses table overflows at ${width}px`,
    )
  }
  await page.setViewportSize({ width: 1360, height: 960 })
  await expect(page.locator('.expenses-mobile-select')).toBeHidden()
  await button('Generate invoice for selected').click()
  await expect(dialog).toContainText('Delta Air')
  await expect(dialog).toContainText('Onsite kickoff drive')
  await expect(dialog).toContainText('$537.00')
  await dialog.getByRole('button', { name: 'Create draft invoice' }).click()
  await expect(page).toHaveURL(/\/invoices\/[\w-]+$/)
  const expenseDraftUrl = page.url()
  // Tax rate default is still 8.25%, yet both expense lines default to non-taxable so total stays $537.00!
  await expect(paper.locator('.paper-total')).toContainText('$537.00')
  // Verify toggling Taxable ON for an expense line sets explicit taxable: true and adds exact 8.25% tax, then OFF restores $537.00.
  const line1Title = await field('Line 1 title').inputValue()
  const expectedTaxedTotal = line1Title.includes('Delta Air') ? '$574.13' : '$544.18'
  const firstTaxToggle = paper
    .locator('.line-tax-toggle input[type="checkbox"], .line-tax-toggle [role="checkbox"]')
    .first()
  await firstTaxToggle.click()
  await expect(paper.locator('.paper-total')).toContainText(expectedTaxedTotal)
  await firstTaxToggle.click()
  await expect(paper.locator('.paper-total')).toContainText('$537.00')
  await expect(field('Currency')).toBeDisabled()
  // Release specifically Delta Air via WCAG 2.5.3 "Remove from invoice, line N" and assert exact $87.00 remaining total.
  const deltaLineNum = line1Title.includes('Delta Air') ? 1 : 2
  await page.getByRole('button', { name: `Remove from invoice, line ${deltaLineNum}` }).click()
  await button('Save draft').click()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await expect(paper.locator('.paper-total')).toContainText('$87.00')

  // Verify exact vendor-specific statuses: Delta Air released (Unbilled), Onsite kickoff drive locked (On draft).
  await nav('Expenses').click()
  await expect(deltaRow).toContainText('Unbilled')
  await expect(mileRow).toContainText('On draft')
  await expect(mileRow.getByRole('button', { name: /^Delete Onsite kickoff drive/ })).toBeDisabled()
  await mileRow.getByRole('button', { name: /^Edit Onsite kickoff drive/ }).click()
  await expect(dialog).toContainText('Attached to')
  await expect(dialog.getByLabel('Distance')).toBeDisabled()
  await dialog.getByLabel('Description / Note').fill('Updated bookkeeping metadata while claimed')
  await dialog.getByRole('button', { name: 'Save changes' }).click()
  await expect(mileRow).toContainText('Updated bookkeeping metadata while claimed')

  // Discard the expense draft and verify claim release.
  await page.goto(expenseDraftUrl)
  await confirm('Discard draft')
  await expect(page).toHaveURL(origin + '/invoices')
  await nav('Expenses').click()
  await expect(deltaRow).toContainText('Unbilled')
  await expect(mileRow).toContainText('Unbilled')
  console.log(
    'Expenses CRUD, mileage rateMills, https/javascript receipt, filters, CSV, non-taxable invoice claim & release ok',
  )

  // 5. Profit & Loss + Expense Details reports (exact figures, comparison, mobile overflow, CSV, PDF).
  await nav('Reports').click()
  await expect(hub).toHaveCount(8)
  await openReport('profit-and-loss', 'Profit & Loss')
  await expect(page.locator('.report-view')).toContainText('Cash basis · amounts including tax')
  await expect(reportTable).toContainText('Collected invoice payments')
  await expect(reportTable).toContainText('Travel')
  await expect(reportTable).toContainText('Mileage *')
  await expect(page.locator('.report-footnote')).toContainText('Calculated from logged distance and rate')
  await expect(metrics.locator('dd')).toHaveText(['$3,507.30', '$587.00', '$2,920.30', '83.3%'])
  await expect(reportTable.locator('tfoot')).toContainText('$2,920.30')
  await button('Date Range, All Dates').click()
  await choose('Preset', 'This Year')
  await button('Apply').click()
  await choose('Compare', 'Prior period')
  await expect(reportTable.locator('thead th')).toHaveCount(5)
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 844 })
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `5-col P&L report overflows at ${width}px`,
    )
  }
  await page.setViewportSize({ width: 1360, height: 1100 })
  const pnlPdf = await downloadPdf(page)
  assert.equal(pnlPdf.suggestedFilename(), 'profit-and-loss-USD.pdf')
  const pnlCsvEvent = page.waitForEvent('download')
  await button('Export CSV').click()
  const pnlCsv = readFileSync(await (await pnlCsvEvent).path(), 'utf8')
  assert(pnlCsv.startsWith('\ufeff"Line item","Current","Prior period","Change","Change %"'))
  assert(pnlCsv.includes('"Cash basis · amounts including tax'))
  assert(pnlCsv.includes('"* Calculated from logged distance and rate, not a cash receipt."'))
  await back()

  await openReport('expense-details', 'Expense Details')
  await expect(reportTable.locator('thead th')).toHaveCount(9)
  await expect(reportTable.locator('tbody tr')).toHaveCount(3)
  await expect(reportTable.locator('tfoot')).toContainText('$587.00')
  const expRptCsvEvent = page.waitForEvent('download')
  await button('Export CSV').click()
  const expRptCsv = readFileSync(await (await expRptCsvEvent).path(), 'utf8')
  assert(
    expRptCsv.startsWith(
      '\ufeff"Date","Vendor","Category","Client","Description","Status","Invoice #","Tax","Amount"',
    ),
  )
  assert(
    expRptCsv.includes('"Delta Air"') &&
      expRptCsv.includes('"Onsite kickoff drive"') &&
      expRptCsv.includes('"Cloudflare"'),
  )
  assert(expRptCsv.includes('"Total","","","","","","","$35.00","$587.00"'))
  await choose('Category', 'Travel')
  await expect(reportTable.locator('tbody tr')).toHaveCount(1)
  await button('Clear filters').click()
  await choose('Client', 'Business overhead')
  await expect(reportTable.locator('tbody tr')).toHaveCount(1)
  await expect(reportTable).toContainText('Cloudflare')
  await button('Clear filters').click()
  const expReportPdf = await downloadPdf(page)
  assert.equal(expReportPdf.suggestedFilename(), 'expense-details-USD.pdf')
  console.log(
    'Profit & Loss (exact figures, prior comparison, 320/360/390px, mileage footnote) and Expense Details CSV/PDF ok',
  )

  // ---- Milestone 4: Zero-config Settings, Send modal (mailto + no auto-mark-sent), Pay invoice button, and /c/:token Client Portal ----
  async function assertModalFits(tab, label) {
    const dlg = tab.getByRole('dialog')
    await expect(dlg).toBeVisible()
    for (const width of [320, 360, 390]) {
      await tab.setViewportSize({ width, height: 844 })
      const fit = await dlg.evaluate((el) => {
        const rect = el.getBoundingClientRect()
        return {
          ok: el.scrollWidth <= el.clientWidth + 1 && rect.left >= -1 && rect.right <= window.innerWidth + 1,
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
          left: rect.left,
          right: rect.right,
          innerWidth: window.innerWidth,
        }
      })
      assert(fit.ok, `${label} modal overflows at ${width}px: ${JSON.stringify(fit)}`)
    }
    await tab.setViewportSize({ width: 1360, height: 960 })
  }

  // 1. Settings zero-config progressive disclosure + Default payment link + 320/360/390px layout check.
  await nav('Settings').click()
  await expect(page.getByText(/Direct email sending and gentle overdue reminders are off/)).toBeVisible()
  await expect(page.getByLabel('From email')).toHaveCount(0)
  await expect(page.getByRole('checkbox', { name: /Send gentle overdue invoice reminders/ })).toHaveCount(0)
  await field('Default payment link (optional)').fill('https://buy.stripe.com/test_smoke_pay')
  await button('Save billing defaults').click()
  await expect(page.getByRole('status')).toHaveText('Billing defaults saved.')
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 844 })
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `settings overflows at ${width}px`,
    )
  }
  await page.setViewportSize({ width: 1360, height: 960 })

  // 2. Send modal on unpaid issued invoice TIME-0043: zero Resend button, /i/ link helper, mailto: does NOT auto-mark sent, Pay invoice on /i/:token.
  await nav('Invoices').click()
  await page
    .locator('.invoices-table tbody tr')
    .filter({ hasText: 'TIME-0043' })
    .getByRole('link', { name: 'View' })
    .click()
  await expect(page.getByRole('heading', { name: 'Invoice TIME-0043' })).toBeVisible()
  // P5-S3: Direct POST /api/send-email rejects with 503 when RESEND_API_KEY is absent (zero-config mode).
  const zeroConfigSendRes = await page.request.post(origin + '/api/send-email', {
    headers: { origin, 'Content-Type': 'application/json' },
    data: {
      requestId: 'zero-cfg-probe',
      documentKind: 'invoice',
      documentId: 'missing',
      to: 'billing@example.org',
      subject: 'Probe',
      text: 'Should be rejected in zero-config mode',
    },
  })
  assert.equal(zeroConfigSendRes.status(), 503)

  await button('Send invoice').click()
  await assertModalFits(page, 'Send invoice')
  await expect(dialog.getByRole('button', { name: 'Send email', exact: true })).toHaveCount(0)
  const mailtoAnchor = dialog.getByRole('link', { name: 'Open in email app', exact: true })
  const initialMailtoHref = await mailtoAnchor.getAttribute('href')
  assert(
    initialMailtoHref && initialMailtoHref.startsWith('mailto:billing@example.org?subject='),
    'bad mailto href: ' + initialMailtoHref,
  )
  assert(initialMailtoHref.includes('%0D%0A'), 'mailto missing %0D%0A encoding')
  assert(!initialMailtoHref.includes('+'), 'mailto should not use + for spaces')
  // Prevent external mailto handler launch in headless Chromium while testing click state.
  await mailtoAnchor.evaluate((a) => a.addEventListener('click', (e) => e.preventDefault(), { once: true }))
  await mailtoAnchor.click()
  // Clicking mailto: must NEVER auto-mark sent; verify server state still has no sentAt before clicking Mark as sent!
  await expect(dialog.getByText('Did you send it?')).toBeVisible()
  const wsBeforeMarkSent = await (await page.request.get(origin + '/api/workspace')).json()
  const timeInvBeforeSent = wsBeforeMarkSent.invoices.find((i) => i.number === 'TIME-0043')
  assert(timeInvBeforeSent, 'expected TIME-0043 in workspace')
  assert.equal(timeInvBeforeSent.sentAt, undefined, 'clicking mailto: must not auto-mark TIME-0043 sent')
  await dialog.getByRole('button', { name: 'Mark as sent', exact: true }).click()
  await expect(dialog.getByText('Marked as sent.')).toBeVisible()
  // Create /i/ link inside Send modal and verify it inserts into the message body & mailto href.
  await dialog.getByRole('button', { name: 'Create link & insert', exact: true }).click()
  await expect(dialog.getByLabel('Link')).toHaveValue(/^http:\/\/127\.0\.0\.1:\d+\/i\/[\w-]+$/)
  const timeInvShareUrl = await dialog.getByLabel('Link').inputValue()
  const mailtoWithLink = await mailtoAnchor.getAttribute('href')
  assert(
    mailtoWithLink && mailtoWithLink.includes(encodeURIComponent(timeInvShareUrl)),
    'mailto missing share link',
  )
  await dialog.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(page.locator('.invoice-lock')).toContainText('Sent and locked')

  // Verify Pay invoice button on unpaid /i/:token (shows exact balance + hostname).
  const anonPay = await browser.newContext()
  const payVisitor = await anonPay.newPage()
  await payVisitor.goto(timeInvShareUrl)
  const payLink = payVisitor.getByRole('link', { name: 'Pay invoice' })
  await expect(payLink).toHaveAttribute('href', 'https://buy.stripe.com/test_smoke_pay')
  await expect(payLink).toHaveAttribute('target', '_blank')
  await expect(payLink).toHaveAttribute('rel', 'noopener noreferrer')
  await expect(payVisitor.locator('.public-pay-action')).toContainText('Opens buy.stripe.com')
  await expect(payVisitor.locator('.public-pay-action')).toContainText('$2,121.70')
  await anonPay.close()

  // Revoke TIME-0043's individual /i/:token link and verify the old /i/:token returns 404/unavailable,
  // while TIME-0043 remains visible on /c/:token.
  await confirm('Revoke link')
  await expect(button('Create share link')).toBeVisible()
  const timeInvToken = new URL(timeInvShareUrl).pathname.split('/').at(-1)
  assert.equal((await fetch(origin + '/api/shared-invoice/' + timeInvToken)).status, 404)
  const anonRevoked = await browser.newContext()
  const revokedVisitor = await anonRevoked.newPage()
  await revokedVisitor.goto(timeInvShareUrl)
  await expect(revokedVisitor.getByRole('alert')).toHaveText('This invoice is no longer available.')
  await anonRevoked.close()

  // 3. Create an open sent estimate EST-0002 so the client portal exercises inline estimate review + stale 409 + accept.
  await page.goto(origin + '/invoices/estimates')
  await button('New estimate').click()
  await dialog.getByRole('combobox', { name: 'Client' }).click()
  await page.getByRole('option', { name, exact: true }).click()
  await button('Create draft estimate').click()
  await expect(page).toHaveURL(/\/invoices\/estimates\/[\w-]+$/)
  const portalEstEditUrl = page.url()
  await field('Line 1 title').fill('Portal Phase 2')
  await field('Line 1 rate').fill('400')
  await button('Save draft').click()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await confirm('Mark as sent')
  await expect(page.getByRole('heading', { name: 'Estimate EST-0002' })).toBeVisible()

  // 4. Create Client Portal link on /clients/$clientId and verify anonymous /c/:token end-to-end.
  await page.goto(clientDetailUrl)
  await button('Create portal link').click()
  await expect(field('Link')).toHaveValue(/^http:\/\/127\.0\.0\.1:\d+\/c\/[\w-]+$/)
  const portalUrl = await field('Link').inputValue()
  const portalToken = new URL(portalUrl).pathname.split('/').at(-1)
  await page.reload()
  await expect(page.getByText(/An active portal link exists/)).toBeVisible()

  const anonPortal = await browser.newContext()
  const portalPage = await anonPortal.newPage()
  const portalPageResp = await portalPage.goto(portalUrl)
  assert.equal(portalPageResp.headers()['content-security-policy'], "frame-ancestors 'none'")
  assert.equal(portalPageResp.headers()['x-robots-tag'], 'noindex, nofollow')
  assert.equal(portalPageResp.headers()['cache-control'], 'no-store')
  assert.equal(portalPageResp.headers()['referrer-policy'], 'no-referrer')
  await expect(portalPage).toHaveTitle('Client Portal')
  await expect(portalPage.getByRole('heading', { name, exact: true })).toBeVisible()
  await expect(portalPage.locator('.portal-kpis')).toContainText('$2,933.58')
  await expect(portalPage.locator('.portal-kpis')).toContainText('2 open invoices')
  // Zero WaveBook branding and zero internal UUIDs on /c/:token.
  const portalText = await portalPage.locator('body').innerText()
  assert.doesNotMatch(
    portalText,
    /WaveBook|Deposit wire note|ACH transfer|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/i,
  )
  assert(!portalText.includes(portalToken))
  // TIME-0043 is visible even though its /i/ link was revoked, and shows Pay invoice; INV-0042 (paid) has NO Pay invoice button!
  const openSection = portalPage.locator('section.panel').filter({ hasText: 'Open invoices' })
  const timePortalRow = openSection.locator('.portal-row').filter({ hasText: 'TIME-0043' })
  await expect(timePortalRow).toBeVisible()
  await expect(timePortalRow.getByRole('link', { name: 'Pay invoice TIME-0043' })).toHaveAttribute(
    'href',
    'https://buy.stripe.com/test_smoke_pay',
  )
  const paidSection = portalPage.locator('section.panel').filter({ hasText: 'Paid invoices' })
  await expect(paidSection).toContainText('INV-0042')
  await expect(paidSection.getByRole('link', { name: /Pay invoice/ })).toHaveCount(0)

  // Client-side bulk ZIP download from /c/:token contains ALL 3 issued invoices (INV-0042, TIME-0043, and auto-issued recurring invoice) and passes unzip -t.
  const portalZipEvent = portalPage.waitForEvent('download')
  await portalPage.getByRole('button', { name: 'Download all PDFs (.zip)' }).click()
  const portalZip = await portalZipEvent
  const portalZipPath = await portalZip.path()
  assert.match(execFileSync('unzip', ['-t', portalZipPath], { encoding: 'utf8' }), /No errors detected/)
  const portalZipList = execFileSync('unzip', ['-l', portalZipPath], { encoding: 'utf8' })
  assert.match(portalZipList, /INV-0042-.*\.pdf/)
  assert.match(portalZipList, /TIME-0043-.*\.pdf/)
  assert.equal((portalZipList.match(/\.pdf\b/g) ?? []).length, 3, 'expected all 3 issued PDFs in portal ZIP')

  // Inline estimate review + stale 409 conflict (surviving tab refocus!) + accept in /c/:token.
  await portalPage
    .locator('.portal-row')
    .filter({ hasText: 'EST-0002' })
    .getByRole('button', { name: 'Review & respond to estimate EST-0002' })
    .click()
  await assertModalFits(portalPage, 'Portal estimate review')
  await portalPage.getByRole('dialog').getByRole('button', { name: 'Accept estimate', exact: true }).click()
  await portalPage.getByRole('dialog').getByLabel('Your name').fill('Sam Portal')

  // Owner updates EST-0002 price before client clicks Confirm acceptance -> wait for save, refocus portal tab, and verify 409 still triggers!
  await page.goto(portalEstEditUrl)
  await button('Edit estimate').click()
  await field('Line 1 rate').fill('450')
  await button('Save changes').click()
  await expect(button('Edit estimate')).toBeVisible()

  // P5-S2 / Slice B S3: Simulate tab refocus while Accept form is open and wait for the refreshed $487.13 to render;
  // background portal refetch must NOT silently swap reviewedRevision!
  const refocusFetch = portalPage.waitForResponse(
    (res) => res.url().includes('/api/portal/' + portalToken) && res.request().method() === 'GET',
  )
  await portalPage.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
  })
  await refocusFetch
  await expect(portalPage.getByRole('dialog')).toContainText('$487.13')

  await portalPage
    .getByRole('dialog')
    .getByRole('button', { name: 'Confirm acceptance', exact: true })
    .click()
  await expect(portalPage.getByRole('dialog').getByRole('alert')).toContainText('This estimate was updated')
  await expect(portalPage.getByRole('dialog')).toContainText('$487.13')

  // Accept updated estimate cleanly via portal.
  await portalPage.getByRole('dialog').getByRole('button', { name: 'Accept estimate', exact: true }).click()
  await portalPage.getByRole('dialog').getByLabel('Your name').fill('Sam Portal')
  await portalPage
    .getByRole('dialog')
    .getByRole('button', { name: 'Confirm acceptance', exact: true })
    .click()
  await expect(portalPage.getByRole('dialog').getByRole('status')).toContainText('Accepted')
  await portalPage.getByRole('dialog').getByRole('button', { name: 'Close' }).click()

  // Mobile 320px/360px/390px overflow check on /c/:token.
  for (const width of [320, 360, 390]) {
    await portalPage.setViewportSize({ width, height: 844 })
    assert(
      await portalPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `client portal overflows at ${width}px`,
    )
  }

  // Owner revokes portal link -> anonymous visitor immediately gets 404 unavailable message!
  await page.goto(clientDetailUrl)
  await confirm('Revoke portal link')
  await expect(button('Create portal link')).toBeVisible()
  await portalPage.reload()
  await expect(portalPage.getByRole('alert')).toHaveText('This client portal is no longer available.')
  await anonPortal.close()
  console.log(
    'Zero-config Settings, Send modal (mailto + confirmation), Pay invoice, and /c/:token portal (redaction, ZIP, inline estimate 409/accept, 320/360/390px, revoke) ok',
  )

  // Leave the shared test workspace at the original zero tax rate and blank default payment link for domain smoke.
  await nav('Settings').click()
  await field('Tax rate (%)').fill('0')
  await field('Default payment link (optional)').fill('')
  await button('Save billing defaults').click()
  await expect(page.getByRole('status')).toHaveText('Billing defaults saved.')
  console.log(
    'Issue lock, overdue, list filters, link rotation, paid/unpaid, KPI currencies and discard release ok',
  )
} finally {
  await browser.close()
}
