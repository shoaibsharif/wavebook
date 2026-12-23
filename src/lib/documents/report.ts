import type { PDFPage } from 'pdf-lib'
import type { Report } from '../types'
import { cellText, dateLabel, hours, monthLabel, prLabel } from './format'
import { clean, color, link, MARGIN, width, wordmark, wrap, type Kit } from './layout'

type ColType = Report['columns'][number]['type']
type Col = { index: number; label: string; type: ColType; width: number; right: boolean }
type Line = { text: string; url?: string }

const PAGE: [number, number] = [792, 612] // US Letter landscape for wide tables
const SIZE = 8.5
const HEAD = 8
const LH = 11.5
const PAD = 6
const BOTTOM = 44
const AVAIL = PAGE[0] - 2 * MARGIN
const CAP: Record<ColType, number> = { text: 230, number: 110, hours: 90, url: 200, prs: 170 }

const isRight = (t: ColType) => t === 'number' || t === 'hours'

function prsOf(value: string | string[] | undefined): string[] {
  if (Array.isArray(value)) return value.filter(Boolean)
  return value ? [value] : []
}

function lines(kit: Kit, value: string | string[] | undefined, type: ColType, w: number): Line[] {
  if (type === 'prs')
    return prsOf(value).flatMap((url) =>
      wrap(kit.regular, prLabel(url), SIZE, w).map((text) => ({ text, url })),
    )
  const text = cellText(value)
  if (type === 'url') return wrap(kit.regular, text, SIZE, w).map((t) => ({ text: t, url: text.trim() }))
  return wrap(kit.regular, text, SIZE, w).map((t) => ({ text: t }))
}

function measure(kit: Kit, report: Report, index: number, type: ColType, label: string): number {
  const cap = CAP[type]
  const word = Math.max(
    0,
    ...clean(label)
      .split(/\s+/)
      .map((w) => width(kit.bold, w, HEAD)),
  )
  const min = Math.min(cap - 2 * PAD, Math.max(42, word))
  let content = Math.min(width(kit.bold, clean(label), HEAD), cap)
  for (const row of report.rows) {
    if (content >= cap) break
    const parts = type === 'prs' ? prsOf(row[index]).map(prLabel) : clean(cellText(row[index])).split(/\r?\n/)
    for (const part of parts) content = Math.max(content, width(kit.regular, part, SIZE))
  }
  return Math.min(cap, Math.max(min, content) + 2 * PAD)
}

// Split columns into page-wide slices (repeating a narrow first column as an anchor),
// then stretch each slice to the full table width.
function slices(cols: Col[]): Col[][] {
  let groups: Col[][]
  if (cols.reduce((s, c) => s + c.width, 0) <= AVAIL) groups = [cols]
  else {
    const anchor = cols[0] && cols[0].width <= AVAIL * 0.25 ? cols[0] : undefined
    const base = anchor ? [anchor] : []
    groups = []
    let cur = [...base]
    let w = anchor?.width ?? 0
    for (const col of anchor ? cols.slice(1) : cols) {
      if (cur.length > base.length && w + col.width > AVAIL) {
        groups.push(cur)
        cur = [...base]
        w = anchor?.width ?? 0
      }
      cur.push(col)
      w += col.width
    }
    groups.push(cur)
  }
  return groups.map((group) => {
    const flexible = group.some((c) => !c.right) ? group.filter((c) => !c.right) : group
    const extra = AVAIL - group.reduce((s, c) => s + c.width, 0)
    const flexWidth = flexible.reduce((s, c) => s + c.width, 0)
    return group.map((c) =>
      flexible.includes(c) ? { ...c, width: c.width + (extra * c.width) / flexWidth } : { ...c },
    )
  })
}

export function drawReport(kit: Kit, report: Report) {
  const month = monthLabel(report.month)
  const suffix = report.version ? ` · v${report.version}` : ''
  const footer = `WaveBook · ${report.client} · ${month}${suffix}`
  const cols: Col[] = report.columns.map((c, index) => ({
    index,
    label: c.label,
    type: c.type,
    right: isRight(c.type),
    width: measure(kit, report, index, c.type, c.label),
  }))
  const groups = cols.length ? slices(cols) : []
  const totals = report.minutes !== undefined || report.prCount !== undefined
  let page!: PDFPage
  let y = 0
  let first = true

  const addPage = () => {
    page = kit.doc.addPage(PAGE)
    kit.footers.set(page, footer)
    const top = PAGE[1] - MARGIN
    if (first) {
      first = false
      wordmark(kit, page, MARGIN, top - 22)
      const tag = 'WORK REPORT'
      page.drawText(tag, {
        x: PAGE[0] - MARGIN - width(kit.bold, tag, 8),
        y: top - 14,
        size: 8,
        font: kit.bold,
        color: color.muted,
      })
      y = top - 58
      for (const line of wrap(kit.bold, report.client, 20, AVAIL).slice(0, 2)) {
        page.drawText(line, { x: MARGIN, y, size: 20, font: kit.bold, color: color.ink })
        y -= 24
      }
      const sub = report.version
        ? `${month}  ·  Version ${report.version}  ·  Published ${dateLabel(report.publishedAt)}`
        : month
      page.drawText(clean(sub), { x: MARGIN, y: y + 4, size: 10, font: kit.regular, color: color.muted })
      y -= 18
      if (totals) {
        let x = MARGIN
        const chips: [string, string][] = []
        if (report.minutes !== undefined) chips.push(['TOTAL HOURS', hours(report.minutes)])
        if (report.prCount !== undefined) chips.push(['PULL REQUESTS', String(report.prCount)])
        for (const [label, value] of chips) {
          const w = Math.max(width(kit.bold, label, 7), width(kit.bold, value, 14)) + 24
          page.drawRectangle({ x, y: y - 40, width: w, height: 40, color: color.wash })
          page.drawRectangle({ x, y: y - 40, width: 3, height: 40, color: color.blue })
          page.drawText(label, { x: x + 12, y: y - 14, size: 7, font: kit.bold, color: color.muted })
          page.drawText(value, { x: x + 12, y: y - 32, size: 14, font: kit.bold, color: color.ink })
          x += w + 10
        }
        y -= 56
      }
    } else {
      wordmark(kit, page, MARGIN, top - 16, 0.72)
      const meta = clean(`${report.client}  ·  ${month}${suffix}`)
      const size = 8.5
      const text = wrap(kit.regular, meta, size, AVAIL / 2)[0] ?? ''
      page.drawText(text, {
        x: PAGE[0] - MARGIN - width(kit.regular, text, size),
        y: top - 11,
        size,
        font: kit.regular,
        color: color.muted,
      })
      y = top - 34
    }
  }

  addPage()
  if (!groups.length || !report.rows.length) {
    page.drawText(report.rows.length ? 'No columns were shared.' : 'No entries for this period.', {
      x: MARGIN,
      y: y - 14,
      size: 10,
      font: kit.regular,
      color: color.muted,
    })
    return
  }

  groups.forEach((group, g) => {
    const xs: number[] = []
    group.reduce((x, c) => (xs.push(x), x + c.width), MARGIN)
    const headLines = group.map((c) => wrap(kit.bold, c.label, HEAD, c.width - 2 * PAD))
    const headH = Math.max(...headLines.map((l) => l.length)) * (HEAD + 3) + 2 * PAD
    const shown = group.map((c) => c.index + 1)
    const part =
      groups.length > 1
        ? clean(`Part ${g + 1} of ${groups.length}  ·  Columns ${shown.join(', ')} of ${cols.length}`)
        : ''

    const header = () => {
      if (part) {
        page.drawText(part, { x: MARGIN, y: y - 9, size: 7.5, font: kit.bold, color: color.blue })
        y -= 16
      }
      page.drawRectangle({ x: MARGIN, y: y - headH, width: AVAIL, height: headH, color: color.wash })
      group.forEach((c, i) => {
        headLines[i]!.forEach((t, k) => {
          const x = c.right ? xs[i]! + c.width - PAD - width(kit.bold, t, HEAD) : xs[i]! + PAD
          page.drawText(t, {
            x,
            y: y - PAD - HEAD - k * (HEAD + 3) + 1,
            size: HEAD,
            font: kit.bold,
            color: color.ink,
          })
        })
      })
      y -= headH
      page.drawLine({
        start: { x: MARGIN, y },
        end: { x: MARGIN + AVAIL, y },
        thickness: 1,
        color: color.blue,
      })
    }
    const fresh = () => {
      addPage()
      header()
    }
    const fullRoom = Math.floor((PAGE[1] - MARGIN - 34 - (part ? 16 : 0) - headH - BOTTOM - 2 * PAD) / LH)

    const row = (cells: Line[][], shade: boolean, font = kit.regular) => {
      const n = Math.max(1, ...cells.map((c) => c.length))
      let off = 0
      while (off < n) {
        const room = Math.floor((y - BOTTOM - 2 * PAD) / LH)
        const need = n - off
        if (need > room && (room < 1 || (off === 0 && need <= fullRoom))) {
          fresh()
          continue
        }
        const take = Math.min(need, room)
        const h = take * LH + 2 * PAD
        if (shade) page.drawRectangle({ x: MARGIN, y: y - h, width: AVAIL, height: h, color: color.zebra })
        group.forEach((c, i) => {
          for (let k = 0; k < take; k++) {
            const line = cells[i]![off + k]
            if (!line?.text) continue
            const w = width(font, line.text, SIZE)
            const x = c.right ? xs[i]! + c.width - PAD - w : xs[i]! + PAD
            const ty = y - PAD - k * LH - SIZE
            page.drawText(line.text, { x, y: ty, size: SIZE, font, color: line.url ? color.blue : color.ink })
            if (line.url) link(kit, page, line.url, x, ty - 2.5, w, LH)
          }
        })
        y -= h
        page.drawLine({
          start: { x: MARGIN, y },
          end: { x: MARGIN + AVAIL, y },
          thickness: 0.5,
          color: color.line,
        })
        off += take
      }
    }

    if (g > 0) addPage()
    header()
    report.rows.forEach((r, ri) =>
      row(
        group.map((c) => lines(kit, r[c.index], c.type, c.width - 2 * PAD)),
        ri % 2 === 1,
      ),
    )
    if (totals) {
      const values = group.map((c) =>
        c.type === 'hours' && report.minutes !== undefined
          ? hours(report.minutes)
          : c.type === 'prs' && report.prCount !== undefined
            ? `${report.prCount} total`
            : '',
      )
      const label = values.findIndex((v) => v === '')
      if (label >= 0) values[label] = 'Total'
      if (values.some((v) => v && v !== 'Total')) {
        row(
          values.map((text) => [{ text }]),
          false,
          kit.bold,
        )
      }
    }
  })
}
