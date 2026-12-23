import fontkit from '@pdf-lib/fontkit'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { loadFonts } from './documents/fonts'
import { drawInvoice } from './documents/invoice'
import type { DocumentInvoice } from './documents/layout'

export async function invoicePdf(
  invoice: DocumentInvoice,
  today = 'today' in invoice ? invoice.today : new Date().toISOString().slice(0, 10),
): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const { font, title, customNumber } = invoice.design
  doc.setTitle([title, invoice.number || customNumber || 'Draft', invoice.client].filter(Boolean).join(' · '))
  doc.registerFontkit(fontkit)
  const fonts = await loadFonts()
  const [regular, bold] = await Promise.all([
    doc.embedFont(fonts.regular, { subset: true }),
    doc.embedFont(fonts.bold, { subset: true }),
  ])
  const standard =
    font === 'sans'
      ? null
      : font === 'serif'
        ? [
            doc.embedStandardFont(StandardFonts.TimesRoman),
            doc.embedStandardFont(StandardFonts.TimesRomanBold),
          ]
        : [doc.embedStandardFont(StandardFonts.Courier), doc.embedStandardFont(StandardFonts.CourierBold)]
  const supported = new Set(standard?.[0].getCharacterSet())
  function selectFont(text: string, strong: boolean) {
    if (standard && Array.from(text).every((c) => supported.has(c.codePointAt(0)!)))
      return standard[strong ? 1 : 0]
    return strong ? bold : regular
  }
  await drawInvoice(doc, invoice, today, selectFont)
  return doc.save()
}
