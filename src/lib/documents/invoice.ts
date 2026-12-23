import type { Invoice, PublicInvoice } from '../types'
import { computeInvoiceTotals, computeLineCents, money, resolveInvoiceDesign } from '../invoice'
import { color, MARGIN, width, wrap, type Kit } from './layout'

const PAGE: [number, number] = [612, 792]
const AVAIL = PAGE[0] - 2 * MARGIN

export function drawInvoice(kit: Kit, invoice: Invoice | PublicInvoice) {
  const d = resolveInvoiceDesign(invoice)
  const amount = (cents: number) => money(cents, invoice.currency)
  let page = kit.doc.addPage(PAGE)
  let y = PAGE[1] - MARGIN - 16
  function ensure(height: number) {
    if (y - height < MARGIN) {
      page = kit.doc.addPage(PAGE)
      y = PAGE[1] - MARGIN - 16
    }
  }
  function block(text: string, bold = false, size = 10) {
    const font = bold ? kit.bold : kit.regular
    if (!text) return
    for (const line of wrap(font, text, size, AVAIL)) {
      ensure(size + 5)
      page.drawText(line, { x: MARGIN, y, size, font, color: color.ink })
      y -= size + 5
    }
    y -= 5
  }
  function section(label: string, text: string) {
    if (!text) return
    ensure(40)
    block(label, true, 9)
    block(text)
  }

  block([d.title, invoice.number || d.customNumber].filter(Boolean).join('  '), true, 21)
  block(d.subtitle)
  if (invoice.status === 'draft') block('Draft', true)
  if (invoice.paidAt) block('Paid', true)
  block(
    [
      d.issueDate && 'Issued ' + d.issueDate,
      d.dueDate && 'Due ' + d.dueDate,
      d.poNumber && 'PO ' + d.poNumber,
    ]
      .filter(Boolean)
      .join('   ·   '),
  )
  section(d.fromLabel, [d.businessName, invoice.business].filter(Boolean).join('\n'))
  section(d.billToLabel, d.billTo)

  const labels = d.columnLabels
  const widths = invoice.showHours ? [AVAIL - 300, 80, 105, 115] : [AVAIL - 120, 120]
  function row(cells: string[], bold = false) {
    const font = bold ? kit.bold : kit.regular
    const columns = cells.map((text, index) => wrap(font, text, 9, widths[index] - 8))
    const count = Math.max(...columns.map((lines) => lines.length))
    for (let line = 0; line < count; line++) {
      ensure(14)
      let x = MARGIN
      columns.forEach((lines, index) => {
        const text = lines[line] ?? ''
        const align = index === 0 ? 0 : widths[index] - width(font, text, 9)
        if (text) page.drawText(text, { x: x + align, y, size: 9, font, color: color.ink })
        x += widths[index]
      })
      y -= 14
    }
    y -= 6
  }
  ensure(48)
  row([labels.description, ...(invoice.showHours ? [labels.quantity, labels.rate] : []), labels.amount], true)
  for (const line of d.lineItems) {
    const quantity = line.minutes === undefined ? line.quantity : Number((line.minutes / 60).toFixed(4))
    const units = d.showUnit && line.unit ? ' ' + line.unit : ''
    row([
      [line.title, line.description].filter(Boolean).join('\n'),
      ...(invoice.showHours ? [String(quantity) + units, amount(line.rateCents)] : []),
      amount(computeLineCents(line)),
    ])
  }
  const totals = computeInvoiceTotals(d.lineItems, d.discount, d.tax)
  ensure(90)
  page.drawLine({ start: { x: MARGIN, y }, end: { x: MARGIN + AVAIL, y }, thickness: 0.6, color: color.line })
  y -= 20
  if (totals.discountCents || d.tax.rate) block('Subtotal  ' + amount(totals.subtotalCents))
  if (totals.discountCents) block(d.discount.label + '  −' + amount(totals.discountCents))
  if (d.tax.rate) block(`${d.tax.label} (${d.tax.rate}%)  ${amount(totals.taxCents)}`)
  if (d.tax.taxNumber) block(d.tax.taxNumber)
  block(d.totalLabel + '  ' + amount(invoice.amountCents), true, 14)
  section(d.detailsLabel, invoice.details)
  section(d.notesLabel, d.notes)
  block(d.footer, false, 9)
}
