import fontkit from '@pdf-lib/fontkit'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import type { BusinessReport } from './analytics'
import { drawBusinessReport } from './documents/analytics'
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
  const selectFont = await documentFonts(doc, font)
  await drawInvoice(doc, invoice, today, selectFont)
  return doc.save()
}

async function documentFonts(doc: PDFDocument, font: DocumentInvoice['design']['font'] | 'helvetica') {
  doc.registerFontkit(fontkit)
  const fonts = await loadFonts()
  const [regular, bold] = await Promise.all([
    doc.embedFont(fonts.regular, { subset: true }),
    doc.embedFont(fonts.bold, { subset: true }),
  ])
  const standard =
    font === 'sans'
      ? null
      : font === 'helvetica'
        ? [doc.embedStandardFont(StandardFonts.Helvetica), doc.embedStandardFont(StandardFonts.HelveticaBold)]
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
  return selectFont
}

export async function businessReportPdf(report: BusinessReport): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  doc.setTitle([report.title, report.companyName, report.periodLabel].filter(Boolean).join(' · '))
  const selectFont = await documentFonts(doc, 'helvetica')
  drawBusinessReport({ doc, selectFont }, report)
  return doc.save()
}

function csvCell(value: string) {
  const safe = /^(?:[\t\r\n]|\s*[=+@-])/.test(value) ? "'" + value : value
  return '"' + safe.replaceAll('"', '""').replace(/\r\n?|\n/g, '\r\n') + '"'
}

export function businessReportCsv(report: BusinessReport) {
  const rows = [report.columns.map((c) => c.label), ...report.rows.map((r) => r.cells)]
  if (report.totalsRow) rows.push(report.totalsRow)
  return '\ufeff' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n'
}
