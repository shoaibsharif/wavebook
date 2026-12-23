import type { Report, Workspace } from './types'
export function invoiceTotal(minutes: number, cents: number) {
  return Number((BigInt(minutes) * BigInt(cents) + 30n) / 60n)
}
export const hours = (minutes: number) => Number((minutes / 60).toFixed(4)).toString()
export const money = (amount: number, currency: string) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount / 100)
export function monthLabel(month: string) {
  return new Date(month + '-01T12:00Z').toLocaleString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

export function columnsFor(state: Workspace): Report['columns'] {
  return [
    { id: 'description', label: 'Work item', type: 'text' },
    { id: 'minutes', label: 'Hours', type: 'hours' },
    { id: 'date', label: 'Date', type: 'text' },
    { id: 'prs', label: 'Pull requests', type: 'prs' },
    { id: 'project', label: 'Project', type: 'text' },
    ...state.columns.filter((c) => !c.archived).map(({ id, label, type }) => ({ id, label, type })),
  ]
}
export function project(
  state: Workspace,
  clientId: string,
  month: string,
  columnIds: string[],
  version: number,
  publishedAt: string,
): Report {
  const client = state.clients.find((c) => c.id === clientId)
  if (!client || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw Error('Choose a client and month.')
  const choices = columnsFor(state)
  const columns = columnIds.map((id) => choices.find((c) => c.id === id)!)
  if (!columns.length || columns.some((c) => !c) || new Set(columnIds).size !== columns.length)
    throw Error('Check your column selection.')
  const entries = state.entries
    .filter((e) => e.clientId === clientId && e.date.startsWith(month + '-'))
    .sort((a, b) => b.minutes - a.minutes || a.description.localeCompare(b.description))
  const rows = entries.map((e) =>
    columns.map(({ id }) => {
      switch (id) {
        case 'description':
          return e.description
        case 'date':
          return e.date
        case 'minutes':
          return hours(e.minutes)
        case 'project':
          return e.project
        case 'prs':
          return e.prs
        default:
          return e.fields[id] ?? ''
      }
    }),
  )
  return {
    client: client.name,
    month,
    version,
    publishedAt,
    columns,
    rows,
    ...(columnIds.includes('minutes') ? { minutes: entries.reduce((sum, e) => sum + e.minutes, 0) } : {}),
    ...(columnIds.includes('prs') ? { prCount: new Set(entries.flatMap((e) => e.prs)).size } : {}),
  }
}
export function narrow(report: Report, selection: string[]): Report {
  const { columns, rows, minutes, prCount, ...info } = report
  const indices = columns.flatMap((c, i) => (selection.includes(c.id) ? [i] : []))
  if (!indices.length) throw Error('Select at least one column.')
  return {
    ...info,
    columns: indices.map((i) => columns[i]),
    rows: rows.map((row) => indices.map((i) => row[i])),
    ...(selection.includes('minutes') && minutes !== undefined ? { minutes } : {}),
    ...(selection.includes('prs') && prCount !== undefined ? { prCount } : {}),
  }
}
