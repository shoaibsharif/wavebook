import type { Invoice, Report } from './types'
import { drawInvoice } from './documents/invoice'
import { createKit, footers } from './documents/layout'
import { drawReport } from './documents/report'
import { monthLabel } from './documents/format'

export { csv } from './documents/csv'

export async function reportPdf(report: Report): Promise<Uint8Array> {
  const kit = await createKit(`WaveBook report — ${report.client} — ${monthLabel(report.month)}`)
  drawReport(kit, report)
  footers(kit)
  return kit.doc.save()
}

export async function invoicePdf(invoice: Invoice, link?: string, attachment?: Report): Promise<Uint8Array> {
  const kit = await createKit(`WaveBook invoice ${invoice.number ?? 'draft'} — ${invoice.client}`)
  drawInvoice(kit, invoice, link)
  if (attachment) drawReport(kit, attachment)
  footers(kit)
  return kit.doc.save()
}
