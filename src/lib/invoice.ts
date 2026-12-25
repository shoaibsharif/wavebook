import { addDaysIso, daysBetweenIso } from './date-ranges'
import { entryBillableCents } from './time'
import type { Client, Estimate, Invoice, PublicEstimate, PublicInvoice } from './types'

export const ACCENT_SWATCHES = ['#1e293b', '#1d4ed8', '#0f766e', '#7e22ce', '#be123c', '#b45309'] as const
export type InvoiceTemplate = 'plain' | 'modern' | 'classic'
export type InvoiceFont = 'sans' | 'serif' | 'mono'
export type InvoiceHeaderStyle = 'plain' | 'name' | 'logo'
export type InvoiceDisplayStatus = 'draft' | 'issued' | 'sent' | 'partial' | 'overdue' | 'paid'
export type EstimateDisplayStatus =
  | 'draft'
  | 'sent'
  | 'accepted'
  | 'changes_requested'
  | 'declined'
  | 'expired'
  | 'invoiced'

export const INVOICE_STATUS_LABELS: Record<InvoiceDisplayStatus, string> = {
  draft: 'Draft',
  issued: 'Issued',
  sent: 'Sent',
  partial: 'Partially paid',
  overdue: 'Overdue',
  paid: 'Paid',
}

export const ESTIMATE_STATUS_LABELS: Record<EstimateDisplayStatus, string> = {
  draft: 'Draft',
  sent: 'Sent',
  accepted: 'Accepted',
  changes_requested: 'Changes requested',
  declined: 'Declined',
  expired: 'Expired',
  invoiced: 'Invoiced',
}

export const PAYMENT_METHODS = {
  bank_transfer: 'Bank transfer',
  card: 'Card',
  check: 'Check',
  cash: 'Cash',
  other: 'Other',
} as const
export type PaymentMethod = keyof typeof PAYMENT_METHODS

export type InvoicePayment = {
  id: string
  invoiceId: string
  amountCents: number
  paidAt: string
  method: PaymentMethod | ''
  note: string
}

export type PublicInvoicePayment = Pick<InvoicePayment, 'amountCents' | 'paidAt' | 'method'>

export type InvoicePaymentState = 'unpaid' | 'partial' | 'paid'
export type InvoicePaymentSummary = {
  state: InvoicePaymentState
  paidTotalCents: number
  balanceDueCents: number
  paidAt?: string
}

export function paymentMethodLabel(method: PaymentMethod | '') {
  return method ? PAYMENT_METHODS[method] : ''
}

export function invoicePaymentSummary(
  invoice: Pick<Invoice | PublicInvoice, 'amountCents' | 'payments'>,
): InvoicePaymentSummary {
  if (invoice.payments.length === 0) {
    return {
      state: 'unpaid',
      paidTotalCents: 0,
      balanceDueCents: invoice.amountCents,
    }
  }
  const paidTotalCents = invoice.payments.reduce((sum, p) => sum + p.amountCents, 0)
  const balanceDueCents = Math.max(0, invoice.amountCents - paidTotalCents)
  if (balanceDueCents === 0) {
    let paidAt = invoice.payments[0].paidAt
    for (const p of invoice.payments) if (p.paidAt > paidAt) paidAt = p.paidAt
    return { state: 'paid', paidTotalCents, balanceDueCents: 0, paidAt }
  }
  return { state: 'partial', paidTotalCents, balanceDueCents }
}

export type InvoiceLineItem = {
  id: string
  title: string
  description: string
  quantity: number
  unit: string
  rateCents: number
  minutes?: number
  amountOverrideCents?: number
}
// Fixed discounts are integer cents. Percent discounts and taxes use percentage points.
export type InvoiceDiscount = { type: 'none' | 'percent' | 'fixed'; value: number; label: string }
export type InvoiceTax = { rate: number; label: string; taxNumber: string }
export type InvoiceColumnLabels = { description: string; quantity: string; rate: string; amount: string }

export type BillingProfile = {
  businessName: string
  businessDetails: string
  logoDataUrl: string
  headerStyle: InvoiceHeaderStyle
  invoicePrefix: string
  estimatePrefix: string
  defaultPaymentTermsDays: number
  defaultEstimateValidDays: number
  defaultHourlyRateCents: number
  defaultCurrency: string
  weekStart: 0 | 1
  defaultDetails: string
  defaultNotes: string
  defaultFooter: string
  defaultTemplate: InvoiceTemplate
  defaultFont: InvoiceFont
  defaultAccent: string
  defaultTaxLabel: string
  defaultTaxRate: number
  defaultTaxNumber: string
}

export const DEFAULT_BILLING: Readonly<BillingProfile> = {
  businessName: '',
  businessDetails: '',
  logoDataUrl: '',
  headerStyle: 'plain',
  invoicePrefix: 'INV-',
  estimatePrefix: 'EST-',
  defaultPaymentTermsDays: 14,
  defaultEstimateValidDays: 30,
  defaultHourlyRateCents: 0,
  defaultCurrency: 'USD',
  weekStart: 0,
  defaultDetails: '',
  defaultNotes: '',
  defaultFooter: '',
  defaultTemplate: 'plain',
  defaultFont: 'sans',
  defaultAccent: ACCENT_SWATCHES[0],
  defaultTaxLabel: 'Tax',
  defaultTaxRate: 0,
  defaultTaxNumber: '',
}

export type InvoiceDesign = {
  template: InvoiceTemplate
  font: InvoiceFont
  accent: string
  headerStyle: InvoiceHeaderStyle
  logoDataUrl: string
  title: string
  subtitle: string
  businessName: string
  fromLabel: string
  billToLabel: string
  billTo: string
  customNumber: string
  poNumber: string
  issueDate: string
  dueDate: string
  showUnit: boolean
  columnLabels: InvoiceColumnLabels
  lineItems: InvoiceLineItem[]
  discount: InvoiceDiscount
  tax: InvoiceTax
  detailsLabel: string
  notesLabel: string
  notes: string
  totalLabel: string
  footer: string
}

export function isValidLogoDataUrl(value: string) {
  return value.length <= 350_000 && /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(value)
}

// Use the decimal as entered, including exponent notation, before doing any multiplication.
function roundedProduct(cents: bigint, multiplier: number, divisor = 1n) {
  const [decimal, exponent = '0'] = String(multiplier).split('e')
  const [whole, fraction = ''] = decimal.split('.')
  const places = fraction.length - Number(exponent)
  const numerator = cents * BigInt(whole + fraction) * 10n ** BigInt(Math.max(0, -places))
  const denominator = divisor * 10n ** BigInt(Math.max(0, places))
  return (numerator + denominator / 2n) / denominator
}

type PrintableLine = Omit<InvoiceLineItem, 'id'> & { id?: string }
export function computeLineCents(line: PrintableLine) {
  if (line.amountOverrideCents !== undefined) return line.amountOverrideCents
  if (line.minutes !== undefined) return entryBillableCents(line.minutes, line.rateCents)
  return Number(roundedProduct(BigInt(line.rateCents), line.quantity))
}

export function computeInvoiceTotals(lineItems: PrintableLine[], discount: InvoiceDiscount, tax: InvoiceTax) {
  const subtotal = lineItems.reduce((sum, line) => sum + BigInt(computeLineCents(line)), 0n)
  const requested =
    discount.type === 'percent'
      ? roundedProduct(subtotal, discount.value, 100n)
      : discount.type === 'fixed'
        ? BigInt(discount.value)
        : 0n
  const deduction = requested > subtotal ? subtotal : requested
  const taxable = subtotal - deduction
  const taxAmount = roundedProduct(taxable, tax.rate, 100n)
  return {
    subtotalCents: Number(subtotal),
    discountCents: Number(deduction),
    taxCents: Number(taxAmount),
    totalCents: Number(taxable + taxAmount),
  }
}

export function buildInitialDesign({
  client,
  billing,
  today,
  lineItems = [],
}: {
  client: Client | null
  billing: BillingProfile
  today: string
  lineItems?: InvoiceLineItem[]
}): InvoiceDesign {
  return {
    template: billing.defaultTemplate,
    font: billing.defaultFont,
    accent: billing.defaultAccent,
    headerStyle: billing.headerStyle,
    logoDataUrl: billing.logoDataUrl,
    title: 'Invoice',
    subtitle: '',
    businessName: billing.businessName,
    fromLabel: 'From',
    billToLabel: 'Bill to',
    billTo: client ? [client.name, client.billingAddress, client.email].filter(Boolean).join('\n') : '',
    customNumber: '',
    poNumber: '',
    issueDate: today,
    dueDate: addDaysIso(today, client?.paymentTermsDays ?? billing.defaultPaymentTermsDays),
    showUnit: true,
    columnLabels: { description: 'Description', quantity: 'Quantity', rate: 'Rate', amount: 'Amount' },
    lineItems,
    discount: { type: 'none', value: 0, label: 'Discount' },
    tax: {
      rate: billing.defaultTaxRate,
      label: billing.defaultTaxLabel,
      taxNumber: billing.defaultTaxNumber,
    },
    detailsLabel: 'Payment details',
    notesLabel: 'Notes',
    notes: billing.defaultNotes,
    totalLabel: 'Total',
    footer: billing.defaultFooter,
  }
}

export function buildDuplicateDesign(
  source: InvoiceDesign,
  {
    client,
    billing,
    today,
    newLineId = () => crypto.randomUUID(),
  }: {
    client: Client | null
    billing: BillingProfile
    today: string
    newLineId?: () => string
  },
): InvoiceDesign {
  return {
    ...source,
    columnLabels: { ...source.columnLabels },
    discount: { ...source.discount },
    tax: { ...source.tax },
    customNumber: '',
    issueDate: today,
    dueDate: addDaysIso(today, client?.paymentTermsDays ?? billing.defaultPaymentTermsDays),
    lineItems: source.lineItems.map((line) => ({ ...line, id: newLineId() })),
  }
}

export function buildInitialEstimateDesign({
  client,
  billing,
  today,
  lineItems = [],
}: {
  client: Client | null
  billing: BillingProfile
  today: string
  lineItems?: InvoiceLineItem[]
}): InvoiceDesign {
  return {
    ...buildInitialDesign({ client, billing, today, lineItems }),
    title: 'ESTIMATE',
    billToLabel: 'Prepared for',
    dueDate: addDaysIso(today, billing.defaultEstimateValidDays),
    detailsLabel: 'Scope & terms',
    totalLabel: 'Estimate total',
  }
}

export function buildInvoiceFromEstimateDesign(
  source: InvoiceDesign,
  {
    client,
    billing,
    today,
    newLineId = () => crypto.randomUUID(),
  }: {
    client: Client | null
    billing: BillingProfile
    today: string
    newLineId?: () => string
  },
): InvoiceDesign {
  const title = /^(?:estimate|quote|proposal)$/i.test(source.title.trim()) ? 'INVOICE' : source.title
  const billToLabel =
    source.billToLabel.trim().toLowerCase() === 'prepared for' ? 'Bill to' : source.billToLabel
  const detailsLabel =
    source.detailsLabel.trim().toLowerCase() === 'scope & terms' ? 'Payment details' : source.detailsLabel
  const totalLabel = source.totalLabel.trim().toLowerCase() === 'estimate total' ? 'Total' : source.totalLabel
  return {
    ...buildDuplicateDesign(source, { client, billing, today, newLineId }),
    title,
    billToLabel,
    detailsLabel,
    totalLabel,
  }
}

export function estimateDisplayStatus(
  estimate: Pick<Estimate | PublicEstimate, 'status'> & {
    design: Pick<InvoiceDesign, 'dueDate'>
    convertedInvoiceId?: string | null
  },
  today: string,
): EstimateDisplayStatus {
  if (estimate.convertedInvoiceId) return 'invoiced'
  if (estimate.status === 'sent' && estimate.design.dueDate && estimate.design.dueDate < today)
    return 'expired'
  return estimate.status
}

export function estimateExpiryNote(
  estimate: Pick<Estimate | PublicEstimate, 'status'> & {
    design: Pick<InvoiceDesign, 'dueDate'>
    convertedInvoiceId?: string | null
  },
  today: string,
) {
  if (estimate.convertedInvoiceId) return 'Converted to invoice'
  if (estimate.status === 'accepted') return 'Accepted'
  if (estimate.status === 'changes_requested') return 'Changes requested'
  if (estimate.status === 'declined') return 'Declined'
  if (!estimate.design.dueDate) return ''
  const days = daysBetweenIso(today, estimate.design.dueDate)
  if (days === 0) return 'Expires today'
  const duration = `${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'}`
  return days < 0 ? 'Expired ' + duration + ' ago' : 'Valid for ' + duration
}

export function resolveInvoiceDesign<T extends Invoice | PublicInvoice>(invoice: T): T['design'] {
  const design = invoice.design
  return {
    ...design,
    billTo: design.billTo || invoice.client,
    issueDate: design.issueDate || invoice.issuedAt?.slice(0, 10) || '',
  }
}

export function invoiceDisplayStatus(invoice: Invoice | PublicInvoice, today: string): InvoiceDisplayStatus {
  if (invoice.status === 'draft') return 'draft'
  const summary = invoicePaymentSummary(invoice)
  if (summary.state === 'paid') return 'paid'
  if (invoice.design.dueDate && invoice.design.dueDate < today) return 'overdue'
  if (summary.state === 'partial') return 'partial'
  return 'sentAt' in invoice && invoice.sentAt ? 'sent' : 'issued'
}

export function invoiceDueNote(invoice: Invoice | PublicInvoice, today: string) {
  if (invoicePaymentSummary(invoice).state === 'paid') return 'Paid'
  if (!invoice.design.dueDate) return ''
  const days = daysBetweenIso(today, invoice.design.dueDate)
  if (days === 0) return 'Due today'
  const duration = `${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'}`
  return days < 0 ? duration + ' overdue' : 'Due in ' + duration
}

export function monthLabel(month: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(month)
  if (!m) return month
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1))
  return new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(date)
}

export function money(cents: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100)
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`
  }
}
