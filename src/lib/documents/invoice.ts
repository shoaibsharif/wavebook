import type { PDFPage } from 'pdf-lib'
import type { Invoice } from '../types'
import { dateLabel, hours, money, monthLabel } from './format'
import { clean, color, link, MARGIN, width, wordmark, wrap, type Kit } from './layout'

const PAGE: [number, number] = [612, 792] // US Letter portrait
const AVAIL = PAGE[0] - 2 * MARGIN
const BOTTOM = 50

// Only the fields listed here are printed: identity, period, business/details,
// optional hours and rate (showHours), amount and the optional work-log link.
export function drawInvoice(kit: Kit, invoice: Invoice, workLog?: string) {
  const month = monthLabel(invoice.month)
  const number = invoice.number?.trim() || 'Draft'
  const footer = `WaveBook · Invoice ${number} · ${invoice.client}`
  const issued = dateLabel(invoice.issuedAt ?? new Date().toISOString())
  let page!: PDFPage
  let y = 0

  const addPage = () => {
    page = kit.doc.addPage(PAGE)
    kit.footers.set(page, footer)
    y = PAGE[1] - MARGIN
  }
  const ensure = (h: number) => {
    if (y - h < BOTTOM) {
      addPage()
      wordmark(kit, page, MARGIN, y - 16, 0.72)
      y -= 40
    }
  }
  const label = (text: string, x: number, at = y) =>
    page.drawText(text, { x, y: at, size: 7.5, font: kit.bold, color: color.blue })
  const block = (title: string, text: string, x: number, w: number, start: number) => {
    let at = start
    label(title, x, at)
    at -= 15
    for (const line of wrap(kit.regular, text, 10, w)) {
      if (at < BOTTOM) break // two-column header block: keep within the first page
      page.drawText(line, { x, y: at, size: 10, font: kit.regular, color: color.ink })
      at -= 13.5
    }
    return at
  }

  addPage()
  page.drawRectangle({ x: 0, y: PAGE[1] - 6, width: PAGE[0], height: 6, color: color.blue })
  wordmark(kit, page, MARGIN, y - 26, 1.1)
  const title = 'INVOICE'
  page.drawText(title, {
    x: PAGE[0] - MARGIN - width(kit.bold, title, 24),
    y: y - 22,
    size: 24,
    font: kit.bold,
    color: color.ink,
  })
  y -= 50
  const meta: [string, string][] = [
    ['Invoice no.', number],
    ['Date', issued],
  ]
  if (invoice.status === 'draft') meta.push(['Status', 'Draft — not issued'])
  for (const [k, v] of meta) {
    const value = clean(v)
    const vx = PAGE[0] - MARGIN - width(kit.bold, value, 10)
    page.drawText(value, { x: vx, y, size: 10, font: kit.bold, color: color.ink })
    page.drawText(k, {
      x: vx - 10 - width(kit.regular, k, 10),
      y,
      size: 10,
      font: kit.regular,
      color: color.muted,
    })
    y -= 15
  }
  y -= 14
  page.drawLine({
    start: { x: MARGIN, y },
    end: { x: PAGE[0] - MARGIN, y },
    thickness: 0.75,
    color: color.line,
  })
  y -= 24

  const half = (AVAIL - 30) / 2
  const left = invoice.business.trim() ? block('FROM', invoice.business, MARGIN, half, y) : y
  const right = block('BILL TO', invoice.client, MARGIN + half + 30, half, y)
  y = Math.min(left, right) - 6
  label('SERVICE PERIOD', MARGIN)
  page.drawText(clean(`${month}  ·  Work report version ${invoice.version}`), {
    x: MARGIN,
    y: y - 15,
    size: 10,
    font: kit.regular,
    color: color.ink,
  })
  y -= 44

  // Line items
  const cols: { label: string; w: number; right: boolean }[] = invoice.showHours
    ? [
        { label: 'Description', w: AVAIL - 270, right: false },
        { label: 'Hours', w: 70, right: true },
        { label: 'Rate', w: 100, right: true },
        { label: 'Amount', w: 100, right: true },
      ]
    : [
        { label: 'Description', w: AVAIL - 120, right: false },
        { label: 'Amount', w: 120, right: true },
      ]
  const cell = (text: string, i: number, at: number, font = kit.regular, size = 10, tone = color.ink) => {
    const x0 = MARGIN + cols.slice(0, i).reduce((s, c) => s + c.w, 0)
    const c = cols[i]!
    const t = clean(text)
    const x = c.right ? x0 + c.w - 10 - width(font, t, size) : x0 + 10
    page.drawText(t, { x, y: at, size, font, color: tone })
  }
  ensure(110)
  page.drawRectangle({ x: MARGIN, y: y - 24, width: AVAIL, height: 24, color: color.wash })
  cols.forEach((c, i) => cell(c.label, i, y - 16, kit.bold, 8.5))
  y -= 24
  page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE[0] - MARGIN, y }, thickness: 1, color: color.blue })
  const amount = money(invoice.amountCents, invoice.currency)
  cell(`Development services — ${month}`, 0, y - 20)
  cell(`As recorded in work report version ${invoice.version}`, 0, y - 34, kit.regular, 8.5, color.muted)
  if (invoice.showHours) {
    cell(hours(invoice.minutes), 1, y - 20)
    cell(`${money(invoice.rateCents, invoice.currency)}/h`, 2, y - 20)
  }
  cell(amount, cols.length - 1, y - 20, kit.bold)
  y -= 46
  page.drawLine({
    start: { x: MARGIN, y },
    end: { x: PAGE[0] - MARGIN, y },
    thickness: 0.5,
    color: color.line,
  })
  y -= 14

  const boxW = 220
  page.drawRectangle({ x: PAGE[0] - MARGIN - boxW, y: y - 44, width: boxW, height: 44, color: color.ink })
  page.drawText('TOTAL DUE', {
    x: PAGE[0] - MARGIN - boxW + 14,
    y: y - 26,
    size: 8,
    font: kit.bold,
    color: color.sky,
  })
  page.drawText(amount, {
    x: PAGE[0] - MARGIN - 14 - width(kit.bold, amount, 16),
    y: y - 28,
    size: 16,
    font: kit.bold,
    color: color.white,
  })
  y -= 72

  const section = (title: string, text: string, url?: string) => {
    ensure(40)
    label(title, MARGIN)
    y -= 15
    for (const line of wrap(kit.regular, text, 10, AVAIL)) {
      ensure(14)
      const tone = url ? color.blue : color.ink
      page.drawText(line, { x: MARGIN, y, size: 10, font: kit.regular, color: tone })
      if (url) link(kit, page, url, MARGIN, y - 3, width(kit.regular, line, 10), 13.5)
      y -= 13.5
    }
    y -= 14
  }
  if (invoice.details.trim()) section('PAYMENT DETAILS', invoice.details)
  if (workLog?.trim()) section('WORK LOG', workLog.trim(), workLog.trim())
}
