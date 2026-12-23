import type { Invoice, PublicInvoice } from './types'
import { drawInvoice } from './documents/invoice'
import { createKit, footers } from './documents/layout'

export async function invoicePdf(invoice: Invoice | PublicInvoice): Promise<Uint8Array> {
  const kit = await createKit(`${invoice.design.title} ${invoice.number ?? 'draft'} — ${invoice.client}`)
  drawInvoice(kit, invoice)
  footers(kit)
  return kit.doc.save()
}
