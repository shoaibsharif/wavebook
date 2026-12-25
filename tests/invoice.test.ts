import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_BILLING,
  buildDuplicateDesign,
  buildInitialDesign,
  computeInvoiceBreakdown,
  computeInvoiceTotals,
  computeLineCents,
  invoiceDisplayStatus,
  invoiceDueNote,
  invoicePaymentSummary,
  isLineTaxable,
  isValidLogoDataUrl,
  money,
  monthLabel,
  paymentMethodLabel,
  resolveInvoiceDesign,
} from '../src/lib/invoice'
import { buildInitialRecurringTemplate } from '../src/lib/recurring'
import type { Invoice } from '../src/lib/types'
import { billing, client, line } from './fixtures'

const today = '2024-02-22'
const design = buildInitialDesign({ client, billing, today, lineItems: [line] })
const invoice: Invoice = {
  id: 'i',
  revision: 1,
  clientId: 'c',
  client: client.name,
  status: 'draft',
  activeLink: false,
  paymentLinkMode: 'inherit',
  paymentUrl: '',
  remindersPaused: false,
  currency: 'EUR',
  showHours: true,
  business: 'Studio',
  details: '',
  design,
  amountCents: 15000,
  paidTotalCents: 0,
  balanceDueCents: 15000,
  payments: [],
  entryIds: [],
  expenseIds: [],
}
test('initial design copies billing defaults and client terms including due on receipt', () => {
  assert.equal(design.dueDate, '2024-02-29')
  assert.equal(design.billTo, 'Agency\nMain Street\naccounts@example.org')
  assert.equal(design.template, 'plain')
  assert.equal(design.headerStyle, 'plain')
  assert.equal(design.accent, '#1e293b')
  assert.equal(buildInitialDesign({ client: null, billing: DEFAULT_BILLING, today }).dueDate, '2024-03-07')
  const custom = buildInitialDesign({
    client: { ...client, paymentTermsDays: 0 },
    billing: {
      ...billing,
      defaultTemplate: 'classic',
      defaultFont: 'mono',
      defaultNotes: 'Thank you',
      defaultTaxRate: 8.25,
    },
    today,
  })
  assert.equal(custom.dueDate, today)
  assert.equal(custom.template, 'classic')
  assert.equal(custom.font, 'mono')
  assert.equal(custom.notes, 'Thank you')
  assert.equal(custom.tax.rate, 8.25)
  assert.equal(resolveInvoiceDesign({ ...invoice, design: { ...design, billTo: '' } }).billTo, client.name)
})

test('quantities use exact decimals, then minutes and explicit amount take precedence', () => {
  assert.equal(computeLineCents({ ...line, quantity: 1.005, rateCents: 100 }), 101)
  assert.equal(computeLineCents({ ...line, quantity: 5e-8, rateCents: 10000000 }), 1)
  assert.equal(computeLineCents({ ...line, minutes: 1, quantity: 0.0167, rateCents: 999999 }), 16667)
  assert.equal(computeLineCents({ ...line, minutes: 90, amountOverrideCents: 0 }), 0)
})

test('discount precedes tax, each rounds once, fixed cents cannot exceed subtotal', () => {
  const tax = { ...design.tax, rate: 8.25 }
  assert.deepEqual(computeInvoiceTotals([line], { type: 'percent', value: 12.5, label: '' }, tax), {
    subtotalCents: 15000,
    discountCents: 1875,
    taxCents: 1083,
    totalCents: 14208,
  })
  assert.deepEqual(computeInvoiceTotals([line], { type: 'fixed', value: 20000, label: '' }, tax), {
    subtotalCents: 15000,
    discountCents: 15000,
    taxCents: 0,
    totalCents: 0,
  })
  assert.equal(
    computeInvoiceTotals([line], { type: 'fixed', value: 400, label: '' }, design.tax).totalCents,
    14600,
  )
  assert.equal(
    computeInvoiceTotals([{ ...line, amountOverrideCents: 10000 }], design.discount, { ...tax, rate: 1.005 })
      .taxCents,
    101,
  )
})

test('display states prioritize paid, overdue, partial, sent and issued with inclusive due date', () => {
  const issued: Invoice = { ...invoice, status: 'issued', issuedAt: today + 'T12:00:00Z', number: 'INV-1' }
  const sent = { ...issued, sentAt: issued.issuedAt }
  const partial: Invoice = {
    ...sent,
    paidTotalCents: 5000,
    balanceDueCents: 10000,
    payments: [
      { id: 'p1', invoiceId: 'i', amountCents: 5000, paidAt: today, method: 'bank_transfer', note: '' },
    ],
  }
  const paid: Invoice = {
    ...sent,
    paidAt: '2024-02-28',
    paidTotalCents: 15000,
    balanceDueCents: 0,
    payments: [
      { id: 'p1', invoiceId: 'i', amountCents: 5000, paidAt: today, method: 'bank_transfer', note: '' },
      { id: 'p2', invoiceId: 'i', amountCents: 10000, paidAt: '2024-02-28', method: 'card', note: '' },
    ],
  }
  assert.equal(invoiceDisplayStatus(invoice, '2024-03-01'), 'draft')
  assert.equal(invoiceDisplayStatus(issued, today), 'issued')
  assert.equal(invoiceDisplayStatus(sent, design.dueDate), 'sent')
  assert.equal(invoiceDisplayStatus(partial, today), 'partial')
  assert.equal(invoiceDisplayStatus(partial, design.dueDate), 'partial')
  assert.equal(invoiceDisplayStatus(partial, '2024-03-01'), 'overdue')
  assert.equal(invoiceDisplayStatus(sent, '2024-03-01'), 'overdue')
  assert.equal(invoiceDisplayStatus(paid, '2024-03-01'), 'paid')
  assert.deepEqual(invoicePaymentSummary(partial), {
    state: 'partial',
    paidTotalCents: 5000,
    balanceDueCents: 10000,
  })
  assert.deepEqual(invoicePaymentSummary(paid), {
    state: 'paid',
    paidTotalCents: 15000,
    balanceDueCents: 0,
    paidAt: '2024-02-28',
  })
  // Out-of-order / backdated payments still derive paidAt from the latest date.
  assert.equal(
    invoicePaymentSummary({
      amountCents: 15000,
      payments: [
        { id: 'p2', invoiceId: 'i', amountCents: 10000, paidAt: '2024-02-28', method: 'card', note: '' },
        {
          id: 'p1',
          invoiceId: 'i',
          amountCents: 5000,
          paidAt: '2024-02-20',
          method: 'bank_transfer',
          note: '',
        },
      ],
    }).paidAt,
    '2024-02-28',
  )
  assert.equal(paymentMethodLabel('bank_transfer'), 'Bank transfer')
  assert.equal(paymentMethodLabel(''), '')
  assert.equal(invoiceDueNote(sent, today), 'Due in 7 days')
  assert.equal(invoiceDueNote(partial, design.dueDate), 'Due today')
  assert.equal(invoiceDueNote(sent, '2024-03-01'), '1 day overdue')
  assert.equal(invoiceDueNote(paid, '2024-03-01'), 'Paid')
})

test('logo accepts bounded base64 PNG and JPEG only', () => {
  const prefix = 'data:image/png;base64,'
  assert(isValidLogoDataUrl(prefix + 'a'.repeat(350000 - prefix.length)))
  assert(isValidLogoDataUrl('data:image/jpeg;base64,YQ=='))
  for (const value of [
    prefix + 'a'.repeat(350001 - prefix.length),
    'data:image/svg+xml;base64,YQ==',
    prefix + 'bad!',
    prefix,
    'https://example.org/logo.png',
  ])
    assert(!isValidLogoDataUrl(value))
})

test('labels are stable across time zones', () => {
  assert.equal(money(12345, 'USD'), '$123.45')
  assert.equal(monthLabel('2026-12'), 'December 2026')
})

test('duplicate design assigns fresh line IDs, clears custom number, and recalculates dates', () => {
  let seq = 0
  const source = {
    ...design,
    customNumber: 'INV-0099',
    issueDate: '2024-01-01',
    dueDate: '2024-01-08',
    discount: { type: 'percent' as const, value: 15, label: 'VIP' },
    tax: { rate: 10, label: 'VAT', taxNumber: 'EU-1' },
    notes: 'Repeat project',
    lineItems: [line, { ...line, id: 'l2', title: 'QA' }],
  }
  const duplicated = buildDuplicateDesign(source, {
    client,
    billing,
    today: '2026-06-01',
    newLineId: () => 'fresh-' + ++seq,
  })
  assert.equal(duplicated.customNumber, '')
  assert.equal(duplicated.issueDate, '2026-06-01')
  assert.equal(duplicated.dueDate, '2026-06-08')
  assert.deepEqual(
    duplicated.lineItems.map((item) => item.id),
    ['fresh-1', 'fresh-2'],
  )
  assert.deepEqual(duplicated.discount, source.discount)
  assert.deepEqual(duplicated.tax, source.tax)
  assert.equal(duplicated.notes, 'Repeat project')
  assert.notEqual(duplicated.discount, source.discount)
  assert.notEqual(duplicated.tax, source.tax)
  assert.equal(
    buildDuplicateDesign(source, { client: null, billing, today: '2026-06-01' }).dueDate,
    '2026-06-15',
  )
})

test('non-taxable lines exclude tax and allocate percent and fixed discounts proportionally', () => {
  const tax = { label: 'Sales Tax', rate: 10, taxNumber: 'T-1' }
  const consulting = { ...line, id: 't1', quantity: 1, rateCents: 100000 } // $1,000.00 taxable (default)
  const airfare = {
    ...line,
    id: 'e1',
    title: 'Travel: Airline',
    quantity: 1,
    rateCents: 20000,
    taxable: false,
    kind: 'expense' as const,
    expenseId: 'exp-1',
  } // $200.00 non-taxable

  assert.equal(isLineTaxable(consulting), true)
  assert.equal(isLineTaxable(airfare), false)
  assert.equal(isLineTaxable({ kind: 'expense' }), false)
  assert.equal(isLineTaxable({ kind: 'expense', taxable: true }), true)

  // Proportional fixed discount rounding edge case (100¢ taxable, 120¢ exempt, 101¢ fixed discount, 10% tax).
  // 101 * 100 / 220 = 45.909 -> rounds half-up to 46¢ off taxable -> taxable base 54¢ -> 10% tax 5.4¢ -> 5¢.
  assert.deepEqual(
    computeInvoiceBreakdown(
      [
        { ...line, id: 'r1', quantity: 1, rateCents: 100 },
        { ...line, id: 'r2', quantity: 1, rateCents: 120, taxable: false },
      ],
      { type: 'fixed', value: 101, label: 'Adj' },
      tax,
    ),
    {
      subtotalCents: 220,
      taxableSubtotalCents: 100,
      nonTaxableSubtotalCents: 120,
      discountCents: 101,
      taxableBaseCents: 54,
      taxCents: 5,
      totalCents: 124,
    },
  )

  // Zero subtotal with fixed discount clamps cleanly without divide-by-zero.
  assert.deepEqual(
    computeInvoiceBreakdown(
      [{ ...line, id: 'z1', quantity: 1, rateCents: 0 }],
      { type: 'fixed', value: 500, label: 'Credit' },
      tax,
    ),
    {
      subtotalCents: 0,
      taxableSubtotalCents: 0,
      nonTaxableSubtotalCents: 0,
      discountCents: 0,
      taxableBaseCents: 0,
      taxCents: 0,
      totalCents: 0,
    },
  )

  // No discount: tax applies only to $1,000.00 ($100.00), not to $200.00 reimbursement.
  assert.deepEqual(
    computeInvoiceBreakdown([consulting, airfare], { type: 'none', value: 0, label: '' }, tax),
    {
      subtotalCents: 120000,
      taxableSubtotalCents: 100000,
      nonTaxableSubtotalCents: 20000,
      discountCents: 0,
      taxableBaseCents: 100000,
      taxCents: 10000,
      totalCents: 130000,
    },
  )

  // Expenses-only invoice: zero tax even when invoice tax rate is non-zero.
  assert.deepEqual(computeInvoiceTotals([airfare], { type: 'none', value: 0, label: '' }, tax), {
    subtotalCents: 20000,
    discountCents: 0,
    taxCents: 0,
    totalCents: 20000,
  })

  // Percent discount (10% of $1,200 = $120): proportionally $100 off taxable ($900 base -> $90 tax), $20 off non-taxable.
  assert.deepEqual(
    computeInvoiceBreakdown([consulting, airfare], { type: 'percent', value: 10, label: 'VIP' }, tax),
    {
      subtotalCents: 120000,
      taxableSubtotalCents: 100000,
      nonTaxableSubtotalCents: 20000,
      discountCents: 12000,
      taxableBaseCents: 90000,
      taxCents: 9000,
      totalCents: 117000,
    },
  )

  // Fixed discount ($120 off $1,200): identical proportional allocation ($100 off taxable -> $900 base -> $90 tax).
  assert.deepEqual(
    computeInvoiceBreakdown([consulting, airfare], { type: 'fixed', value: 12000, label: 'Credit' }, tax),
    {
      subtotalCents: 120000,
      taxableSubtotalCents: 100000,
      nonTaxableSubtotalCents: 20000,
      discountCents: 12000,
      taxableBaseCents: 90000,
      taxCents: 9000,
      totalCents: 117000,
    },
  )

  // Fixed discount exceeding subtotal clamps cleanly to zero tax and zero total.
  assert.deepEqual(
    computeInvoiceBreakdown([consulting, airfare], { type: 'fixed', value: 999999, label: 'Comp' }, tax),
    {
      subtotalCents: 120000,
      taxableSubtotalCents: 100000,
      nonTaxableSubtotalCents: 20000,
      discountCents: 120000,
      taxableBaseCents: 0,
      taxCents: 0,
      totalCents: 0,
    },
  )

  // Duplicating an invoice omits kind === 'expense' lines while preserving manual non-taxable flags.
  const manualExempt = { ...line, id: 'm1', title: 'Exempt service', taxable: false }
  const dupMixed = buildDuplicateDesign(
    { ...design, lineItems: [consulting, airfare, manualExempt] },
    { client, billing, today: '2026-06-01' },
  )
  assert.equal(dupMixed.lineItems.length, 2)
  assert.equal(dupMixed.lineItems[0].title, 'Strategy')
  assert.equal(dupMixed.lineItems[1].title, 'Exempt service')
  assert.equal(dupMixed.lineItems[1].taxable, false)
  assert(!('kind' in dupMixed.lineItems[0]) && !('expenseId' in dupMixed.lineItems[0]))

  // Duplicating an expenses-only invoice produces one blank editable line rather than 0 lines.
  const dupOnlyExpense = buildDuplicateDesign(
    { ...design, lineItems: [airfare] },
    { client, billing, today: '2026-06-01' },
  )
  assert.equal(dupOnlyExpense.lineItems.length, 1)
  assert.equal(dupOnlyExpense.lineItems[0].title, '')
  assert.equal(dupOnlyExpense.lineItems[0].rateCents, 0)

  // includeExpenseLines materializes taxable: false before stripping kind when taxable was omitted.
  const implicitExempt = { ...line, id: 'e2', kind: 'expense' as const, expenseId: 'exp-2' }
  const dupKeepExpense = buildDuplicateDesign(
    { ...design, lineItems: [implicitExempt] },
    { client, billing, today: '2026-06-01', includeExpenseLines: true },
  )
  assert.equal(dupKeepExpense.lineItems[0].taxable, false)
  assert(!('kind' in dupKeepExpense.lineItems[0]) && !('expenseId' in dupKeepExpense.lineItems[0]))

  // buildInitialRecurringTemplate falls back to a blank editable line when all provided lines are expense lines.
  const recTemplate = buildInitialRecurringTemplate({ client, billing, today, lineItems: [airfare] })
  assert.equal(recTemplate.lineItems.length, 1)
  assert.equal(recTemplate.lineItems[0].title, '')
  assert.equal(recTemplate.lineItems[0].rateCents, 0)
})
