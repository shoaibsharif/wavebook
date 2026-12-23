import { addDaysIso, daysBetweenIso } from './date-ranges'
import { entryBillableCents } from './time'
import type { Client, Invoice, PublicInvoice } from './types'

export const ACCENT_SWATCHES = ['#1e293b', '#1d4ed8', '#0f766e', '#7e22ce', '#be123c', '#b45309'] as const
export type InvoiceTemplate = 'plain' | 'modern' | 'classic'
export type InvoiceFont = 'sans' | 'serif' | 'mono'
export type InvoiceHeaderStyle = 'plain' | 'name' | 'logo'
export type InvoiceDisplayStatus = 'draft' | 'issued' | 'sent' | 'overdue' | 'paid'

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
  defaultPaymentTermsDays: number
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
  defaultPaymentTermsDays: 14,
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
  if (invoice.paidAt) return 'paid'
  if (invoice.design.dueDate && invoice.design.dueDate < today) return 'overdue'
  return 'sentAt' in invoice && invoice.sentAt ? 'sent' : 'issued'
}

export function invoiceDueNote(invoice: Invoice | PublicInvoice, today: string) {
  if (invoice.paidAt) return 'Paid'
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
