import { PDFArray, PDFDocument, PDFName, PDFString, rgb, type PDFFont, type PDFPage } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import { loadFonts } from './fonts'
import { safeLink } from './format'

export const color = {
  ink: rgb(0.06, 0.13, 0.24), // #0F2140 deep navy
  blue: rgb(0.15, 0.39, 0.92), // #2563EB
  sky: rgb(0.38, 0.65, 0.98), // #60A5FA
  wash: rgb(0.93, 0.96, 1), // #EEF5FF
  zebra: rgb(0.97, 0.98, 1),
  line: rgb(0.84, 0.89, 0.95),
  muted: rgb(0.36, 0.42, 0.51),
  white: rgb(1, 1, 1),
}

export type Kit = { doc: PDFDocument; regular: PDFFont; bold: PDFFont; footers: Map<PDFPage, string> }

export async function createKit(title: string): Promise<Kit> {
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  const fonts = await loadFonts()
  const [regular, bold] = await Promise.all([
    doc.embedFont(fonts.regular, { subset: true }),
    doc.embedFont(fonts.bold, { subset: true }),
  ])
  doc.setTitle(title)
  doc.setCreator('WaveBook')
  doc.setProducer('WaveBook')
  return { doc, regular, bold, footers: new Map() }
}

// Glyph-safe text: no control characters (pdf-lib cannot draw them).
export const clean = (text: string): string =>
  text.replace(/\p{Cc}/gu, (char) => {
    if (char === '\t') return ' '
    if (char === '\n') return char
    return ''
  })

export function width(font: PDFFont, text: string, size: number): number {
  return font.widthOfTextAtSize(text, size)
}

// Word wrap honouring explicit newlines; words wider than the box are broken by character.
export function wrap(font: PDFFont, text: string, size: number, max: number): string[] {
  const out: string[] = []
  for (const para of clean(text).replace(/\r\n?/g, '\n').split('\n')) {
    let line = ''
    for (const word of para.split(/ +/)) {
      const candidate = line ? `${line} ${word}` : word
      if (width(font, candidate, size) <= max) {
        line = candidate
        continue
      }
      if (line) out.push(line)
      line = ''
      let rest = word
      while (width(font, rest, size) > max && rest.length > 1) {
        let lo = 1
        let hi = rest.length - 1
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2)
          if (width(font, rest.slice(0, mid), size) <= max) lo = mid
          else hi = mid - 1
        }
        const n = lo
        out.push(rest.slice(0, n))
        rest = rest.slice(n)
      }
      line = rest
    }
    out.push(line)
  }
  return out
}

export function link(kit: Kit, page: PDFPage, url: string, x: number, y: number, w: number, h: number) {
  const href = safeLink(url)
  if (!href) return
  const annot = kit.doc.context.obj({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: [x, y, x + w, y + h],
    Border: [0, 0, 0],
    A: { Type: 'Action', S: 'URI', URI: PDFString.of(href) },
  })
  const ref = kit.doc.context.register(annot)
  const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray)
  if (annots) annots.push(ref)
  else page.node.set(PDFName.of('Annots'), kit.doc.context.obj([ref]))
}

// Logo mark (rounded tile with two waves) plus the WaveBook wordmark. Returns drawn width.
export function wordmark(kit: Kit, page: PDFPage, x: number, y: number, size = 1): number {
  const tile = 22 * size
  page.drawRectangle({
    x,
    y,
    width: tile,
    height: tile,
    color: color.blue,
    borderColor: color.blue,
    borderWidth: 0,
  })
  page.drawSvgPath('M3 9 C 6 5.5, 9 5.5, 11 9 S 16 12.5, 19 9', {
    x,
    y: y + tile,
    scale: size,
    borderColor: color.white,
    borderWidth: 1.8 * size,
  })
  page.drawSvgPath('M3 15 C 6 11.5, 9 11.5, 11 15 S 16 18.5, 19 15', {
    x,
    y: y + tile,
    scale: size,
    borderColor: color.sky,
    borderWidth: 1.8 * size,
  })
  const fs = 15 * size
  const tx = x + tile + 7 * size
  const ty = y + (tile - fs * 0.7) / 2
  page.drawText('Wave', { x: tx, y: ty, size: fs, font: kit.bold, color: color.ink })
  const w = width(kit.bold, 'Wave', fs)
  page.drawText('Book', { x: tx + w, y: ty, size: fs, font: kit.regular, color: color.blue })
  return tile + 7 * size + w + width(kit.regular, 'Book', fs)
}

export const MARGIN = 40

export function footers(kit: Kit) {
  const pages = kit.doc.getPages()
  pages.forEach((page, i) => {
    const { width: w } = page.getSize()
    const size = 8
    page.drawLine({
      start: { x: MARGIN, y: 30 },
      end: { x: w - MARGIN, y: 30 },
      thickness: 0.5,
      color: color.line,
    })
    page.drawText(clean(kit.footers.get(page) ?? 'WaveBook'), {
      x: MARGIN,
      y: 18,
      size,
      font: kit.regular,
      color: color.muted,
    })
    const label = `Page ${i + 1} of ${pages.length}`
    page.drawText(label, {
      x: w - MARGIN - width(kit.regular, label, size),
      y: 18,
      size,
      font: kit.regular,
      color: color.muted,
    })
  })
}
