import fontkit from '@pdf-lib/fontkit'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import type { BusinessReport } from './analytics'
import { drawBusinessReport } from './documents/analytics'
import { loadFonts, type FontBytes } from './documents/fonts'
import { drawEstimate, drawInvoice, type DrawOptions } from './documents/invoice'
import type { DocumentEstimate, DocumentInvoice } from './documents/layout'
import type { Invoice } from './types'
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

export type BulkZipResult = {
  zip: Uint8Array | null
  succeeded: number
  failed: { invoice: Invoice; label: string; error: string }[]
  cancelled: boolean
}

export async function bulkInvoicesZip(
  invoices: Invoice[],
  today: string,
  options?: {
    signal?: AbortSignal
    onProgress?: (completed: number, total: number) => void
    renderPdf?: (
      invoice: Invoice,
      today: string,
      drawOpts: DrawOptions & { fonts: FontBytes },
    ) => Promise<Uint8Array>
  },
): Promise<BulkZipResult> {
  const total = invoices.length
  if (!total) return { zip: null, succeeded: 0, failed: [], cancelled: false }
  const fonts = await loadFonts()
  const logoBytesCache = new Map<string, Uint8Array>()
  const usedNames = new Set<string>()
  const entries: ZipEntry[] = []
  const failed: BulkZipResult['failed'] = []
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

const SAFE_NUMERIC_CELL =
  /^[+-]?(?:[^\d=+\-@\t\r\n()]{0,5}\s*)?\d[\d,\s]*(?:\.\d+)?(?:\s*[^\d=+\-@\t\r\n()]{0,5}|%)?$/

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
  const header = report.columns.map((c) => csvCell(c.label, 'left')).join(',')
  const body = report.rows.map((r) =>
    r.cells.map((cell, i) => csvCell(cell, report.columns[i]?.align ?? 'left')).join(','),
  )
  const lines = [header, ...body]
  if (report.totalsRow) {
    lines.push(report.totalsRow.map((cell, i) => csvCell(cell, report.columns[i]?.align ?? 'left')).join(','))
  }
  return '\ufeff' + lines.join('\r\n') + '\r\n'
}
