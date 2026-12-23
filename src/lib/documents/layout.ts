import { PDFDocument, rgb, type PDFFont } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import { loadFonts } from './fonts'

export const color = {
  ink: rgb(0.06, 0.13, 0.24), // #0F2140 deep navy
  line: rgb(0.84, 0.89, 0.95),
  muted: rgb(0.36, 0.42, 0.51),
}

export type Kit = { doc: PDFDocument; regular: PDFFont; bold: PDFFont }

export async function createKit(title: string): Promise<Kit> {
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  const fonts = await loadFonts()
  const [regular, bold] = await Promise.all([
    doc.embedFont(fonts.regular, { subset: true }),
    doc.embedFont(fonts.bold, { subset: true }),
  ])
  doc.setTitle(title)
  return { doc, regular, bold }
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
