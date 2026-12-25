import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildBusinessReport,
  type BusinessReportKind,
  type BusinessReportFilters,
} from '../src/lib/analytics'
import { addDaysIso } from '../src/lib/date-ranges'
import { businessReportCsv } from '../src/lib/download'
import { buildInitialDesign, computeInvoiceTotals, invoicePaymentSummary } from '../src/lib/invoice'
import type { Workspace, Invoice, InvoicePayment, Expense } from '../src/lib/types'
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
  expenses: [],
  timer: null,
  invoices: [],
  estimates: [],
  recurringSchedules: [],
  emailDeliveries: [],
  billing: { ...billing, businessName: 'Studio' },
  capabilities: { emailConfigured: false, envEmailFrom: '', emailHealth: {} },
  revision: 1,
}
function invoice(id: string, patch: Partial<Invoice> = {}): Invoice {
  const d = patch.design ?? design
  const amountCents = patch.amountCents ?? computeInvoiceTotals(d.lineItems, d.discount, d.tax).totalCents
  const payments = patch.payments ?? []
  const summary = invoicePaymentSummary({ amountCents, payments })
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
    paymentLinkMode: 'inherit',
    paymentUrl: '',
    remindersPaused: false,
    entryIds: [],
    expenseIds: [],
    business: '',
    details: '',
    amountCents,
    paidTotalCents: summary.paidTotalCents,
    balanceDueCents: summary.balanceDueCents,
    payments,
    ...(summary.paidAt ? { paidAt: summary.paidAt } : {}),
    ...patch,
  }
}
function payment(
  id: string,
  invoiceId: string,
  amountCents: number,
  paidAt = today,
  method: InvoicePayment['method'] = '',
  note = '',
): InvoicePayment {
  return { id, invoiceId, amountCents, paidAt, method, note }
}
function expense(id: string, patch: Partial<Expense> = {}): Expense {
  return {
    id,
    revision: 1,
    date: today,
    vendor: 'Acme Cloud',
    category: 'Software & Hosting',
    description: '',
    amountCents: 2000,
    taxCents: 0,
    currency: 'USD',
    clientId: null,
    projectId: null,
    billable: false,
    invoiceId: null,
    mileage: null,
    receiptRef: '',
    ...patch,
  }
}
function report(
  kind: BusinessReportKind,
  invoices: Invoice[],
  filters: Partial<BusinessReportFilters> = {},
  entries: Workspace['entries'] = [],
  expenses: Workspace['expenses'] = [],
) {
  return buildBusinessReport(kind, { ...base, invoices, entries, expenses }, today, {
    from: '',
    to: '',
    clientId: '',
    currency: '',
    ...filters,
  })
}
const paid = invoice('1', {
  payments: [payment('pay-1', '1', 10001, today, 'bank_transfer', 'Bank transfer')],
})
const unpaid = invoice('2')
const draft = invoice('3', { status: 'draft', number: undefined })
const euro = invoice('4', { currency: 'EUR' })
const prior = invoice('5', { design: { ...design, issueDate: '2025-01-01' } })
const other = invoice('6', { clientId: 'other', client: 'Other' })

test('Revenue by Client groups issued amounts including partial payments in one currency', () => {
  const partial = invoice('10', {
    clientId: 'other',
    client: 'Other',
    payments: [payment('pay-10', '10', 4000, today, 'card', 'Deposit')],
  })
  const invoices = [paid, unpaid, draft, euro, prior, other, partial]
  const r = report('revenue-by-client', invoices, { from: today, to: today })
  assert.equal(r.companyName, 'Studio')
  assert.deepEqual(r.availableCurrencies, ['USD', 'EUR'])
  assert.deepEqual(
    r.rows.map((row) => row.cells),
    [
      ['Agency', '2', '$200.02', '$100.01', '$100.01'],
      ['Other', '2', '$200.02', '$40.00', '$160.02'],
    ],
  )
  assert.deepEqual(r.totalsRow, ['Total', '4', '$400.04', '$140.01', '$260.03'])
  assert.deepEqual(
    r.summary.map((s) => s.value),
    ['$400.04', '$140.01', '$260.03', '2'],
  )
  assert.equal(report('revenue-by-client', invoices, { currency: 'EUR' }).totalsRow?.[2], '€100.01')
  assert.equal(report('revenue-by-client', [euro]).currency, 'EUR')
  assert.equal(report('revenue-by-client', invoices, { clientId: 'other' }).rows.length, 1)
})

test('Invoice Details tracks partial status (including overdue partials), $0 unpaid outstanding, paid/balance columns and adjustments', () => {
  const sent = invoice('7', { sentAt: today })
  const overdue = invoice('8', { sentAt: today, design: { ...design, dueDate: '2026-12-22' } })
  const partial = invoice('11', {
    sentAt: today,
    payments: [payment('pay-11', '11', 2500, today, 'bank_transfer', 'Deposit')],
  })
  const overduePartial = invoice('12', {
    sentAt: today,
    design: { ...design, dueDate: '2026-12-20' },
    payments: [payment('pay-12', '12', 3000, today, 'card', 'Late deposit')],
  })
  const zeroUnpaid = invoice('13', {
    design: { ...design, lineItems: [{ ...line, quantity: 1, rateCents: 0 }] },
    amountCents: 0,
  })
  const invoices = [paid, unpaid, draft, sent, overdue, partial, overduePartial, zeroUnpaid, euro]
  for (const [status, ids] of Object.entries({
    all: ['1', '2', '3', '7', '8', '11', '12', '13'],
    outstanding: ['2', '7', '8', '11', '12', '13'],
    paid: ['1'],
    partial: ['11', '12'],
    draft: ['3'],
    issued: ['2', '13'],
    sent: ['7'],
    overdue: ['8', '12'],
  })) {
    const r = report('invoice-details', invoices, { status })
    assert.deepEqual(
      r.rows.map((row) => row.href),
      ids.map((id) => '/invoices/' + id),
    )
  }
  assert.deepEqual(
    report('invoice-details', invoices).summary.map((s) => s.value),
    ['8', '$700.07', '$155.01', '$445.05'],
  )
  const discounted = invoice('9', {
    design: {
      ...design,
      discount: { type: 'percent', value: 10, label: 'Off' },
      tax: { label: 'Tax', rate: 8.25, taxNumber: 'A' },
    },
  })
  const r = report('invoice-details', [paid, discounted, partial])
  assert.deepEqual(r.rows[1].cells.slice(5, 11), ['$100.01', '$10.00', '$7.43', '$97.44', '$0.00', '$97.44'])
  assert.deepEqual(r.rows[2].cells.slice(4, 12), [
    'Partially paid',
    '$100.01',
    '$0.00',
    '$0.00',
    '$100.01',
    '$25.00',
    '$75.01',
    '',
  ])
  assert.deepEqual(r.totalsRow?.slice(5, 11), ['$300.03', '$10.00', '$7.43', '$297.46', '$125.01', '$172.45'])
  assert.equal(r.rows[0].cells[11], today)
})

test('Accounts Aging classifies remaining balances across bucket edges, including partial payments', () => {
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
  const partialOverdue = invoice('partial-aged', {
    design: { ...design, dueDate: addDaysIso(asOf, -10) },
    payments: [payment('pay-part', 'partial-aged', 4001, today)],
  })
  const r = report('accounts-aging', [paid, draft, euro, partialOverdue, ...invoices], {
    from: asOf,
    to: asOf,
  })
  assert.equal(r.periodLabel, 'As of ' + asOf)
  assert.deepEqual(r.totalsRow, ['Total', '$300.03', '$260.02', '$200.02', '$200.02', '$100.01', '$1,060.10'])
  assert.deepEqual(
    r.summary.map((s) => s.value),
    ['$1,060.10', '$300.03', '$760.07'],
  )
  assert.equal(report('accounts-aging', [unpaid]).periodLabel, 'As of ' + today)
})

test('Payments Collected reports individual ledger payments filtered by payment date', () => {
  const multi = invoice('5', {
    design: { ...design, issueDate: '2025-01-01' },
    payments: [
      payment('pay-a', '5', 4000, '2026-12-22', 'check', 'Deposit'),
      payment('pay-b', '5', 6001, today, 'bank_transfer', 'Final wire'),
    ],
  })
  const r = report('payments-collected', [multi, unpaid, draft], {
    from: today,
    to: today,
  })
  assert.deepEqual(r.rows, [
    {
      key: 'pay-b',
      href: '/invoices/5',
      invoiceId: '5',
      cells: [today, 'INV-5', 'Agency', 'Bank transfer', 'Final wire', '$60.01'],
    },
  ])
  assert.deepEqual(
    r.summary.map((s) => s.value),
    ['$60.01', '1'],
  )
  assert.equal(r.totalsRow?.at(-1), '$60.01')
  const all = report('payments-collected', [multi])
  assert.equal(all.rows.length, 2)
  assert.equal(all.rows[0].key, 'pay-a')
  assert.equal(all.rows[1].key, 'pay-b')
  assert.equal(all.rows[0].invoiceId, '5')
  assert.equal(all.rows[1].invoiceId, '5')
  assert.equal(all.totalsRow?.at(-1), '$100.01')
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
      notes.map((note, i) =>
        invoice(String(i), {
          payments: [payment('p-' + i, String(i), 10001, today, 'bank_transfer', note)],
        }),
      ),
    ),
  )
  assert(csv.startsWith('\ufeff"Paid date","Invoice #","Client","Method","Payment note","Amount"\r\n'))
  for (const note of notes.slice(0, -1)) assert(csv.includes('"\'' + note.replace('\r', '\r\n') + '"'))
  assert(csv.includes('"A, ""B""\r\nC"'))
  assert(csv.endsWith('"Total","","","","","$800.08"\r\n'))
})

test('Profit & Loss computes cash-basis gross income, categories, Mileage row, and prior-period comparison', () => {
  const curPaid = invoice('pnl-1', {
    payments: [payment('p-cur-1', 'pnl-1', 100000, '2026-06-15', 'bank_transfer', 'Milestone 1')],
  })
  const prevPaid = invoice('pnl-2', {
    payments: [payment('p-prev-1', 'pnl-2', 80000, '2025-06-15', 'bank_transfer', 'Prior year')],
  })
  const eurPaid = invoice('pnl-eur', {
    currency: 'EUR',
    payments: [payment('p-eur', 'pnl-eur', 50000, '2026-06-10')],
  })
  const exps: Expense[] = [
    expense('e1', {
      date: '2026-03-10',
      vendor: 'Cloudflare',
      category: 'Software & Hosting',
      amountCents: 15000,
      taxCents: 1200,
    }),
    expense('e2', {
      date: '2026-04-01',
      vendor: 'Linear',
      category: '  software   & hosting ',
      amountCents: 5000,
    }),
    expense('e3', {
      date: '2026-05-01',
      vendor: 'IRS',
      category: 'Taxes & Remittances',
      amountCents: 10000,
    }),
    expense('e4', {
      date: '2026-05-12',
      vendor: 'Onsite visit',
      category: 'Mileage',
      amountCents: 8700,
      mileage: { distanceHundredths: 12000, unit: 'mi', rateMills: 725 },
    }),
    expense('e5-prev', {
      date: '2025-03-10',
      vendor: 'Cloudflare',
      category: 'Software & Hosting',
      amountCents: 10000,
    }),
    expense('e6-eur', {
      date: '2026-05-15',
      vendor: 'Euro Host',
      category: 'Software & Hosting',
      amountCents: 9900,
      currency: 'EUR',
    }),
  ]

  const r = report(
    'profit-and-loss',
    [curPaid, prevPaid, draft, unpaid, eurPaid],
    { from: '2026-01-01', to: '2026-12-31' },
    [],
    exps,
  )
  assert.equal(r.subtitleNote, 'Cash basis · amounts including tax')
  assert.equal(r.footnote, '* Calculated from logged distance and rate, not a cash receipt.')
  assert.deepEqual(
    r.summary.map((s) => s.value),
    ['$1,000.00', '$387.00', '$613.00', '61.3%'],
  )
  assert.deepEqual(
    r.rows.map((row) => row.cells),
    [
      ['Income', '', '', ''],
      ['Collected invoice payments', '1', '$1,000.00', '100.0%'],
      ['Total income', '1', '$1,000.00', '100.0%'],
      ['Expenses', '', '', ''],
      ['Software & Hosting', '2', '$200.00', '20.0%'],
      ['Taxes & Remittances', '1', '$100.00', '10.0%'],
      ['Mileage *', '1', '$87.00', '8.7%'],
      ['Total expenses', '4', '$387.00', '38.7%'],
    ],
  )
  assert.deepEqual(r.totalsRow, ['Net profit', '', '$613.00', '61.3%'])

  // Prior-period comparison: zero/negative denominators show —
  const cmp = report(
    'profit-and-loss',
    [curPaid, prevPaid],
    { from: '2026-01-01', to: '2026-12-31', compare: 'prior' },
    [],
    exps,
  )
  assert.equal(cmp.columns.length, 5)
  assert.match(cmp.subtitleNote ?? '', /Prior period 2025-01-01 – 2025-12-31/)
  const softwareRow = cmp.rows.find((row) => row.cells[0] === 'Software & Hosting')
  assert.deepEqual(softwareRow?.cells, ['Software & Hosting', '$200.00', '$100.00', '+$100.00', '+100.0%'])
  const mileageRow = cmp.rows.find((row) => row.cells[0] === 'Mileage *')
  assert.deepEqual(mileageRow?.cells, ['Mileage *', '$87.00', '$0.00', '+$87.00', '—'])
  assert.deepEqual(cmp.totalsRow, ['Net profit', '$613.00', '$700.00', '-$87.00', '-12.4%'])

  // Negative numbers in right-aligned P&L CSV columns stay numeric, and P&L CSV includes subtitleNote + footnote (P2-S5).
  const csv = businessReportCsv(cmp)
  assert(csv.includes('"-12.4%"'), 'expected numeric percent without formula apostrophe')
  assert(csv.includes('"-$87.00"'), 'expected negative currency without formula apostrophe')
  assert(csv.includes('"+$100.00"'), 'expected positive currency change without formula apostrophe')
  assert(!csv.includes(`"'-12.4%"`))
  assert(!csv.includes(`"'-$87.00"`))
  assert(csv.includes('"Cash basis · amounts including tax · Prior period 2025-01-01 – 2025-12-31"'))
  assert(csv.includes('"* Calculated from logged distance and rate, not a cash receipt."'))
})

test('Profit & Loss client search parity, prior-only categories, zero-income/zero-prior, and Mileage category key uniqueness', () => {
  const clientPay = invoice('pnl-c', {
    payments: [payment('p-c', 'pnl-c', 50000, '2026-06-15')],
  })
  const exps: Expense[] = [
    expense('c-exp', {
      date: '2026-06-10',
      vendor: 'Airline',
      category: 'Travel',
      clientId: client.id,
      projectId: project.id,
      amountCents: 10000,
    }),
    expense('ov-exp', {
      date: '2026-06-11',
      vendor: 'Fastmail',
      category: 'Software & Hosting',
      amountCents: 2000,
    }),
    expense('prev-only', {
      date: '2025-06-10',
      vendor: 'Old Tool',
      category: 'Legacy Tools',
      amountCents: 5000,
    }),
    // Non-mileage cash expense using category "Mileage" alongside an actual calculated mileage expense (P2-S6).
    expense('cash-mileage', {
      date: '2026-06-12',
      vendor: 'Gas station',
      category: 'Mileage',
      amountCents: 4000,
    }),
    expense('calc-mileage', {
      date: '2026-06-13',
      vendor: 'Client drive',
      category: 'Mileage',
      amountCents: 8700,
      mileage: { distanceHundredths: 12000, unit: 'mi', rateMills: 725 },
    }),
  ]

  // P2-B1: Searching by client name includes BOTH client payments AND client expenses (excluding overhead).
  const byClientName = report(
    'profit-and-loss',
    [clientPay],
    { from: '2026-01-01', to: '2026-12-31', q: 'agency' },
    [],
    exps,
  )
  assert.deepEqual(
    byClientName.summary.map((s) => s.value),
    ['$500.00', '$100.00', '$400.00', '80.0%'],
  )

  // Prior-only category appears in comparison; unique keys even with cash "Mileage" + calculated "Mileage *".
  const cmp = report(
    'profit-and-loss',
    [clientPay],
    { from: '2026-01-01', to: '2026-12-31', compare: 'prior' },
    [],
    exps,
  )
  assert(
    cmp.rows.some((r) => r.cells[0] === 'Legacy Tools' && r.cells[1] === '$0.00' && r.cells[2] === '$50.00'),
  )
  const keys = cmp.rows.map((r) => r.key)
  assert.equal(new Set(keys).size, keys.length, 'P&L row keys must be unique')
  assert(keys.includes('cat-mileage') && keys.includes('row-mileage'))

  // Zero-income period has '—' margin; prior net = $0 gives '—' change %.
  const noIncome = report(
    'profit-and-loss',
    [],
    { from: '2026-01-01', to: '2026-12-31', compare: 'prior' },
    [],
    [exps[0]],
  )
  assert.equal(noIncome.summary[3].value, '—')
  assert.equal(noIncome.totalsRow?.[4], '—')

  // Tiny negative change rounding to -0.0% normalizes to 0.0%.
  const nearEqual = report(
    'profit-and-loss',
    [
      invoice('ne-cur', { payments: [payment('p-ne1', 'ne-cur', 99999, '2026-06-15')] }),
      invoice('ne-prev', { payments: [payment('p-ne2', 'ne-prev', 100000, '2025-06-15')] }),
    ],
    { from: '2026-01-01', to: '2026-12-31', compare: 'prior' },
    [],
    [],
  )
  assert.equal(nearEqual.totalsRow?.[4], '0.0%')
})

test('Profit & Loss shows em-dash for change % when prior net profit is negative', () => {
  const prevLossExp = expense('loss-prev', {
    date: '2025-05-01',
    category: 'Software & Hosting',
    amountCents: 50000,
  })
  const curProfitInv = invoice('cur-ok', {
    payments: [payment('p-ok', 'cur-ok', 40000, '2026-05-01')],
  })
  const cmp = report(
    'profit-and-loss',
    [curProfitInv],
    { from: '2026-01-01', to: '2026-12-31', compare: 'prior' },
    [],
    [prevLossExp],
  )
  assert.deepEqual(cmp.totalsRow, ['Net profit', '$400.00', '-$500.00', '+$900.00', '—'])
})

test('CSV numeric allowlist permits signed money/percent while escaping formula and cell-reference shapes (P2-S2)', () => {
  const safeRight = [
    '-$87.00',
    '+$100.00',
    '-CA$100.00',
    '-A$500.00',
    '-12.4%',
    'CHF 1,234.56',
    '-CHF 1,234.56',
  ]
  const unsafeRight = [
    '-A1',
    '+A1',
    '-A$500',
    '-1*AB',
    '-1&A',
    '+C|X!1',
    '-1+1',
    '=HYPERLINK("x")',
    '@SUM(A1)',
  ]
  const synthetic = {
    kind: 'profit-and-loss' as const,
    title: 'Test',
    companyName: 'Studio',
    periodLabel: '2026',
    currency: 'USD',
    availableCurrencies: ['USD'],
    summary: [],
    columns: [
      { label: 'Text', align: 'left' as const },
      { label: 'Value', align: 'right' as const },
    ],
    rows: [
      ...safeRight.map((v, i) => ({ key: 's' + i, cells: ['Safe', v] })),
      ...unsafeRight.map((v, i) => ({ key: 'u' + i, cells: [v, v] })),
    ],
  }
  const csv = businessReportCsv(synthetic)
  for (const ok of safeRight) {
    assert(csv.includes(`"Safe","${ok}"`), `expected safe numeric cell unescaped: ${ok}`)
  }
  for (const bad of unsafeRight) {
    const escaped = `"'${bad.replaceAll('"', '""')}"`
    assert(csv.includes(`${escaped},${escaped}`), `expected formula/ref escaped in both columns: ${bad}`)
  }
})

test('Expense Details filters by category, client/overhead, billing status, dates, currency, and escapes CSV formulas', () => {
  const billedInv = invoice('inv-exp', { number: 'INV-0077', expenseIds: ['e-billed'] })
  const draftInv = invoice('inv-draft', { status: 'draft', number: undefined, expenseIds: ['e-draft'] })
  const exps: Expense[] = [
    expense('e-unbilled', {
      date: '2026-05-10',
      vendor: 'Delta Air',
      category: 'Travel',
      clientId: client.id,
      projectId: project.id,
      billable: true,
      amountCents: 45000,
      taxCents: 3500,
      description: 'Client kickoff flight',
    }),
    expense('e-billed', {
      date: '2026-05-08',
      vendor: 'Onsite drive',
      category: 'Mileage',
      clientId: client.id,
      billable: true,
      invoiceId: billedInv.id,
      amountCents: 8700,
      taxCents: 0,
      mileage: { distanceHundredths: 12000, unit: 'mi', rateMills: 725 },
      description: 'Round trip',
    }),
    expense('e-draft', {
      date: '2026-05-05',
      vendor: 'Hotel',
      category: 'Travel',
      clientId: client.id,
      billable: true,
      invoiceId: draftInv.id,
      amountCents: 20000,
      taxCents: 2000,
    }),
    expense('e-overhead', {
      date: '2026-05-01',
      vendor: '=HYPERLINK("x")',
      category: 'Software & Hosting',
      description: '-1+1 @x',
      amountCents: 5000,
      taxCents: 0,
    }),
    expense('e-eur', {
      date: '2026-05-02',
      vendor: 'Euro Host',
      category: 'Software & Hosting',
      currency: 'EUR',
      amountCents: 9900,
      taxCents: 0,
    }),
  ]

  const all = report('expense-details', [billedInv, draftInv], {}, [], exps)
  assert.equal(all.columns.length, 9)
  assert.equal(all.rows.length, 4)
  assert.deepEqual(all.availableCurrencies, ['USD', 'EUR'])
  assert.deepEqual(
    all.summary.map((s) => s.value),
    ['$787.00', '$450.00', '$287.00', '$55.00'],
  )
  assert.deepEqual(all.totalsRow, ['Total', '', '', '', '', '', '', '$55.00', '$787.00'])
  assert.equal(all.rows[1].invoiceId, billedInv.id)
  assert.equal(all.rows[1].cells[5], 'Billed')
  assert.equal(all.rows[1].cells[6], 'INV-0077')
  assert.match(all.rows[1].cells[4], /120 mi @ \$0\.725\/mi · Round trip/)
  assert.equal(all.rows[2].cells[5], 'On draft')

  const expCsv = businessReportCsv(all)
  assert(expCsv.includes(`"'=HYPERLINK(""x"")"`))
  assert(expCsv.includes(`"'-1+1 @x"`))

  const eurOnly = report('expense-details', [billedInv, draftInv], { currency: 'EUR' }, [], exps)
  assert.equal(eurOnly.rows.length, 1)
  assert.equal(eurOnly.totalsRow?.[8], '€99.00')

  const dateBounded = report(
    'expense-details',
    [billedInv, draftInv],
    { from: '2026-05-06', to: '2026-05-09' },
    [],
    exps,
  )
  assert.equal(dateBounded.rows.length, 1)
  assert.equal(dateBounded.rows[0].cells[1], 'Onsite drive')

  const overheadOnly = report('expense-details', [billedInv, draftInv], { clientId: 'overhead' }, [], exps)
  assert.equal(overheadOnly.rows.length, 1)
  assert.equal(overheadOnly.rows[0].cells[1], '=HYPERLINK("x")')

  const travelOnly = report('expense-details', [billedInv, draftInv], { category: 'travel' }, [], exps)
  assert.equal(travelOnly.rows.length, 2)

  const unbilledOnly = report(
    'expense-details',
    [billedInv, draftInv],
    { billingStatus: 'unbilled' },
    [],
    exps,
  )
  assert.equal(unbilledOnly.rows.length, 1)
  assert.equal(unbilledOnly.rows[0].cells[1], 'Delta Air')

  const billedOnly = report('expense-details', [billedInv, draftInv], { billingStatus: 'billed' }, [], exps)
  assert.equal(billedOnly.rows.length, 2)

  const nonBillableOnly = report(
    'expense-details',
    [billedInv, draftInv],
    { billingStatus: 'non-billable' },
    [],
    exps,
  )
  assert.equal(nonBillableOnly.rows.length, 1)
})
