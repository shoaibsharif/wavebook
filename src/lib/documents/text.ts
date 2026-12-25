import {
  degrees,
  drawText,
  PDFHexString,
  PDFString,
  type PDFDocument,
  type PDFFont,
  type PDFPage,
  type RGB,
} from 'pdf-lib'

export const japanese = /([\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]+)/u

// Bundled Noto Sans covers Latin, Greek and Cyrillic, but has no Han or kana glyphs.
// Use the PDF Japanese character collection for those runs, with viewer font substitution.
export function japaneseFont(doc: PDFDocument) {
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

export function measureTextWidth(text: string, font: PDFFont, size: number) {
  if (!japanese.test(text)) return font.widthOfTextAtSize(text, size)
  return text
    .split(japanese)
    .reduce((sum, part, i) => sum + (i % 2 ? part.length * size : font.widthOfTextAtSize(part, size)), 0)
}

export function drawMixedText({
  page,
  text,
  x,
  baseline,
  font,
  size,
  color,
  getCjk,
}: {
  page: PDFPage
  text: string
  x: number
  baseline: number
  font: PDFFont
  size: number
  color: RGB
  getCjk: () => ReturnType<typeof japaneseFont>
}) {
  if (!text) return
  if (!japanese.test(text)) {
    page.drawText(text, { x, y: baseline, font, size, color })
    return
  }
  let cursor = x
  text.split(japanese).forEach((part, i) => {
    if (!part) return
    if (i % 2) {
      const name = page.node.newFontDictionary('Japanese', getCjk())
      const chars = PDFHexString.of(PDFHexString.fromText(part).asString().slice(4))
      page.pushOperators(
        ...drawText(chars, {
          x: cursor,
          y: baseline,
          font: name,
          size,
          color,
          rotate: degrees(0),
          xSkew: degrees(0),
          ySkew: degrees(0),
        }),
      )
    } else {
      page.drawText(part, { x: cursor, y: baseline, font, size, color })
    }
    cursor += measureTextWidth(part, font, size)
  })
}
