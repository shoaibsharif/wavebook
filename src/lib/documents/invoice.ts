import {
  degrees,
  drawText,
  PDFHexString,
  PDFString,
  rgb,
  type PDFDocument,
  type PDFFont,
  type PDFPage,
  type RGB,
} from 'pdf-lib'
import { computeLineCents, isLineTaxable, money } from '../invoice'
import {
  accentInk,
  estimateLayout,
  hexToRgb,
  invoiceColumns,
  invoiceLayout,
  lineQuantity,
  type DocumentEstimate,
  type DocumentInvoice,
  type DocumentLayout,
  type PrintableDocument,
} from './layout'

const PAGE: [number, number] = [612, 792]
const left = 40,
  right = PAGE[0] - left,
  available = right - left
const ink = rgb(0.12, 0.15, 0.19),
  muted = rgb(0.32, 0.37, 0.43),
  hairline = rgb(0.82, 0.84, 0.87)
const japanese = /([\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff]+)/u
const tintRgb = ({ red, green, blue }: RGB) => rgb(0.93 + 0.07 * red, 0.93 + 0.07 * green, 0.93 + 0.07 * blue)

// Bundled Noto Sans covers Latin, Greek and Cyrillic, but has no Han or kana glyphs.
// Use the PDF Japanese character collection for those runs, with viewer font substitution.
function japaneseFont(doc: PDFDocument) {
  const ctx = doc.context
  const cid = ctx.register(
    ctx.obj({
      Type: 'Font',
      Subtype: 'CIDFontType0',
      BaseFont: 'HeiseiKakuGo-W5',
      CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Japan1'), Supplement: 6 },
      DW: 1000,
    }),
  )
  return ctx.register(
    ctx.obj({
      Type: 'Font',
      Subtype: 'Type0',
      BaseFont: 'HeiseiKakuGo-W5-UniJIS-UTF16-H',
      Encoding: 'UniJIS-UTF16-H',
      DescendantFonts: [cid],
    }),
  )
}

type Line = { text: string; font: PDFFont; size: number; color: RGB; width: number }
function width(text: string, font: PDFFont, size: number) {
  if (!japanese.test(text)) return font.widthOfTextAtSize(text, size)
  return text
    .split(japanese)
    .reduce((sum, part, i) => sum + (i % 2 ? part.length * size : font.widthOfTextAtSize(part, size)), 0)
}

// Split long unbroken words at code point boundaries without repeatedly measuring their entire suffix.
function wrap(text: string, font: PDFFont, size: number, max: number) {
  const result: string[] = []
  for (const paragraph of text.split('\n')) {
    let line = ''
    for (const word of paragraph.split(/ +/)) {
      const next = line ? line + ' ' + word : word
      if (width(next, font, size) <= max) {
        line = next
        continue
      }
      if (line) result.push(line)
      if (width(word, font, size) <= max) {
        line = word
        continue
      }
      line = ''
      for (const char of word) {
        if (line && width(line + char, font, size) > max) {
          result.push(line)
          line = ''
        }
        line += char
      }
    }
    result.push(line)
  }
  return result
}

function decodeBase64DataUrl(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',')
  const binary = atob(dataUrl.slice(comma + 1))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export type DrawOptions = {
  logoBytesCache?: Map<string, Uint8Array>
}

export async function drawInvoice(
  doc: PDFDocument,
  invoice: DocumentInvoice,
  today: string,
  selectFont: (text: string, strong: boolean) => PDFFont,
  options?: DrawOptions,
) {
  await drawDocument(doc, invoice, invoiceLayout(invoice, today), selectFont, options)
}

export async function drawEstimate(
  doc: PDFDocument,
  estimate: DocumentEstimate,
  today: string,
  selectFont: (text: string, strong: boolean) => PDFFont,
  options?: DrawOptions,
) {
  await drawDocument(doc, estimate, estimateLayout(estimate, today), selectFont, options)
}

export async function drawDocument(
  doc: PDFDocument,
  source: PrintableDocument,
  layout: DocumentLayout,
  selectFont: (text: string, strong: boolean) => PDFFont,
  options?: DrawOptions,
) {
  const d = source.design
  const modern = d.template === 'modern',
    classic = d.template === 'classic'
  const accent = rgb(...hexToRgb(d.accent))
  const onAccent = rgb(...hexToRgb(accentInk(d.accent)))
  const heading = accentInk(d.accent) === '#ffffff' ? accent : ink
  let cjk: ReturnType<typeof japaneseFont> | undefined
  let page: PDFPage
  let y = 0
  function lines(text: string, max: number, size = 10, strong = false, color = ink): Line[] {
    if (!text) return []
    const clean = text
      .replace(/\r\n?/g, '\n')
      .replace(/\t/g, ' ')
      .replace(/\p{Cc}/gu, (char) => (char === '\n' ? char : ''))
    const font = selectFont(clean.replaceAll('\n', ''), strong)
    return wrap(clean, font, size, max).map((text) => ({
      text,
      size,
      color,
      font,
      width: width(text, font, size),
    }))
  }
  function write(line: Line | undefined, x: number, alignRight = false) {
    if (!line?.text) return
    const { text, font, size, color } = line
    if (alignRight) x -= line.width
    const baseline = y - size
    if (!japanese.test(text)) {
      page.drawText(text, { x, y: baseline, font, size, color })
      return
    }
    text.split(japanese).forEach((part, i) => {
      if (!part) return
      if (i % 2) {
        cjk ??= japaneseFont(doc)
        const name = page.node.newFontDictionary('Japanese', cjk)
        const chars = PDFHexString.of(PDFHexString.fromText(part).asString().slice(4))
        page.pushOperators(
          ...drawText(chars, {
            x,
            y: baseline,
            font: name,
            size,
            color,
            rotate: degrees(0),
            xSkew: degrees(0),
            ySkew: degrees(0),
          }),
        )
      } else page.drawText(part, { x, y: baseline, font, size, color })
      x += width(part, font, size)
    })
  }
  function rule(color = hairline, thickness = 0.55, x = left) {
    page.drawLine({ start: { x, y }, end: { x: right, y }, color, thickness })
  }
  function newPage() {
    page = doc.addPage(PAGE)
    y = PAGE[1] - left
    if (modern) page.drawRectangle({ x: 0, y: PAGE[1] - 6, width: PAGE[0], height: 6, color: accent })
    if (classic) {
      rule(heading)
      y -= 3
      rule(heading)
      y -= 16
    }
  }
  const footer = lines(d.footer, available - 85, 8, false, muted)
  const longFooter = footer.length > 5
  const bottom = 48 + (longFooter ? 0 : Math.max(0, footer.length - 1) * 11)
  function ensure(height: number) {
    if (y - height < bottom) newPage()
  }
  function block(content: Line[], x = left, alignRight = false) {
    for (const line of content) {
      ensure(line.size + 5)
      write(line, x, alignRight)
      y -= line.size + 5
    }
  }
  newPage()
  const start = y
  if (d.headerStyle === 'name') block(lines(d.businessName, 236, 17, true))
  if (d.headerStyle === 'logo' && d.logoDataUrl) {
    let rawLogo = options?.logoBytesCache?.get(d.logoDataUrl)
    if (!rawLogo) {
      rawLogo = decodeBase64DataUrl(d.logoDataUrl)
      options?.logoBytesCache?.set(d.logoDataUrl, rawLogo)
    }
    const logo = await (d.logoDataUrl.startsWith('data:image/png')
      ? doc.embedPng(rawLogo)
      : doc.embedJpg(rawLogo))
    const size = logo.scaleToFit(160, 48)
    page!.drawImage(logo, { x: left, y: y - size.height, ...size })
    y -= size.height
  }
  const brandBottom = y
  y = start
  block(lines(layout.title, 280, 23, true, heading), right, true)
  block(lines(d.subtitle, 280, 10, false, muted), right, true)
  y -= 9
  for (const [key, value] of layout.metadata) {
    const parts = lines(value, 157)
    for (const [i, part] of parts.entries()) {
      ensure(15)
      if (!i) write(lines(key, 100, 9, false, muted)[0], right - 232)
      write(part, right, true)
      y -= 15
    }
  }
  if (layout.status) {
    const { tone, label: statusText } = layout.status
    ensure(20)
    const color =
      tone === 'success'
        ? rgb(0.05, 0.39, 0.26)
        : tone === 'danger'
          ? rgb(0.65, 0.17, 0.15)
          : tone === 'info'
            ? rgb(0.08, 0.31, 0.62)
            : tone === 'warn'
              ? rgb(0.55, 0.35, 0.04)
              : muted
    const label = lines(statusText, 140, 9, true, color)[0]
    write(lines('Status', 100, 9, false, muted)[0], right - 232)
    const x = right - label.width - 14
    const fill = tintRgb(color)
    for (const center of [x + 8, right - 8]) page!.drawCircle({ x: center, y: y - 6, size: 8, color: fill })
    page!.drawRectangle({ x: x + 8, y: y - 14, width: label.width - 2, height: 16, color: fill })
    write(label, right - 7, true)
    y -= 18
  }
  if (doc.getPageCount() === 1) y = Math.min(y, brandBottom)
  y -= classic ? 28 : 20
  const addresses = layout.addresses.map(([label, value]) => [
    ...lines(label, 162, 9, true, heading),
    ...lines(value, 162),
  ])
  const amount = [
    ...lines(layout.amountLabel, 168, 9, true, heading),
    ...lines(layout.amountValue, 168, 19, true),
  ]
  ensure(54)
  for (let i = 0; i < Math.max(amount.length, ...addresses.map((a) => a.length)); i++) {
    const height = i >= 1 && i < amount.length - 1 ? 24 : 15
    ensure(height)
    addresses.forEach((address, index) => write(address[i], left + index * 182))
    write(amount[i], right, true)
    y -= height
  }
  y -= classic ? 30 : 20
  const widths = source.showHours ? [242, 86, 94, 110] : [402, 130]
  function drawRow(cells: Line[][], i: number) {
    let x = left
    cells.forEach((cell, index) => {
      write(cell[i], index ? x + widths[index] - 7 : x + 7, index !== 0)
      x += widths[index]
    })
  }
  const labels = invoiceColumns(source.showHours).map((key, i) =>
    lines(d.columnLabels[key], widths[i] - 14, 9, true, heading),
  )
  const labelCount = Math.max(1, ...labels.map((c) => c.length))
  const headerHeight = labelCount * 13 + 14
  function tableHeader() {
    if (modern)
      page.drawRectangle({
        x: left,
        y: y - headerHeight,
        width: available,
        height: headerHeight,
        color: tintRgb(accent),
      })
    else rule(classic ? heading : hairline)
    y -= 7
    for (let i = 0; i < labelCount; i++) {
      drawRow(labels, i)
      y -= 13
    }
    y -= 7
    rule(modern ? accent : classic ? heading : hairline, modern ? 1.3 : 0.55)
  }
  ensure(headerHeight + 58)
  tableHeader()
  for (const [index, item] of d.lineItems.entries()) {
    const quantity = String(lineQuantity(item)) + (d.showUnit && item.unit ? ' ' + item.unit : '')
    const exemptNote =
      d.tax.rate > 0 && !isLineTaxable(item) ? lines('(Non-taxable)', widths[0] - 14, 8, false, muted) : []
    const cells = [
      [
        ...lines(item.title, widths[0] - 14, 10, false),
        ...lines(item.description, widths[0] - 14, 9, false, muted),
        ...exemptNote,
      ],
      ...(source.showHours
        ? [lines(quantity, widths[1] - 14), lines(money(item.rateCents, source.currency), widths[2] - 14)]
        : []),
      lines(money(computeLineCents(item), source.currency), 96, 10, true),
    ]
    const count = Math.max(...cells.map((c) => c.length))
    const last = index === d.lineItems.length - 1
    const keepWithTotal = last ? 46 + (layout.adjustments.length + layout.afterTotal.length) * 18 : 0
    if (index && y - bottom < Math.min(count * 14 + 12, 54) + keepWithTotal) {
      newPage()
      tableHeader()
    }
    y -= 6
    for (let i = 0; i < count; i++) {
      if (y - bottom < 20 + (i === count - 1 ? keepWithTotal : 0)) {
        newPage()
        tableHeader()
        y -= 6
      }
      drawRow(cells, i)
      y -= 14
    }
    y -= 6
    rule(classic ? heading : hairline)
  }
  y -= 10
  ensure(36 + (layout.adjustments.length + layout.afterTotal.length) * 18)
  for (const [label, value] of layout.adjustments) {
    const keys = lines(label, 164, 10, false, muted)
    const values = lines(value, 127)
    for (let i = 0; i < Math.max(keys.length, values.length); i++) {
      ensure(16)
      write(keys[i], right - 310)
      write(values[i], right - 7, true)
      y -= 16
    }
    y -= 2
  }
  const totalColor = modern ? onAccent : heading
  const keys = lines(layout.totalLabel, 150, 13, true, totalColor)
  const values = lines(layout.total, 148, 13, true, totalColor)
  const count = Math.max(keys.length, values.length)
  const height = count * 18 + 14
  ensure(height + 4)
  y -= 4
  if (modern) page!.drawRectangle({ x: right - 318, y: y - height, width: 318, height, color: accent })
  else rule(heading, 0.75, right - 318)
  y -= 7
  for (let i = 0; i < count; i++) {
    write(keys[i], right - 310)
    write(values[i], right - 7, true)
    y -= 18
  }
  y -= 7
  if (layout.afterTotal.length) {
    y -= 4
    for (const [label, value] of layout.afterTotal) {
      const aKeys = lines(label, 164, 10, false, muted)
      const aValues = lines(value, 127)
      for (let i = 0; i < Math.max(aKeys.length, aValues.length); i++) {
        ensure(16)
        write(aKeys[i], right - 310)
        write(aValues[i], right - 7, true)
        y -= 16
      }
      y -= 2
    }
  }
  if (layout.payments.length) {
    y -= 18
    ensure(34)
    block(lines('Payments', available, 9, true, heading))
    for (const payment of layout.payments) {
      const description = [payment.date, payment.method].filter(Boolean).join(' · ')
      const leftLines = lines(description, available - 140, 10, false, muted)
      const rightLines = lines(payment.amount, 120, 10, true, ink)
      const rows = Math.max(leftLines.length, rightLines.length)
      for (let i = 0; i < rows; i++) {
        ensure(16)
        write(leftLines[i], left)
        write(rightLines[i], right, true)
        y -= 15
      }
    }
  }
  for (const [label, value] of layout.sections) {
    y -= 18
    ensure(29)
    block(lines(label, available, 9, true, heading))
    block(lines(value, available))
  }
  if (longFooter) {
    y -= 16
    block(footer)
  }
  const pages = doc.getPages()
  pages.forEach((p, i) => {
    page = p
    y = bottom - 14
    rule()
    y -= 7
    write(lines('Page ' + (i + 1) + ' of ' + pages.length, 85, 8, false, muted)[0], right, true)
    if (!longFooter)
      for (const line of footer) {
        write(line, left)
        y -= 11
      }
  })
}
