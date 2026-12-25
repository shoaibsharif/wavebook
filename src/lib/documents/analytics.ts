import { rgb, type PDFDocument, type PDFFont } from 'pdf-lib'
import type { BusinessReport, BusinessReportKind } from '../analytics'

type Kit = { doc: PDFDocument; selectFont: (text: string, strong: boolean) => PDFFont }
const widths: Record<BusinessReportKind, number[]> = {
  'revenue-by-client': [32, 13, 18, 18, 19],
  'invoice-details': [8.5, 11.5, 8.5, 8.5, 8.5, 8, 7, 6.5, 8, 8, 8.5, 8.5],
  'accounts-aging': [22, 12, 12, 12, 12, 12, 18],
  'payments-collected': [13, 15, 22, 13, 22, 15],
  'time-entry-details': [10, 13, 13, 11, 16, 11, 8, 9, 9],
  'tax-summary': [23, 10, 19, 11, 19, 18],
}
const ink = rgb(0.09, 0.15, 0.23)
const muted = rgb(0.32, 0.38, 0.45)
const line = rgb(0.82, 0.85, 0.88)
const tint = rgb(0.95, 0.96, 0.97)
const margin = 36,
  width = 792 - 2 * margin,
  bottom = 54
const size = 9,
  leading = 12,
  padding = 6

function wrap(value: string, font: PDFFont, max: number, fontSize: number) {
  const lines: string[] = []
  const fits = (text: string) => font.widthOfTextAtSize(text, fontSize) <= max
  for (const paragraph of value.split('\n')) {
    let current = ''
    for (const word of paragraph.split(/ +/)) {
      const next = current ? current + ' ' + word : word
      if (fits(next)) {
        current = next
        continue
      }
      if (current) lines.push(current)
      if (fits(word)) {
        current = word
        continue
      }
      current = ''
      for (const char of word) {
        if (!fits(current + char)) {
          lines.push(current)
          current = ''
        }
        current += char
      }
    }
    lines.push(current)
  }
  return lines
}

export function drawBusinessReport({ doc, selectFont }: Kit, report: BusinessReport) {
  const addPage = () => doc.addPage([792, 612])
  let page = addPage(),
    y = 576
  const columns = widths[report.kind].map((percent) => (width * percent) / 100)
  const clean = (value: string) =>
    value
      .replace(/\r\n?/g, '\n')
      .replace(/\t/g, ' ')
      .replace(/\p{Cc}/gu, (char) => (char === '\n' ? char : ''))
  function write(
    text: string,
    x: number,
    top: number,
    fontSize = size,
    strong = false,
    color = ink,
    right = false,
  ) {
    if (!text) return
    const font = selectFont(text, strong)
    if (right) x -= font.widthOfTextAtSize(text, fontSize)
    page.drawText(text, { x, y: top - fontSize, size: fontSize, font, color })
  }
  function lines(value: string, max: number, fontSize: number, strong = false) {
    const text = clean(value)
    return wrap(text, selectFont(text.replaceAll('\n', ''), strong), max, fontSize)
  }
  const company = clean(report.companyName).replaceAll('\n', ' ')
  const subtitle = [company, report.periodLabel, report.currency].filter(Boolean).join(' · ')
  write(report.title, margin, y, 22, true)
  y -= 30
  for (const text of lines(subtitle, width, 10)) {
    write(text, margin, y, 10, false, muted)
    y -= 14
  }
  y -= 16
  const step = (width + 10) / report.summary.length
  report.summary.forEach(({ label, value }, index) => {
    const x = margin + step * index
    page.drawRectangle({ x, y: y - 52, width: step - 10, height: 52, borderColor: line, borderWidth: 0.7 })
    write(label, x + 12, y - 9, 9, false, muted)
    const valueSize = Math.min(15, (step - 34) / selectFont(value, true).widthOfTextAtSize(value, 1))
    write(value, x + 12, y - 24, valueSize, true)
  })
  y -= 70

  function drawBlock(cells: string[][], start: number, count: number, strong: boolean) {
    const height = count * leading + padding * 2
    if (strong) page.drawRectangle({ x: margin, y: y - height, width, height, color: tint })
    let x = margin
    cells.forEach((cell, index) => {
      const right = report.columns[index].align === 'right'
      const anchor = x + (right ? columns[index] - padding : padding)
      for (let i = 0; i < count; i++)
        write(cell[start + i], anchor, y - padding - i * leading, size, strong, ink, right)
      x += columns[index]
    })
    y -= height
    page.drawLine({ start: { x: margin, y }, end: { x: margin + width, y }, thickness: 0.6, color: line })
  }
  const split = (cells: string[], strong: boolean) =>
    cells.map((text, i) => lines(text, columns[i] - padding * 2, size, strong))
  const header = split(
    report.columns.map((c) => c.label),
    true,
  )
  const heightInLines = (cells: string[][]) => Math.max(...cells.map((c) => c.length))
  const headerLines = heightInLines(header)
  const capacity = () => Math.floor((y - bottom - padding * 2) / leading)
  drawBlock(header, 0, headerLines, true)
  const fullPageLines = Math.floor((576 - bottom - padding * 4) / leading) - headerLines
  function row(values: string[], strong = false) {
    const cells = split(values, strong)
    const length = heightInLines(cells)
    let offset = 0
    // Keep normal rows together, splitting only those taller than the available page.
    while (offset < length) {
      if (capacity() < 1 || (length <= fullPageLines && length > capacity())) {
        page = addPage()
        y = 576
        drawBlock(header, 0, headerLines, true)
      }
      const count = Math.min(length - offset, capacity())
      drawBlock(cells, offset, count, strong)
      offset += count
    }
  }
  for (const { cells } of report.rows) row(cells)
  if (report.totalsRow) row(report.totalsRow, true)
  const footer = [company, report.title, report.periodLabel].filter(Boolean).join(' · ')
  const footerLines = lines(footer, width - 95, 8)
  const pages = doc.getPages()
  pages.forEach((p, i) => {
    page = p
    footerLines.forEach((text, index) => write(text, margin, 40 - index * 10, 8, false, muted))
    write('Page ' + (i + 1) + ' of ' + pages.length, margin + width, 40, 8, false, muted, true)
  })
}
