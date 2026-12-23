export const cellText = (value: string | string[] | undefined, sep = ', '): string =>
  Array.isArray(value) ? value.join(sep) : (value ?? '')

export const hours = (minutes: number): string => (minutes / 60).toFixed(2)

export function monthLabel(month: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(month)
  if (!m) return month
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1))
  return new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(date)
}

export function dateLabel(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date)
}

export function money(cents: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100)
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`
  }
}

// github.com/org/repo/pull/12 -> org/repo#12; other URLs lose their scheme.
export function prLabel(url: string): string {
  const m = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/(?:pull|pulls|merge_requests|-\/merge_requests)\/(\d+)/.exec(
    url,
  )
  if (m) return `${m[1]}#${m[2]}`
  return url.replace(/^https?:\/\//, '')
}

export const safeLink = (url: string): string | undefined => (/^https?:\/\/\S+$/i.test(url) ? url : undefined)
