import type { BusinessReport } from './analytics'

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
