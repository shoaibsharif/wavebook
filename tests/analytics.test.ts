import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildBusinessReport,
  type BusinessReportKind,
  type BusinessReportFilters,
} from '../src/lib/analytics'
import { addDaysIso } from '../src/lib/date-ranges'
import { businessReportCsv } from '../src/lib/download'
import { buildInitialDesign, computeInvoiceTotals } from '../src/lib/invoice'
import type { Workspace, Invoice } from '../src/lib/types'
import { billing, client, entry, line, project, service } from './fixtures'

const today = '2026-12-23'
const design = buildInitialDesign({
  client,
  billing,
  today,
  lineItems: [{ ...line, quantity: 1, rateCents: 10001 }],
})
const base: Workspace = {
  clients: [client],
  projects: [project],
  services: [service],
  entries: [],
  timer: null,
  invoices: [],
  billing: { ...billing, businessName: 'Studio' },
  revision: 1,
}
function invoice(id: string, patch: Partial<Invoice> = {}): Invoice {
  const d = patch.design ?? design
  return {
    id,
    revision: 1,
    clientId: client.id,
    client: client.name,
    status: 'issued',
    number: 'INV-' + id,
    currency: 'USD',
    design: d,
    showHours: true,
    activeLink: false,
    entryIds: [],
    business: '',
    details: '',
    amountCents: computeInvoiceTotals(d.lineItems, d.discount, d.tax).totalCents,
    ...patch,
  }
}
function report(
  kind: BusinessReportKind,
  invoices: Invoice[],
  filters: Partial<BusinessReportFilters> = {},
  entries: Workspace['entries'] = [],
) {
  return buildBusinessReport(kind, { ...base, invoices, entries }, today, {
    from: '',
    to: '',
    clientId: '',
    currency: '',
    ...filters,
  })
}
const paid = invoice('1', { paidAt: today + 'T11:30:00Z', paymentNote: 'Bank transfer' })
const unpaid = invoice('2')
const draft = invoice('3', { status: 'draft', number: undefined })
const euro = invoice('4', { currency: 'EUR' })
const prior = invoice('5', { design: { ...design, issueDate: '2025-01-01' } })
const other = invoice('6', { clientId: 'other', client: 'Other' })

test('Revenue by Client groups issued amounts in one currency and includes both date bounds', () => {
  const invoices = [paid, unpaid, draft, euro, prior, other]
  const r = report('revenue-by-client', invoices, { from: today, to: today })
  assert.equal(r.companyName, 'Studio')
  assert.deepEqual(r.availableCurrencies, ['USD', 'EUR'])
  assert.deepEqual(
    r.rows.map((row) => row.cells),
    [
      ['Agency', '2', '$200.02', '$100.01', '$100.01'],
      ['Other', '1', '$100.01', '$0.00', '$100.01'],
    ],
  )
  assert.deepEqual(r.totalsRow, ['Total', '3', '$300.03', '$100.01', '$200.02'])
  assert.deepEqual(
    r.summary.map((s) => s.value),
    ['$300.03', '$100.01', '$200.02', '2'],
  )
  assert.equal(report('revenue-by-client', invoices, { currency: 'EUR' }).totalsRow?.[2], '€100.01')
  assert.equal(report('revenue-by-client', [euro]).currency, 'EUR')
  assert.equal(report('revenue-by-client', invoices, { clientId: 'other' }).rows.length, 1)
})

test('Invoice Details uses display status, separates drafts from outstanding and sums rounded adjustments', () => {
  const sent = invoice('7', { sentAt: today })
  const overdue = invoice('8', { sentAt: today, design: { ...design, dueDate: '2026-12-22' } })
  const invoices = [paid, unpaid, draft, sent, overdue, euro]
  for (const [status, ids] of Object.entries({
    all: ['1', '2', '3', '7', '8'],
    outstanding: ['2', '7', '8'],
    paid: ['1'],
    draft: ['3'],
    issued: ['2'],
    sent: ['7'],
    overdue: ['8'],
  })) {
    const r = report('invoice-details', invoices, { status })
    assert.deepEqual(
      r.rows.map((row) => row.href),
      ids.map((id) => '/invoices/' + id),
    )
  }
  assert.deepEqual(
    report('invoice-details', invoices).summary.map((s) => s.value),
    ['5', '$500.05', '$100.01', '$300.03'],
  )
  const discounted = invoice('9', {
    design: {
      ...design,
      discount: { type: 'percent', value: 10, label: 'Off' },
      tax: { label: 'Tax', rate: 8.25, taxNumber: 'A' },
    },
  })
  const r = report('invoice-details', [paid, discounted])
  assert.deepEqual(r.rows[1].cells.slice(5, 9), ['$100.01', '$10.00', '$7.43', '$97.44'])
  assert.deepEqual(r.totalsRow?.slice(5, 9), ['$200.02', '$10.00', '$7.43', '$197.45'])
  assert.equal(r.rows[0].cells[9], today)
})

test('Accounts Aging classifies each bucket edge, no due date and future due dates at the selected end date', () => {
  const asOf = '2027-02-10'
  const ages = [-1, 0, 1, 30, 31, 60, 61, 90, 91, null]
  const invoices = ages.map((days) =>
    invoice(String(days), { design: { ...design, dueDate: days === null ? '' : addDaysIso(asOf, -days) } }),
  )
  const buckets = [1, 1, 2, 2, 3, 3, 4, 4, 5, 1]
  for (const [index, i] of invoices.entries()) {
    const r = report('accounts-aging', [i], { to: asOf })
    assert.equal(r.rows[0].cells[buckets[index]], '$100.01', String(ages[index]))
  }
  const r = report('accounts-aging', [paid, draft, euro, ...invoices], { from: asOf, to: asOf })
  assert.equal(r.periodLabel, 'As of ' + asOf)
  assert.deepEqual(r.totalsRow, ['Total', '$300.03', '$200.02', '$200.02', '$200.02', '$100.01', '$1,000.10'])
  assert.deepEqual(
    r.summary.map((s) => s.value),
    ['$1,000.10', '$300.03', '$700.07'],
  )
  assert.equal(report('accounts-aging', [unpaid]).periodLabel, 'As of ' + today)
})

test('Payments Collected filters on payment date independently of issue date', () => {
  const old = { ...prior, paidAt: paid.paidAt, paymentNote: 'Late payment' }
  const r = report('payments-collected', [old, unpaid, draft, { ...paid, paidAt: '2026-12-22' }], {
    from: today,
    to: today,
  })
  assert.deepEqual(r.rows, [
    { key: '5', href: '/invoices/5', cells: [today, 'INV-5', 'Agency', 'Late payment', '$100.01'] },
  ])
  assert.deepEqual(
    r.summary.map((s) => s.value),
    ['$100.01', '1'],
  )
  assert.equal(r.totalsRow?.at(-1), '$100.01')
})

test('Time Entry Details resolves service rates, rounds each entry, preserves blank hours and filters internal work', () => {
  const entries = [
    { ...entry, minutes: 1 },
    { ...entry, id: '2', minutes: 1, invoiceId: 'inv' },
    { ...entry, id: '3', minutes: null },
    { ...entry, id: '4', clientId: null, projectId: null, serviceId: null, billable: false },
  ]
  const time = (filters: Partial<BusinessReportFilters>) => report('time-entry-details', [], filters, entries)
  const r = time({ currency: 'EUR' })
  assert.deepEqual(r.rows[0].cells, [
    entry.date,
    'Agency',
    'Web',
    'Design',
    'Review',
    'Unbilled',
    '0:01',
    '€80.00',
    '€1.33',
  ])
  assert.deepEqual(r.rows[2].cells.slice(-3), ['—', '€80.00', '€0.00'])
  assert.deepEqual(
    r.summary.map((s) => s.value),
    ['0:02', '0:01', '0:01', '€2.66'],
  )
  assert.deepEqual(r.totalsRow?.slice(-3), ['0:02', '', '€2.66'])
  assert.equal(time({ currency: 'EUR', billingStatus: 'billed' }).rows.length, 1)
  assert.equal(time({ currency: 'EUR', billingStatus: 'unbilled' }).rows.length, 2)
  const internal = time({ clientId: 'internal', billingStatus: 'non-billable' })
  assert.equal(internal.rows[0].cells[1], 'Internal')
  assert.equal(internal.totalsRow?.at(-1), '$0.00')
  assert.equal(time({ from: today }).rows.length, 0)
})

test('Sales Tax Summary groups by name, rate and tax number and taxes discounted sales', () => {
  function taxed(id: string, label = '', rate = 8.25, taxNumber = 'A') {
    return invoice(id, {
      design: {
        ...design,
        discount: { type: 'fixed', value: 1000, label: 'Off' },
        tax: { label, rate, taxNumber },
      },
    })
  }
  const r = report('tax-summary', [
    draft,
    unpaid,
    taxed('a'),
    taxed('b', 'Tax'),
    taxed('c', 'VAT'),
    taxed('d', 'Tax', 5),
    taxed('e', 'Tax', 8.25, 'B'),
  ])
  assert.equal(r.rows.length, 4)
  assert.deepEqual(r.rows[0].cells, ['Tax', '8.25%', 'A', '2', '$180.02', '$14.86'])
  assert.deepEqual(r.totalsRow, ['Total', '', '', '5', '$450.05', '$34.22'])
  assert.deepEqual(
    r.summary.map((s) => s.value),
    ['$450.05', '$34.22'],
  )
})

test('CSV uses UTF-8 BOM, quoted CRLF fields, totals and formula-safe text', () => {
  const notes = ['=1+2', '+2', '-1', '@A1', '\tcmd', '\rtest', '  =1', 'A, "B"\nC']
  const csv = businessReportCsv(
    report(
      'payments-collected',
      notes.map((paymentNote, i) => ({ ...paid, id: String(i), paymentNote })),
    ),
  )
  assert(csv.startsWith('\ufeff"Paid date","Invoice #","Client","Payment note","Amount"\r\n'))
  for (const note of notes.slice(0, -1)) assert(csv.includes('"\'' + note.replace('\r', '\r\n') + '"'))
  assert(csv.includes('"A, ""B""\r\nC"'))
  assert(csv.endsWith('"Total","","","","$800.08"\r\n'))
})
