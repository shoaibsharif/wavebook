import { daysBetweenIso, priorDateRange } from './date-ranges'
import {
  EXPENSE_DISPLAY_STATUS_LABELS,
  expenseDisplayStatus,
  expenseLookup,
  expenseStatus,
  formatMileageSummary,
  normalizeCategory,
} from './expense'
import {
  computeInvoiceBreakdown,
  computeInvoiceTotals,
  INVOICE_STATUS_LABELS,
  invoiceDisplayStatus,
  invoicePaymentSummary,
  paymentMethodLabel,
} from './invoice'
import { entryBillableCents, formatHMM, resolveEntryRate } from './time'
import type { Client, Invoice, Workspace } from './types'

export const REPORT_CATALOG = [
  {
    id: 'revenue-by-client',
    group: 'Billing and payments',
    title: 'Revenue by Client',
    description: 'Compare billed, collected and outstanding amounts by client.',
  },
  {
    id: 'invoice-details',
    group: 'Billing and payments',
    title: 'Invoice Details',
    description: 'Review invoice dates, statuses, discounts, taxes and totals.',
  },
  {
    id: 'accounts-aging',
    group: 'Billing and payments',
    title: 'Accounts Aging',
    description: 'See what each client owes and how long payments are overdue.',
  },
  {
    id: 'payments-collected',
    group: 'Billing and payments',
    title: 'Payments Collected',
    description: 'Track payments by date, invoice and client.',
  },
  {
    id: 'tax-summary',
    group: 'Billing and payments',
    title: 'Sales Tax Summary',
    description: 'Break down taxable sales and tax collected by rate and tax number.',
  },
  {
    id: 'profit-and-loss',
    group: 'Expenses and profit',
    title: 'Profit & Loss',
    description: 'Compare collected income against expenses and mileage by category.',
  },
  {
    id: 'expense-details',
    group: 'Expenses and profit',
    title: 'Expense Details',
    description: 'Review expenses, mileage, receipts, tax and billing status.',
  },
  {
    id: 'time-entry-details',
    group: 'Time tracking',
    title: 'Time Entry Details',
    description: 'Review hours, billing status and estimated value for each entry.',
  },
] as const

export const invoiceStatuses = {
  all: 'All statuses',
  ...INVOICE_STATUS_LABELS,
  outstanding: 'Outstanding',
}
export const billingStatuses = {
  all: 'All statuses',
  unbilled: 'Unbilled',
  billed: 'Billed',
  'non-billable': 'Non-Billable',
}

export type BusinessReportKind = (typeof REPORT_CATALOG)[number]['id']
export type BusinessReportFilters = {
  from: string
  to: string
  clientId: string
  currency: string
  status?: string
  billingStatus?: string
  category?: string
  compare?: 'prior'
  q?: string
}
export type BusinessReportRow = {
  key: string
  cells: string[]
  href?: string
  invoiceId?: string
  emphasis?: 'section' | 'subtotal'
}
export type BusinessReport = {
  kind: BusinessReportKind
  title: string
  companyName: string
  periodLabel: string
  subtitleNote?: string
  footnote?: string
  currency: string
  availableCurrencies: string[]
  summary: { label: string; value: string }[]
  columns: { label: string; align: 'left' | 'right' }[]
  rows: BusinessReportRow[]
  totalsRow?: string[]
}

const left = (label: string) => ({ label, align: 'left' as const })
const right = (label: string) => ({ label, align: 'right' as const })
const metric = (label: string, value: string | number) => ({ label, value: String(value) })
const issueDate = (invoice: Invoice) => invoice.design.issueDate || invoice.issuedAt?.slice(0, 10) || ''
const invoiceNumber = (invoice: Invoice) => invoice.number || invoice.design.customNumber || 'Draft'
const clientName = (invoice: Invoice) => invoice.client || invoice.design.billTo.split('\n')[0] || 'No client'
const clientKey = (invoice: Invoice) => invoice.clientId ?? 'standalone:' + clientName(invoice)
const linkedRow = (invoice: Invoice, cells: string[], key = invoice.id): BusinessReportRow => ({
  key,
  href: '/invoices/' + invoice.id,
  invoiceId: invoice.id,
  cells,
})

function inRange(date: string, { from, to }: { from: string; to: string }) {
  return (!from || date >= from) && (!to || (!!date && date <= to))
}

function period({ from, to }: BusinessReportFilters) {
  if (from && to) return from + ' – ' + to
  if (from) return 'From ' + from
  if (to) return 'Through ' + to
  return 'All time'
}

type Table = Pick<BusinessReport, 'summary' | 'columns' | 'rows' | 'totalsRow' | 'subtitleNote' | 'footnote'>
type Money = (cents: number) => string

function revenue(invoices: Invoice[], money: Money): Table {
  const groups = new Map<string, { name: string; count: number; billed: number; paid: number }>()
  let billed = 0,
    paid = 0
  for (const invoice of invoices) {
    const key = clientKey(invoice)
    const group = groups.get(key) ?? { name: clientName(invoice), count: 0, billed: 0, paid: 0 }
    const { paidTotalCents } = invoicePaymentSummary(invoice)
    group.count++
    group.billed += invoice.amountCents
    billed += invoice.amountCents
    group.paid += paidTotalCents
    paid += paidTotalCents
    groups.set(key, group)
  }
  const cells = (name: string, count: number, total: number, collected: number) => [
    name,
    String(count),
    money(total),
    money(collected),
    money(total - collected),
  ]
  return {
    columns: [left('Client'), right('Invoices'), right('Billed'), right('Paid'), right('Outstanding')],
    summary: [
      metric('Total billed', money(billed)),
      metric('Collected', money(paid)),
      metric('Outstanding', money(billed - paid)),
      metric('Clients', groups.size),
    ],
    rows: Array.from(groups, ([key, g]) => ({ key, cells: cells(g.name, g.count, g.billed, g.paid) })),
    totalsRow: cells('Total', invoices.length, billed, paid),
  }
}

function invoiceDetails(invoices: Invoice[], money: Money, today: string, status = 'all'): Table {
  let subtotal = 0,
    discount = 0,
    tax = 0,
    total = 0,
    paid = 0,
    outstanding = 0
  const rows: BusinessReportRow[] = []
  for (const invoice of invoices) {
    const display = invoiceDisplayStatus(invoice, today)
    const summary = invoicePaymentSummary(invoice)
    const unpaid = invoice.status === 'issued' && summary.state !== 'paid'
    if (
      status === 'outstanding'
        ? !unpaid
        : status === 'partial'
          ? summary.state !== 'partial'
          : status !== 'all' && status !== display
    )
      continue
    const d = invoice.design
    const totals = computeInvoiceTotals(d.lineItems, d.discount, d.tax)
    subtotal += totals.subtotalCents
    discount += totals.discountCents
    tax += totals.taxCents
    total += invoice.amountCents
    paid += summary.paidTotalCents
    if (invoice.status === 'issued') outstanding += summary.balanceDueCents
    rows.push(
      linkedRow(invoice, [
        invoiceNumber(invoice),
        clientName(invoice),
        issueDate(invoice),
        d.dueDate,
        invoiceStatuses[display],
        money(totals.subtotalCents),
        money(totals.discountCents),
        money(totals.taxCents),
        money(invoice.amountCents),
        money(summary.paidTotalCents),
        invoice.status === 'issued' ? money(summary.balanceDueCents) : '—',
        summary.paidAt?.slice(0, 10) ?? '',
      ]),
    )
  }
  return {
    columns: [
      left('Invoice #'),
      left('Client'),
      left('Issue date'),
      left('Due date'),
      left('Status'),
      right('Subtotal'),
      right('Discount'),
      right('Tax'),
      right('Total'),
      right('Paid'),
      right('Balance'),
      left('Paid date'),
    ],
    summary: [
      metric('Invoices', rows.length),
      metric('Total', money(total)),
      metric('Paid', money(paid)),
      metric('Outstanding', money(outstanding)),
    ],
    rows,
    totalsRow: [
      'Total',
      '',
      '',
      '',
      '',
      money(subtotal),
      money(discount),
      money(tax),
      money(total),
      money(paid),
      money(outstanding),
      '',
    ],
  }
}

function aging(invoices: Invoice[], money: Money, asOf: string): Table {
  const groups = new Map<string, { name: string; amounts: number[] }>()
  const totals = [0, 0, 0, 0, 0, 0]
  for (const invoice of invoices) {
    const { balanceDueCents } = invoicePaymentSummary(invoice)
    if (balanceDueCents <= 0) continue
    const key = clientKey(invoice)
    const group = groups.get(key) ?? { name: clientName(invoice), amounts: [0, 0, 0, 0, 0, 0] }
    const due = invoice.design.dueDate
    const days = due ? daysBetweenIso(due, asOf) : 0
    const bucket = days <= 0 ? 0 : Math.min(4, Math.ceil(days / 30))
    for (const amounts of [group.amounts, totals]) {
      amounts[bucket] += balanceDueCents
      amounts[5] += balanceDueCents
    }
    groups.set(key, group)
  }
  return {
    columns: [
      left('Client'),
      right('Current'),
      right('1–30 days'),
      right('31–60 days'),
      right('61–90 days'),
      right('90+ days'),
      right('Total outstanding'),
    ],
    summary: [
      metric('Total outstanding', money(totals[5])),
      metric('Current', money(totals[0])),
      metric('Overdue', money(totals[5] - totals[0])),
    ],
    rows: Array.from(groups, ([key, g]) => ({ key, cells: [g.name, ...g.amounts.map(money)] })),
    totalsRow: ['Total', ...totals.map(money)],
  }
}

function payments(
  invoices: Invoice[],
  money: Money,
  filters: BusinessReportFilters,
  matches: (...values: string[]) => boolean,
): Table {
  const items: { date: string; amountCents: number; row: BusinessReportRow }[] = []
  let total = 0
  for (const invoice of invoices) {
    const number = invoiceNumber(invoice)
    const client = clientName(invoice)
    for (const payment of invoice.payments) {
      const date = payment.paidAt.slice(0, 10)
      const method = paymentMethodLabel(payment.method)
      if (!inRange(date, filters) || !matches(client, number, method, payment.note)) continue
      total += payment.amountCents
      items.push({
        date,
        amountCents: payment.amountCents,
        row: linkedRow(
          invoice,
          [date, number, client, method, payment.note, money(payment.amountCents)],
          payment.id,
        ),
      })
    }
  }
  items.sort((a, b) => a.date.localeCompare(b.date))
  return {
    columns: [
      left('Paid date'),
      left('Invoice #'),
      left('Client'),
      left('Method'),
      left('Payment note'),
      right('Amount'),
    ],
    summary: [metric('Total collected', money(total)), metric('Payments', items.length)],
    rows: items.map((item) => item.row),
    totalsRow: ['Total', '', '', '', '', money(total)],
  }
}

function taxSummary(invoices: Invoice[], money: Money): Table {
  const groups = new Map<
    string,
    { label: string; rate: number; taxNumber: string; count: number; sales: number; tax: number }
  >()
  let sales = 0,
    tax = 0,
    count = 0
  for (const { design: d } of invoices) {
    if (!d.tax.rate) continue
    const { taxableBaseCents, taxCents } = computeInvoiceBreakdown(d.lineItems, d.discount, d.tax)
    const { rate, taxNumber } = d.tax
    const label = d.tax.label || 'Tax'
    const key = JSON.stringify([label, rate, taxNumber])
    const group = groups.get(key) ?? { label, rate, taxNumber, count: 0, sales: 0, tax: 0 }
    group.count++
    group.sales += taxableBaseCents
    group.tax += taxCents
    groups.set(key, group)
    count++
    sales += taxableBaseCents
    tax += taxCents
  }
  return {
    columns: [
      left('Tax name'),
      right('Rate'),
      left('Tax number'),
      right('Invoices'),
      right('Taxable sales'),
      right('Tax collected'),
    ],
    summary: [metric('Taxable sales', money(sales)), metric('Total tax collected', money(tax))],
    rows: Array.from(groups, ([key, g]) => ({
      key,
      cells: [g.label, g.rate + '%', g.taxNumber, String(g.count), money(g.sales), money(g.tax)],
    })),
    totalsRow: ['Total', '', '', String(count), money(sales), money(tax)],
  }
}

function timeDetails(
  state: Workspace,
  clients: Map<string, Client>,
  money: Money,
  filters: BusinessReportFilters,
  matches: (...values: string[]) => boolean,
): Table {
  const projects = new Map(state.projects.map((p) => [p.id, p]))
  const services = new Map(state.services.map((s) => [s.id, s]))
  const rows: BusinessReportRow[] = []
  let minutes = 0,
    billed = 0,
    unbilled = 0,
    value = 0
  for (const e of state.entries) {
    if (!inRange(e.date, filters) || (filters.clientId && (e.clientId ?? 'internal') !== filters.clientId))
      continue
    const status = e.invoiceId ? 'billed' : e.billable ? 'unbilled' : 'non-billable'
    if (filters.billingStatus && filters.billingStatus !== 'all' && filters.billingStatus !== status) continue
    const client = clients.get(e.clientId ?? '')
    if ((client?.currency ?? state.billing.defaultCurrency) !== filters.currency) continue
    const project = projects.get(e.projectId ?? '')
    const service = services.get(e.serviceId ?? '')
    const details = [client?.name ?? 'Internal', project?.name ?? '', service?.name ?? '', e.note]
    if (!matches(...details)) continue
    const { rateCents } = resolveEntryRate({ client, project, service, billing: state.billing })
    const amount = e.billable ? entryBillableCents(e.minutes, rateCents) : 0
    minutes += e.minutes ?? 0
    if (status === 'billed') billed += e.minutes ?? 0
    if (status === 'unbilled') unbilled += e.minutes ?? 0
    value += amount
    rows.push({
      key: e.id,
      cells: [
        e.date,
        ...details,
        billingStatuses[status],
        formatHMM(e.minutes) || '—',
        e.billable ? money(rateCents) : '—',
        money(amount),
      ],
    })
  }
  return {
    columns: [
      left('Date'),
      left('Client'),
      left('Project'),
      left('Service'),
      left('Note'),
      left('Status'),
      right('Duration'),
      right('Rate'),
      right('Value'),
    ],
    summary: [
      metric('Total hours', formatHMM(minutes)),
      metric('Unbilled hours', formatHMM(unbilled)),
      metric('Billed hours', formatHMM(billed)),
      metric('Estimated value', money(value)),
    ],
    rows,
    totalsRow: ['Total', '', '', '', '', '', formatHMM(minutes), '', money(value)],
  }
}

type PnlPeriodSummary = {
  incomeCents: number
  incomeCount: number
  categories: Map<string, { label: string; count: number; amountCents: number }>
  mileageCents: number
  mileageCount: number
  totalExpensesCents: number
  expenseCount: number
  netProfitCents: number
}

function summarizePnlPeriod(
  state: Workspace,
  lookup: ReturnType<typeof expenseLookup>,
  currency: string,
  range: { from: string; to: string },
  clientId: string,
  matches: (...values: string[]) => boolean,
): PnlPeriodSummary {
  let incomeCents = 0
  let incomeCount = 0
  if (clientId !== 'overhead') {
    for (const invoice of state.invoices) {
      if (invoice.status !== 'issued' || invoice.currency !== currency) continue
      if (clientId && invoice.clientId !== clientId) continue
      const number = invoiceNumber(invoice)
      const client = clientName(invoice)
      for (const payment of invoice.payments) {
        const paidDate = payment.paidAt.slice(0, 10)
        const method = paymentMethodLabel(payment.method)
        if (!inRange(paidDate, range)) continue
        if (!matches(client, number, method, payment.note, 'Collected invoice payments', 'Income')) continue
        incomeCents += payment.amountCents
        incomeCount++
      }
    }
  }

  const categories = new Map<string, { label: string; count: number; amountCents: number }>()
  let mileageCents = 0
  let mileageCount = 0
  let totalExpensesCents = 0
  let expenseCount = 0
  for (const expense of state.expenses) {
    if (expense.currency !== currency || !inRange(expense.date, range)) continue
    if (clientId && (expense.clientId ?? 'overhead') !== clientId) continue
    const { client, project } = lookup(expense)
    if (
      !matches(
        expense.vendor,
        expense.category,
        expense.description,
        expense.receiptRef,
        client?.name ?? 'Overhead',
        project?.name ?? '',
        expense.mileage ? 'Mileage' : '',
      )
    )
      continue
    totalExpensesCents += expense.amountCents
    expenseCount++
    if (expense.mileage) {
      mileageCents += expense.amountCents
      mileageCount++
      continue
    }
    const label = normalizeCategory(expense.category) || 'Other'
    const key = label.toLowerCase()
    const group = categories.get(key) ?? { label, count: 0, amountCents: 0 }
    group.count++
    group.amountCents += expense.amountCents
    categories.set(key, group)
  }

  return {
    incomeCents,
    incomeCount,
    categories,
    mileageCents,
    mileageCount,
    totalExpensesCents,
    expenseCount,
    netProfitCents: incomeCents - totalExpensesCents,
  }
}

function formatPercent(pct: number) {
  const rounded = Number(pct.toFixed(1))
  return (rounded === 0 ? 0 : rounded).toFixed(1) + '%'
}

function pctOfIncome(amountCents: number, incomeCents: number) {
  if (incomeCents <= 0) return '—'
  return formatPercent((amountCents / incomeCents) * 100)
}

function changePct(currentCents: number, priorCents: number) {
  if (priorCents <= 0) return '—'
  const rounded = Number((((currentCents - priorCents) / priorCents) * 100).toFixed(1))
  if (rounded === 0) return '0.0%'
  return (rounded > 0 ? '+' : '') + rounded.toFixed(1) + '%'
}

function profitAndLoss(
  state: Workspace,
  money: Money,
  filters: BusinessReportFilters,
  matches: (...values: string[]) => boolean,
): Table {
  const lookup = expenseLookup(state)
  const cur = summarizePnlPeriod(
    state,
    lookup,
    filters.currency,
    { from: filters.from, to: filters.to },
    filters.clientId,
    matches,
  )
  const priorRange = filters.compare === 'prior' ? priorDateRange(filters.from, filters.to) : null
  const prev = priorRange
    ? summarizePnlPeriod(
        state,
        lookup,
        filters.currency,
        { from: priorRange.start, to: priorRange.end },
        filters.clientId,
        matches,
      )
    : null

  const signedMoney = (cents: number) => (cents > 0 ? '+' + money(cents) : money(cents))
  const margin = cur.incomeCents > 0 ? formatPercent((cur.netProfitCents / cur.incomeCents) * 100) : '—'
  const subtitleNote = priorRange
    ? `Cash basis · amounts including tax · Prior period ${priorRange.start} – ${priorRange.end}`
    : 'Cash basis · amounts including tax'
  const hasMileage = cur.mileageCount > 0 || (prev?.mileageCount ?? 0) > 0
  const footnote = hasMileage ? '* Calculated from logged distance and rate, not a cash receipt.' : undefined

  const summary = [
    metric('Collected income', money(cur.incomeCents)),
    metric('Total expenses', money(cur.totalExpensesCents)),
    metric('Net profit', money(cur.netProfitCents)),
    metric('Profit margin', margin),
  ]

  const hasActivity =
    cur.incomeCount > 0 ||
    cur.expenseCount > 0 ||
    (prev !== null && (prev.incomeCount > 0 || prev.expenseCount > 0))

  if (prev) {
    const columns = [
      left('Line item'),
      right('Current'),
      right('Prior period'),
      right('Change'),
      right('Change %'),
    ]
    if (!hasActivity) return { columns, summary, rows: [], subtitleNote, footnote }
    const cmp = (label: string, currentCents: number, priorCents: number) => [
      label,
      money(currentCents),
      money(priorCents),
      signedMoney(currentCents - priorCents),
      changePct(currentCents, priorCents),
    ]
    const categoryKeys = new Set([...cur.categories.keys(), ...prev.categories.keys()])
    const sortedCategories = [...categoryKeys]
      .map((key) => ({
        key,
        label: cur.categories.get(key)?.label ?? prev.categories.get(key)!.label,
        curCents: cur.categories.get(key)?.amountCents ?? 0,
        prevCents: prev.categories.get(key)?.amountCents ?? 0,
      }))
      .sort((a, b) => b.curCents - a.curCents || b.prevCents - a.prevCents || a.label.localeCompare(b.label))

    const rows: BusinessReportRow[] = [
      { key: 'sec-income', emphasis: 'section', cells: ['Income', '', '', '', ''] },
      {
        key: 'income-payments',
        cells: cmp('Collected invoice payments', cur.incomeCents, prev.incomeCents),
      },
      {
        key: 'sub-income',
        emphasis: 'subtotal',
        cells: cmp('Total income', cur.incomeCents, prev.incomeCents),
      },
      { key: 'sec-expenses', emphasis: 'section', cells: ['Expenses', '', '', '', ''] },
      ...sortedCategories.map((c) => ({
        key: 'cat-' + c.key,
        cells: cmp(c.label, c.curCents, c.prevCents),
      })),
      ...(hasMileage
        ? [{ key: 'row-mileage', cells: cmp('Mileage *', cur.mileageCents, prev.mileageCents) }]
        : []),
      {
        key: 'sub-expenses',
        emphasis: 'subtotal',
        cells: cmp('Total expenses', cur.totalExpensesCents, prev.totalExpensesCents),
      },
    ]
    return {
      columns,
      summary,
      rows,
      totalsRow: cmp('Net profit', cur.netProfitCents, prev.netProfitCents),
      subtitleNote,
      footnote,
    }
  }

  const columns = [left('Line item'), right('Count'), right('Amount'), right('% of income')]
  if (!hasActivity) return { columns, summary, rows: [], subtitleNote, footnote }
  const sortedCategories = [...cur.categories.values()].sort(
    (a, b) => b.amountCents - a.amountCents || a.label.localeCompare(b.label),
  )
  const rows: BusinessReportRow[] = [
    { key: 'sec-income', emphasis: 'section', cells: ['Income', '', '', ''] },
    {
      key: 'income-payments',
      cells: [
        'Collected invoice payments',
        String(cur.incomeCount),
        money(cur.incomeCents),
        cur.incomeCents > 0 ? '100.0%' : '—',
      ],
    },
    {
      key: 'sub-income',
      emphasis: 'subtotal',
      cells: [
        'Total income',
        String(cur.incomeCount),
        money(cur.incomeCents),
        cur.incomeCents > 0 ? '100.0%' : '—',
      ],
    },
    { key: 'sec-expenses', emphasis: 'section', cells: ['Expenses', '', '', ''] },
    ...sortedCategories.map((c) => ({
      key: 'cat-' + c.label.toLowerCase(),
      cells: [c.label, String(c.count), money(c.amountCents), pctOfIncome(c.amountCents, cur.incomeCents)],
    })),
    ...(hasMileage
      ? [
          {
            key: 'row-mileage',
            cells: [
              'Mileage *',
              String(cur.mileageCount),
              money(cur.mileageCents),
              pctOfIncome(cur.mileageCents, cur.incomeCents),
            ],
          },
        ]
      : []),
    {
      key: 'sub-expenses',
      emphasis: 'subtotal',
      cells: [
        'Total expenses',
        String(cur.expenseCount),
        money(cur.totalExpensesCents),
        pctOfIncome(cur.totalExpensesCents, cur.incomeCents),
      ],
    },
  ]
  return {
    columns,
    summary,
    rows,
    totalsRow: ['Net profit', '', money(cur.netProfitCents), margin],
    subtitleNote,
    footnote,
  }
}

function expenseDetails(
  state: Workspace,
  money: Money,
  filters: BusinessReportFilters,
  matches: (...values: string[]) => boolean,
): Table {
  const lookup = expenseLookup(state)
  const invoiceStatusMap = new Map(state.invoices.map((i) => [i.id, { status: i.status }]))
  const categoryKey = filters.category ? normalizeCategory(filters.category).toLowerCase() : ''
  const rows: BusinessReportRow[] = []
  let totalAmount = 0
  let totalTax = 0
  let unbilledAmount = 0
  let billedAmount = 0
  for (const e of state.expenses) {
    if (e.currency !== filters.currency || !inRange(e.date, filters)) continue
    if (filters.clientId && (e.clientId ?? 'overhead') !== filters.clientId) continue
    if (categoryKey && normalizeCategory(e.category).toLowerCase() !== categoryKey) continue
    const status = expenseStatus(e)
    if (filters.billingStatus && filters.billingStatus !== 'all' && filters.billingStatus !== status) continue
    const { client, project, invoice } = lookup(e)
    const clientLabel = client ? (project ? `${client.name} · ${project.name}` : client.name) : 'Overhead'
    const invNum = invoice ? invoiceNumber(invoice) : ''
    const desc = [e.mileage ? formatMileageSummary(e.mileage, e.currency) : '', e.description]
      .filter(Boolean)
      .join(' · ')
    if (!matches(e.vendor, e.category, clientLabel, desc, e.receiptRef, invNum)) continue
    const display = EXPENSE_DISPLAY_STATUS_LABELS[expenseDisplayStatus(e, invoiceStatusMap)]
    totalAmount += e.amountCents
    totalTax += e.taxCents
    if (status === 'unbilled') unbilledAmount += e.amountCents
    if (status === 'billed') billedAmount += e.amountCents
    const cells = [
      e.date,
      e.vendor,
      e.category,
      clientLabel,
      desc,
      display,
      invNum,
      money(e.taxCents),
      money(e.amountCents),
    ]
    rows.push(
      invoice
        ? { key: e.id, href: '/invoices/' + invoice.id, invoiceId: invoice.id, cells }
        : { key: e.id, cells },
    )
  }
  return {
    columns: [
      left('Date'),
      left('Vendor'),
      left('Category'),
      left('Client'),
      left('Description'),
      left('Status'),
      left('Invoice #'),
      right('Tax'),
      right('Amount'),
    ],
    summary: [
      metric('Total expenses', money(totalAmount)),
      metric('Unbilled billable', money(unbilledAmount)),
      metric('Billed', money(billedAmount)),
      metric('Tax included', money(totalTax)),
    ],
    rows,
    totalsRow: ['Total', '', '', '', '', '', '', money(totalTax), money(totalAmount)],
  }
}

export function buildBusinessReport(
  kind: BusinessReportKind,
  state: Workspace,
  today: string,
  filters: BusinessReportFilters,
): BusinessReport {
  const { defaultCurrency, businessName } = state.billing
  const currencies = new Set<string>()
  const clients = new Map<string, Client>()
  if (kind === 'time-entry-details') {
    for (const c of state.clients) clients.set(c.id, c)
    for (const e of state.entries) currencies.add(clients.get(e.clientId ?? '')?.currency ?? defaultCurrency)
  } else if (kind === 'expense-details') {
    for (const e of state.expenses) currencies.add(e.currency)
  } else if (kind === 'profit-and-loss') {
    for (const invoice of state.invoices) if (invoice.status === 'issued') currencies.add(invoice.currency)
    for (const e of state.expenses) currencies.add(e.currency)
  } else {
    for (const invoice of state.invoices) currencies.add(invoice.currency)
  }
  if (!currencies.size) currencies.add(defaultCurrency)
  const availableCurrencies = [...currencies]
  const currency =
    filters.currency || (currencies.has(defaultCurrency) ? defaultCurrency : availableCurrencies[0])
  const formatter = new Intl.NumberFormat('en-US', { style: 'currency', currency })
  const money = (cents: number) => formatter.format(cents / 100)
  const query = filters.q?.trim().toLowerCase()
  const matches = (...values: string[]) => !query || values.some((v) => v.toLowerCase().includes(query))
  const asOf = filters.to || today
  const base = {
    kind,
    title: REPORT_CATALOG.find((r) => r.id === kind)!.title,
    companyName: businessName,
    periodLabel: kind === 'accounts-aging' ? 'As of ' + asOf : period(filters),
    currency,
    availableCurrencies,
  }
  if (kind === 'time-entry-details')
    return { ...base, ...timeDetails(state, clients, money, { ...filters, currency }, matches) }
  if (kind === 'profit-and-loss')
    return { ...base, ...profitAndLoss(state, money, { ...filters, currency }, matches) }
  if (kind === 'expense-details')
    return { ...base, ...expenseDetails(state, money, { ...filters, currency }, matches) }
  const invoices = state.invoices.filter((i) => {
    if (i.currency !== currency || (filters.clientId && filters.clientId !== i.clientId)) return false
    if (kind !== 'invoice-details' && i.status !== 'issued') return false
    if (kind === 'payments-collected') return i.payments.length > 0
    if (kind !== 'accounts-aging' && !inRange(issueDate(i), filters)) return false
    return matches(
      clientName(i),
      invoiceNumber(i),
      ...(kind === 'tax-summary' ? [i.design.tax.label, i.design.tax.taxNumber] : []),
    )
  })
  switch (kind) {
    case 'invoice-details':
      return { ...base, ...invoiceDetails(invoices, money, today, filters.status) }
    case 'revenue-by-client':
      return { ...base, ...revenue(invoices, money) }
    case 'accounts-aging':
      return { ...base, ...aging(invoices, money, asOf) }
    case 'payments-collected':
      return { ...base, ...payments(invoices, money, filters, matches) }
    case 'tax-summary':
      return { ...base, ...taxSummary(invoices, money) }
  }
}
