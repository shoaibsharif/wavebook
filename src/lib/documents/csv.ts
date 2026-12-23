import type { Report } from '../types'
import { cellText, hours } from './format'

const NUMERIC = /^-?\d+(?:\.\d+)?$/

// Neutralise spreadsheet formula injection (=, +, -, @, tab, CR) unless the cell is a plain
// number in a numeric column, then quote every field.
function field(value: string, numeric: boolean): string {
  let text = value
  if (/^(?:[\t\r\n]|\s*[=+\-@])/.test(text) && !(numeric && NUMERIC.test(text))) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function csv(report: Report): string {
  const numeric = report.columns.map((c) => c.type === 'number' || c.type === 'hours')
  const lines = [report.columns.map((c) => field(c.label, false))]
  for (const row of report.rows) {
    lines.push(
      report.columns.map((c, i) => field(cellText(row[i], c.type === 'prs' ? ' ' : ', '), numeric[i])),
    )
  }
  if (report.minutes !== undefined || report.prCount !== undefined) {
    const total = report.columns.map((c): string =>
      c.type === 'hours' && report.minutes !== undefined
        ? hours(report.minutes)
        : c.type === 'prs' && report.prCount !== undefined
          ? String(report.prCount)
          : '',
    )
    const label = report.columns.findIndex((_, i) => total[i] === '')
    if (label >= 0) total[label] = 'Total'
    lines.push(total.map((t, i) => field(t, numeric[i] || report.columns[i]?.type === 'prs')))
  }
  // BOM so spreadsheet apps read UTF-8 correctly; CRLF per RFC 4180.
  return '\uFEFF' + lines.map((l) => l.join(',')).join('\r\n') + '\r\n'
}
