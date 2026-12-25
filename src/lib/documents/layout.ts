import type { Invoice, PublicInvoice } from '../types'
import {
  computeInvoiceTotals,
  invoiceDisplayStatus,
  invoicePaymentSummary,
  money,
  paymentMethodLabel,
} from '../invoice'

export type DocumentInvoice = Invoice | PublicInvoice

export function hexToRgb(hex: string) {
  const value = parseInt(hex.slice(1), 16)
  return [(value >> 16) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255] as const
}

export function accentInk(hex: string) {
  const [r, g, b] = hexToRgb(hex).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return r * 0.2126 + g * 0.7152 + b * 0.0722 > 0.179 ? '#101010' : '#ffffff'
}

export function lineQuantity(line: DocumentInvoice['design']['lineItems'][number]) {
  return line.minutes === undefined ? line.quantity : Number((line.minutes / 60).toFixed(4))
}

export function invoiceColumns(showHours: boolean) {
  return showHours
    ? (['description', 'quantity', 'rate', 'amount'] as const)
    : (['description', 'amount'] as const)
}

// Use the same visible fields and integer-cent breakdown on paper and in the PDF.
export function invoiceLayout(invoice: DocumentInvoice, today: string) {
  const { design: d, currency } = invoice
  const amount = (cents: number) => money(cents, currency)
  const { discount, tax } = d
  const totals = computeInvoiceTotals(d.lineItems, discount, tax)
  const summary = invoicePaymentSummary(invoice)
  const hasPayments = invoice.payments.length > 0
  const adjustments: [string, string][] = []
  if ((discount.type !== 'none' && discount.value) || tax.rate)
    adjustments.push(['Subtotal', amount(totals.subtotalCents)])
  if (totals.discountCents)
    adjustments.push([
      discount.label + (discount.type === 'percent' ? ' (' + discount.value + '%)' : ''),
      '−' + amount(totals.discountCents),
    ])
  if (tax.rate)
    adjustments.push([
      tax.label + ' (' + tax.rate + '%)' + (tax.taxNumber.trim() ? '\n' + tax.taxNumber : ''),
      amount(totals.taxCents),
    ])
  if (summary.state === 'partial') {
    adjustments.push([d.totalLabel || 'Total', amount(invoice.amountCents)])
    adjustments.push(['Amount Paid', '−' + amount(summary.paidTotalCents)])
  }
  const afterTotal: [string, string][] = summary.state === 'paid' ? [['Balance Due', amount(0)]] : []
  const status = invoiceDisplayStatus(invoice, today)
  const metadata = [
    ['Invoice no.', invoice.number || d.customNumber],
    ['Date', d.issueDate || invoice.issuedAt?.slice(0, 10) || ''],
    ['Due date', d.dueDate],
    ['PO #', d.poNumber],
  ].filter(([, value]) => value.trim())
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
    status: status === 'sent' || status === 'issued' ? null : status,
    metadata,
    addresses: [
      [d.fromLabel, invoice.business],
      [d.billToLabel, d.billTo],
    ].filter(([, value]) => value.trim()),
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
    ].filter(([, value]) => value.trim()),
  }
}
