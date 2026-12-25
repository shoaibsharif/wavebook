import type { Estimate, Invoice, PublicEstimate, PublicInvoice } from '../types'
import {
  computeInvoiceBreakdown,
  ESTIMATE_STATUS_LABELS,
  estimateDisplayStatus,
  INVOICE_STATUS_LABELS,
  invoiceDisplayStatus,
  invoicePaymentSummary,
  money,
  paymentMethodLabel,
} from '../invoice'

export type DocumentInvoice = Invoice | PublicInvoice
export type DocumentEstimate = Estimate | PublicEstimate
export type PrintableDocument = DocumentInvoice | DocumentEstimate

export type DocumentStatusTone = 'muted' | 'success' | 'danger' | 'info' | 'warn'
export type DocumentLayout = {
  title: string
  status: { key: string; label: string; tone: DocumentStatusTone } | null
  metadata: [string, string][]
  addresses: [string, string][]
  amountLabel: string
  amountValue: string
  totalLabel: string
  total: string
  adjustments: [string, string][]
  afterTotal: [string, string][]
  payments: { date: string; method: string; amount: string }[]
  sections: [string, string][]
}

export function hexToRgb(hex: string) {
  const value = parseInt(hex.slice(1), 16)
  return [(value >> 16) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255] as const
}

export function accentInk(hex: string) {
  const [r, g, b] = hexToRgb(hex).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return r * 0.2126 + g * 0.7152 + b * 0.0722 > 0.179 ? '#101010' : '#ffffff'
}

export function lineQuantity(line: PrintableDocument['design']['lineItems'][number]) {
  return line.minutes === undefined ? line.quantity : Number((line.minutes / 60).toFixed(4))
}

export function invoiceColumns(showHours: boolean) {
  return showHours
    ? (['description', 'quantity', 'rate', 'amount'] as const)
    : (['description', 'amount'] as const)
}

function buildAdjustments(doc: PrintableDocument, amount: (cents: number) => string) {
  const { discount, tax, lineItems } = doc.design
  const totals = computeInvoiceBreakdown(lineItems, discount, tax)
  const adjustments: [string, string][] = []
  if ((discount.type !== 'none' && discount.value) || tax.rate)
    adjustments.push(['Subtotal', amount(totals.subtotalCents)])
  if (totals.discountCents)
    adjustments.push([
      discount.label + (discount.type === 'percent' ? ' (' + discount.value + '%)' : ''),
      '−' + amount(totals.discountCents),
    ])
  if (tax.rate && totals.nonTaxableSubtotalCents > 0)
    adjustments.push(['Taxable subtotal', amount(totals.taxableBaseCents)])
  if (tax.rate)
    adjustments.push([
      tax.label + ' (' + tax.rate + '%)' + (tax.taxNumber.trim() ? '\n' + tax.taxNumber : ''),
      amount(totals.taxCents),
    ])
  return adjustments
}

// Use the same visible fields and integer-cent breakdown on paper and in the PDF.
export function invoiceLayout(invoice: DocumentInvoice, today: string): DocumentLayout {
  const { design: d, currency } = invoice
  const amount = (cents: number) => money(cents, currency)
  const summary = invoicePaymentSummary(invoice)
  const hasPayments = invoice.payments.length > 0
  const adjustments = buildAdjustments(invoice, amount)
  if (summary.state === 'partial') {
    adjustments.push([d.totalLabel || 'Total', amount(invoice.amountCents)])
    adjustments.push(['Amount Paid', '−' + amount(summary.paidTotalCents)])
  }
  const afterTotal: [string, string][] = summary.state === 'paid' ? [['Balance Due', amount(0)]] : []
  const status = invoiceDisplayStatus(invoice, today)
  const statusInfo =
    status === 'sent' || status === 'issued'
      ? null
      : {
          key: status,
          label: INVOICE_STATUS_LABELS[status],
          tone: (status === 'paid'
            ? 'success'
            : status === 'overdue'
              ? 'danger'
              : status === 'partial'
                ? 'info'
                : 'muted') as DocumentStatusTone,
        }
  const metadata = [
    ['Invoice no.', invoice.number || d.customNumber],
    ['Date', d.issueDate || invoice.issuedAt?.slice(0, 10) || ''],
    ['Due date', d.dueDate],
    ['PO #', d.poNumber],
  ].filter(([, value]) => value.trim()) as [string, string][]
  const amountLabel =
    (summary.state === 'paid' ? 'Amount Paid' : summary.state === 'partial' ? 'Balance Due' : 'Amount Due') +
    ' (' +
    currency +
    ')'
  const amountValue = amount(
    summary.state === 'paid'
      ? summary.paidTotalCents
      : summary.state === 'partial'
        ? summary.balanceDueCents
        : invoice.amountCents,
  )
  return {
    title: d.title,
    status: statusInfo,
    metadata,
    addresses: [
      [d.fromLabel, invoice.business],
      [d.billToLabel, d.billTo],
    ].filter(([, value]) => value.trim()) as [string, string][],
    amountLabel,
    amountValue,
    totalLabel:
      summary.state === 'paid' ? 'Total paid' : summary.state === 'partial' ? 'Balance Due' : d.totalLabel,
    total: amount(summary.state === 'partial' ? summary.balanceDueCents : invoice.amountCents),
    adjustments,
    afterTotal,
    payments: hasPayments
      ? invoice.payments.map((p) => ({
          date: p.paidAt.slice(0, 10),
          method: paymentMethodLabel(p.method),
          amount: amount(p.amountCents),
        }))
      : [],
    sections: [
      [d.detailsLabel, invoice.details],
      [d.notesLabel, d.notes],
    ].filter(([, value]) => value.trim()) as [string, string][],
  }
}

export function estimateLayout(estimate: DocumentEstimate, today: string): DocumentLayout {
  const { design: d, currency } = estimate
  const amount = (cents: number) => money(cents, currency)
  const adjustments = buildAdjustments(estimate, amount)
  const rawStatus = estimateDisplayStatus(estimate, today)
  // Client-facing estimate sheets and PDFs show Accepted instead of internal Invoiced status.
  const displayStatus = rawStatus === 'invoiced' ? 'accepted' : rawStatus
  const statusInfo =
    displayStatus === 'sent'
      ? null
      : {
          key: displayStatus,
          label: ESTIMATE_STATUS_LABELS[displayStatus],
          tone: (displayStatus === 'accepted'
            ? 'success'
            : displayStatus === 'declined' || displayStatus === 'expired'
              ? 'danger'
              : displayStatus === 'changes_requested'
                ? 'warn'
                : 'muted') as DocumentStatusTone,
        }
  const metadata = [
    ['Estimate no.', estimate.number || d.customNumber],
    ['Date', d.issueDate || estimate.sentAt?.slice(0, 10) || ''],
    ['Valid until', d.dueDate],
    ['PO #', d.poNumber],
  ].filter(([, value]) => value.trim()) as [string, string][]
  const total = amount(estimate.amountCents)
  return {
    title: d.title,
    status: statusInfo,
    metadata,
    addresses: [
      [d.fromLabel, estimate.business],
      [d.billToLabel, d.billTo],
    ].filter(([, value]) => value.trim()) as [string, string][],
    amountLabel: 'Estimate Total (' + currency + ')',
    amountValue: total,
    totalLabel: d.totalLabel,
    total,
    adjustments,
    afterTotal: [],
    payments: [],
    sections: [
      [d.detailsLabel, estimate.details],
      [d.notesLabel, d.notes],
    ].filter(([, value]) => value.trim()) as [string, string][],
  }
}
