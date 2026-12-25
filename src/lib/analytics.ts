import { daysBetweenIso } from './date-ranges'
import {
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
  q?: string
}
export type BusinessReportRow = { key: string; cells: string[]; href?: string; invoiceId?: string }
export type BusinessReport = {
  kind: BusinessReportKind
  title: string
  companyName: string
  periodLabel: string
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

function inRange(date: string, { from, to }: BusinessReportFilters) {
  return (!from || date >= from) && (!to || (!!date && date <= to))
}

function period({ from, to }: BusinessReportFilters) {
  if (from && to) return from + ' – ' + to
  if (from) return 'From ' + from
  if (to) return 'Through ' + to
  return 'All time'
}

type Table = Pick<BusinessReport, 'summary' | 'columns' | 'rows' | 'totalsRow'>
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
    const { subtotalCents, discountCents, taxCents } = computeInvoiceTotals(d.lineItems, d.discount, d.tax)
    const { rate, taxNumber } = d.tax
    const label = d.tax.label || 'Tax'
    const key = JSON.stringify([label, rate, taxNumber])
    const group = groups.get(key) ?? { label, rate, taxNumber, count: 0, sales: 0, tax: 0 }
    group.count++
    group.sales += subtotalCents - discountCents
    group.tax += taxCents
    groups.set(key, group)
    count++
    sales += subtotalCents - discountCents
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
