import fontkit from '@pdf-lib/fontkit'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import type { BusinessReport } from './analytics'
import { drawBusinessReport } from './documents/analytics'
import { loadFonts, type FontBytes } from './documents/fonts'
import { drawEstimate, drawInvoice, type DrawOptions } from './documents/invoice'
import type { DocumentEstimate, DocumentInvoice } from './documents/layout'
import { createZip, safePdfFilename, type ZipEntry } from './zip'

export async function invoicePdf(
  invoice: DocumentInvoice,
  today = 'today' in invoice ? invoice.today : new Date().toISOString().slice(0, 10),
  options?: DrawOptions & { fonts?: FontBytes },
): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const { font, title, customNumber } = invoice.design
  doc.setTitle([title, invoice.number || customNumber || 'Draft', invoice.client].filter(Boolean).join(' · '))
  const selectFont = await documentFonts(doc, font, options?.fonts)
  await drawInvoice(doc, invoice, today, selectFont, options)
  return doc.save()
}

export async function estimatePdf(
  estimate: DocumentEstimate,
  today = 'today' in estimate ? estimate.today : new Date().toISOString().slice(0, 10),
  options?: DrawOptions & { fonts?: FontBytes },
): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const { font, title, customNumber } = estimate.design
  doc.setTitle(
    [title, estimate.number || customNumber || 'Draft', estimate.client].filter(Boolean).join(' · '),
  )
  const selectFont = await documentFonts(doc, font, options?.fonts)
  await drawEstimate(doc, estimate, today, selectFont, options)
  return doc.save()
}

export type BulkZipResult<T extends DocumentInvoice = DocumentInvoice> = {
  zip: Uint8Array | null
  succeeded: number
  failed: { invoice: T; label: string; error: string }[]
  cancelled: boolean
}

export async function bulkInvoicesZip<T extends DocumentInvoice>(
  invoices: T[],
  today: string,
  options?: {
    signal?: AbortSignal
    onProgress?: (completed: number, total: number) => void
    renderPdf?: (
      invoice: T,
      today: string,
      drawOpts: DrawOptions & { fonts: FontBytes },
    ) => Promise<Uint8Array>
  },
): Promise<BulkZipResult<T>> {
  const total = invoices.length
  if (!total) return { zip: null, succeeded: 0, failed: [], cancelled: false }
  const fonts = await loadFonts()
  const logoBytesCache = new Map<string, Uint8Array>()
  const usedNames = new Set<string>()
  const entries: ZipEntry[] = []
  const failed: BulkZipResult<T>['failed'] = []
  const render = options?.renderPdf ?? invoicePdf

  for (let i = 0; i < total; i++) {
    if (options?.signal?.aborted) {
      return { zip: null, succeeded: entries.length, failed, cancelled: true }
    }
    const invoice = invoices[i]
    const label = invoice.number || invoice.design.customNumber || 'Draft'
    const clientPart = invoice.client || invoice.design.billTo.split('\n')[0] || ''
    try {
      const data = await render(invoice, today, { fonts, logoBytesCache })
      if (options?.signal?.aborted) {
        return { zip: null, succeeded: entries.length, failed, cancelled: true }
      }
      const name = safePdfFilename([label, clientPart], usedNames, 'invoice')
      entries.push({ name, data })
    } catch (err) {
      failed.push({
        invoice,
        label,
        error: err instanceof Error ? err.message : 'PDF generation failed.',
      })
    }
    options?.onProgress?.(i + 1, total)
    if (i + 1 < total) await new Promise((resolve) => setTimeout(resolve, 0))
  }

  if (options?.signal?.aborted) {
    return { zip: null, succeeded: entries.length, failed, cancelled: true }
  }
  const zip = entries.length > 0 ? createZip(entries) : null
  return { zip, succeeded: entries.length, failed, cancelled: false }
}

async function documentFonts(
  doc: PDFDocument,
  font: DocumentInvoice['design']['font'] | 'helvetica',
  preloaded?: FontBytes,
) {
  doc.registerFontkit(fontkit)
  const fonts = preloaded ?? (await loadFonts())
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

// Strict numeric/money/percent shapes safe from spreadsheet formula or cell-reference evaluation
// (rejects -A1, +A1, -A$500, -1*AB, -1&A, +C|X!1, while allowing -$87.00, +$100.00, -CA$100.00, -A$500.00, -12.4%, CHF 1,234.56).
const SAFE_NUMERIC_CELL = new RegExp(
  '^(?:' +
    '[+-]?\\d[\\d,]*(?:\\.\\d+)?%?' +
    '|[+-]?\\p{Sc}[\\s\\u00A0]?\\d[\\d,]*(?:\\.\\d+)?' +
    '|[+-]?[A-Z]{1,3}\\p{Sc}[\\s\\u00A0]?\\d[\\d,]*\\.\\d{2,3}' +
    '|[+-]?[A-Z]{3}[\\s\\u00A0]\\d[\\d,]*(?:\\.\\d+)?' +
    '|[+-]?\\d[\\d,]*(?:\\.\\d+)?[\\s\\u00A0](?:\\p{Sc}|[A-Z]{3})' +
    ')$',
  'u',
)

function csvCell(value: string, align: 'left' | 'right' = 'left') {
  const safe =
    align === 'right' && SAFE_NUMERIC_CELL.test(value)
      ? value
      : /^(?:[\t\r\n]|\s*[=+@-])/.test(value)
        ? "'" + value
        : value
  return '"' + safe.replaceAll('"', '""').replace(/\r\n?|\n/g, '\r\n') + '"'
}

export function businessReportCsv(report: BusinessReport) {
  const colCount = report.columns.length
  const noteRow = (text: string) =>
    [csvCell(text, 'left'), ...Array.from({ length: Math.max(0, colCount - 1) }, () => '""')].join(',')
  const header = report.columns.map((c) => csvCell(c.label, 'left')).join(',')
  const body = report.rows.map((r) =>
    r.cells.map((cell, i) => csvCell(cell, report.columns[i]?.align ?? 'left')).join(','),
  )
  const lines = [header, ...body]
  if (report.totalsRow) {
    lines.push(report.totalsRow.map((cell, i) => csvCell(cell, report.columns[i]?.align ?? 'left')).join(','))
  }
  if (report.subtitleNote) lines.push(noteRow(report.subtitleNote))
  if (report.footnote) lines.push(noteRow(report.footnote))
  return '\ufeff' + lines.join('\r\n') + '\r\n'
}
