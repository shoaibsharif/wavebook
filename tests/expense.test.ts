import test from 'node:test'
import assert from 'node:assert/strict'
import {
  allExpenseCategories,
  buildExpenseInvoiceLines,
  canInvoiceExpense,
  computeMileageCents,
  DEFAULT_EXPENSE_CATEGORIES,
  expenseDisplayStatus,
  expenseLookup,
  expenseStatus,
  expenseToLine,
  filterExpenses,
  filterReviewExpenses,
  formatMileageDistance,
  formatMileageRate,
  formatMileageSummary,
  isSafeHttpsUrl,
  normalizeCategory,
  parseMileageDistanceHundredths,
  parseMileageRateMills,
  parseMoneyCents,
  resolveInvoiceModalClientId,
} from '../src/lib/expense'
import type { Expense } from '../src/lib/types'
import { client, project } from './fixtures'

const sampleExpense: Expense = {
  id: 'exp-1',
  revision: 1,
  date: '2026-12-10',
  vendor: 'Delta Air Lines',
  category: 'Travel',
  description: 'Round-trip flight for client workshop',
  amountCents: 45025,
  taxCents: 3525,
  currency: 'USD',
  clientId: client.id,
  projectId: project.id,
  billable: true,
  invoiceId: null,
  mileage: null,
  receiptRef: 'https://receipts.example.org/delta-123',
}

test('mileage precision computes exact integer cents from distanceHundredths and rateMills', () => {
  // 2026 IRS 72.5¢/mi = 725 mills
  assert.equal(computeMileageCents(12000, 725), 8700) // 120 mi @ $0.725 = $87.00
  assert.equal(computeMileageCents(100, 725), 73) // 1 mi @ $0.725 = 72.5¢ -> 73¢ half-up
  assert.equal(computeMileageCents(20, 725), 15) // 0.2 mi @ $0.725 = 14.5¢ -> 15¢ half-up
  assert.equal(computeMileageCents(140, 725), 102) // 1.4 mi @ $0.725 = 101.5¢ -> 102¢ half-up
  assert.equal(computeMileageCents(300, 725), 218) // 3 mi @ $0.725 = 217.5¢ -> 218¢ half-up
  assert.equal(computeMileageCents(1234, 725), 895) // 12.34 mi @ $0.725 = $8.9465 -> $8.95
  assert.equal(computeMileageCents(1, 1), 0) // 0.01 mi @ $0.001 rounds to 0 (rejected by store)
  assert.equal(computeMileageCents(0, 725), 0)
  assert.equal(computeMileageCents(100, 0), 0)

  assert.equal(parseMileageDistanceHundredths('120'), 12000)
  assert.equal(parseMileageDistanceHundredths('12.5'), 1250)
  assert.equal(parseMileageDistanceHundredths('12.34'), 1234)
  assert.equal(parseMileageDistanceHundredths('0.01'), 1)
  assert.equal(parseMileageDistanceHundredths('0'), null)
  assert.equal(parseMileageDistanceHundredths('-5'), null)
  assert.equal(parseMileageDistanceHundredths('1.234'), null)

  assert.equal(parseMileageRateMills('0.725'), 725)
  assert.equal(parseMileageRateMills('0.70'), 700)
  assert.equal(parseMileageRateMills('1.2'), 1200)
  assert.equal(parseMileageRateMills('0'), null)
  assert.equal(parseMileageRateMills('0.1234'), null)

  assert.equal(parseMoneyCents('19.99'), 1999)
  assert.equal(parseMoneyCents('0.00'), 0)
  assert.equal(parseMoneyCents('100'), 10000)
  assert.equal(parseMoneyCents('1.234'), null)

  assert.equal(formatMileageDistance(12000), '120')
  assert.equal(formatMileageDistance(1250), '12.5')
  assert.equal(formatMileageDistance(1234), '12.34')
  assert.equal(formatMileageRate(725, 'USD'), '$0.725')
  assert.equal(formatMileageRate(700, 'USD'), '$0.70')
  assert.equal(
    formatMileageSummary({ distanceHundredths: 12000, unit: 'mi', rateMills: 725 }, 'USD'),
    '120 mi @ $0.725/mi',
  )
})

test('categories include Taxes & Remittances, normalize whitespace/case, and deduplicate', () => {
  assert(DEFAULT_EXPENSE_CATEGORIES.includes('Taxes & Remittances'))
  assert.equal(normalizeCategory('  software   &  subscriptions  '), 'Software & Subscriptions')
  assert.equal(normalizeCategory('taxes & remittances'), 'Taxes & Remittances')
  assert.equal(normalizeCategory('  studio   props ', ['Studio Props']), 'Studio Props')
  assert.equal(normalizeCategory('  Conference   Fees '), 'Conference Fees')

  const merged = allExpenseCategories([
    { category: 'travel' },
    { category: 'Zebra Supplies' },
    { category: 'Alpha Gear' },
    { category: 'alpha gear' },
  ])
  assert.equal(merged.at(-2), 'Alpha Gear')
  assert.equal(merged.at(-1), 'Zebra Supplies')
  assert.equal(merged.filter((c) => c.toLowerCase() === 'travel').length, 1)
})

test('receiptRef URL safety allows https:// only', () => {
  assert.equal(isSafeHttpsUrl('https://receipts.example.org/r/123'), true)
  assert.equal(isSafeHttpsUrl('  https://example.org/file.pdf  '), true)
  assert.equal(isSafeHttpsUrl('HTTPS://example.org/UPPER.pdf'), true)
  for (const unsafe of [
    '',
    'INV-8821',
    'http://example.org/r/1',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'ftp://example.org/receipt',
    'https://user:pass@example.org/receipt',
    'https://user@example.org/receipt',
    'https://example.org/bad\nline',
    'https://example.org/bad\tchar',
  ]) {
    assert.equal(isSafeHttpsUrl(unsafe), false, unsafe)
  }
})

test('expenseToLine formats standard and mileage lines, sets taxable false, and truncates long titles', () => {
  const std = expenseToLine(sampleExpense, project.name, 0)
  assert.deepEqual(std, {
    id: 'line_1',
    title: 'Travel: Delta Air Lines',
    description: '2026-12-10 · Web\nRound-trip flight for client workshop',
    quantity: 1,
    unit: '',
    rateCents: 45025,
    taxable: false,
    kind: 'expense',
    expenseId: 'exp-1',
  })

  const mileageExp: Expense = {
    ...sampleExpense,
    id: 'exp-mi',
    vendor: 'Client onsite visit',
    category: 'Mileage',
    description: 'Downtown meeting',
    amountCents: 8700,
    taxCents: 0,
    mileage: { distanceHundredths: 12000, unit: 'mi', rateMills: 725 },
  }
  const miLine = expenseToLine(mileageExp, project.name, 1)
  assert.equal(miLine.quantity, 1)
  assert.equal(miLine.unit, '')
  assert.equal(miLine.rateCents, 8700)
  assert.equal(miLine.taxable, false)
  assert.equal(miLine.kind, 'expense')
  assert.equal(miLine.expenseId, 'exp-mi')
  assert.equal(miLine.description, '2026-12-10 · Web · 120 mi @ $0.725/mi\nDowntown meeting')

  const longLine = expenseToLine({ ...sampleExpense, vendor: 'V'.repeat(200) }, undefined, 0)
  assert.equal(longLine.title.length, 200)
  assert(longLine.title.endsWith('…'))

  const lines = buildExpenseInvoiceLines([sampleExpense, mileageExp], {
    projects: [project],
    lineStartIndex: 3,
  })
  assert.deepEqual(
    lines.map((l) => l.id),
    ['line_4', 'line_5'],
  )
})

test('status, display status, canInvoiceExpense, and filterExpenses work cleanly', () => {
  const overhead: Expense = {
    ...sampleExpense,
    id: 'exp-ov',
    date: '2026-12-12',
    vendor: 'Cloudflare',
    category: 'Software & Subscriptions',
    clientId: null,
    projectId: null,
    billable: false,
  }
  const onDraft: Expense = { ...sampleExpense, id: 'exp-draft', invoiceId: 'inv-d' }
  const onIssued: Expense = { ...sampleExpense, id: 'exp-iss', invoiceId: 'inv-i' }
  const invoiceMap = new Map([
    ['inv-d', { status: 'draft' as const }],
    ['inv-i', { status: 'issued' as const }],
  ])

  assert.equal(expenseStatus(sampleExpense), 'unbilled')
  assert.equal(expenseStatus(overhead), 'non-billable')
  assert.equal(expenseStatus(onDraft), 'billed')
  assert.equal(expenseDisplayStatus(onDraft, invoiceMap), 'on-draft')
  assert.equal(expenseDisplayStatus(onIssued, invoiceMap), 'billed')
  assert.equal(canInvoiceExpense(sampleExpense), true)
  assert.equal(canInvoiceExpense(overhead), false)
  assert.equal(canInvoiceExpense(onDraft), false)

  const lookup = expenseLookup({ clients: [client], projects: [project], invoices: [] })
  const list = [sampleExpense, overhead, onDraft]
  assert.deepEqual(
    filterExpenses(list, lookup, { clientId: 'overhead' }).map((e) => e.id),
    ['exp-ov'],
  )
  assert.deepEqual(
    filterExpenses(list, lookup, { category: 'TRAVEL', status: 'unbilled' }).map((e) => e.id),
    ['exp-1'],
  )
  assert.deepEqual(
    filterExpenses(list, lookup, { q: 'cloudflare' }).map((e) => e.id),
    ['exp-ov'],
  )

  // P5-B1: null-client (Internal) selected time resolves to null (opens Review), NOT undefined (Choose client).
  assert.equal(resolveInvoiceModalClientId([{ clientId: null }]), null)
  assert.equal(resolveInvoiceModalClientId([{ clientId: 'c1' }], [{ clientId: 'c2' }]), 'c1')
  assert.equal(resolveInvoiceModalClientId([], [{ clientId: 'c2' }]), 'c2')
  assert.equal(resolveInvoiceModalClientId([], []), undefined)

  // P5-B2: preselected expenses stay visible in Review even when user narrows date range.
  const narrowed = filterReviewExpenses(
    [
      { id: 'exp-old', date: '2026-01-15' },
      { id: 'exp-in', date: '2026-06-15' },
      { id: 'exp-other-old', date: '2026-01-20' },
    ],
    { start: '2026-06-01', end: '2026-06-30' },
    new Set(['exp-old']),
  )
  assert.deepEqual(
    narrowed.map((e) => e.id),
    ['exp-old', 'exp-in'],
  )
})
