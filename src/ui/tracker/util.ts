import type { Entry, WorkInput } from '../../lib/types'

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

export function monthLabel(month: string) {
  const [y, m] = month.split('-').map(Number)
  return `${MONTHS[(m || 1) - 1]} ${y}`
}

export function shiftMonth(month: string, delta: number) {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + delta, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

export function shortDate(date: string) {
  const [, m, d] = date.split('-').map(Number)
  if (!m || !d) return date
  return `${MONTHS[m - 1].slice(0, 3)} ${d}`
}

export function defaultDate(month: string, today: string) {
  return today.startsWith(month) ? today : `${month}-01`
}

export function hours(minutes: number) {
  return minutes % 6 === 0 ? (minutes / 60).toFixed(1) : String(Number((minutes / 60).toFixed(4)))
}

/** Parses decimal hours ("1.5", "1,5", ":30" style not supported) into integer minutes. */
export function parseHours(value: string): number | null {
  const v = value.trim().replace(',', '.')
  if (!/^\d*(\.\d+)?$/.test(v) || v === '' || v === '.') return null
  const minutes = Math.round(Number(v) * 60)
  return Number.isFinite(minutes) && minutes > 0 && minutes <= 100_000 ? minutes : null
}

export function splitUrls(value: string) {
  return [
    ...new Set(
      value
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ]
}

export function isHttps(value: string) {
  try {
    const u = new URL(value)
    return u.protocol === 'https:' && !!u.hostname
  } catch {
    return false
  }
}

export type PrInfo = { url: string; repo: string; label: string }

export function prInfo(url: string): PrInfo {
  try {
    const u = new URL(url)
    const parts = u.pathname.split('/').filter(Boolean)
    const at = parts.findIndex((p) => p === 'pull' || p === 'pulls' || p === 'merge_requests')
    if (at > 0 && parts[at + 1])
      return {
        url,
        repo: parts[at - 1] === '-' ? (parts[at - 2] ?? u.hostname) : parts[at - 1],
        label: `#${parts[at + 1]}`,
      }
    return {
      url,
      repo: u.hostname.replace(/^www\./, ''),
      label: parts.at(-1) ? `/${parts.at(-1)}` : u.hostname,
    }
  } catch {
    return { url, repo: 'link', label: url }
  }
}

export function byRepo(urls: string[]) {
  const map = new Map<string, PrInfo[]>()
  for (const url of urls) {
    const info = prInfo(url)
    map.set(info.repo, [...(map.get(info.repo) ?? []), info])
  }
  return [...map.entries()]
}

export function toInput(e: Entry, patch: Partial<WorkInput> = {}): WorkInput {
  return {
    clientId: e.clientId,
    date: e.date,
    description: e.description,
    minutes: e.minutes,
    project: e.project,
    prs: e.prs,
    fields: e.fields,
    note: e.note,
    ...patch,
  }
}

const DOTS = ['#7b4ce0', '#0b8f6a', '#e0662a', '#0b49f4', '#c2357b', '#b88a00']
export function clientColor(id: string) {
  let h = 0
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return DOTS[h % DOTS.length]
}

export function message(err: unknown) {
  return err instanceof Error && err.message ? err.message : 'Something went wrong. Please try again.'
}
