export type DateRange = { start: string; end: string }
export type RangePresetKey =
  | 'thisWeek'
  | 'lastWeek'
  | 'thisMonth'
  | 'lastMonth'
  | 'thisQuarter'
  | 'lastQuarter'
  | 'thisYear'
  | 'lastYear'
  | 'allTime'

const DAY = 86_400_000
const isoDay = (date: Date) => date.toISOString().slice(0, 10)

export function localToday(timeZone: string, now: Date | number | string = Date.now()): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone }).format(now instanceof Date ? now : new Date(now))
}

export function isIsoDay(value: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    isoDay(new Date(value)) === value
  )
}

export function isValidRange(from: string, to: string) {
  return (from === '' && to === '') || (isIsoDay(from) && isIsoDay(to) && from <= to)
}

export function addDaysIso(iso: string, days: number) {
  return isoDay(new Date(Date.parse(iso) + days * DAY))
}

export function daysBetweenIso(from: string, to: string) {
  return (Date.parse(to) - Date.parse(from)) / DAY
}

function startOfWeek(anchor: string, weekStart: number) {
  const back = (new Date(anchor).getUTCDay() - weekStart + 7) % 7
  return addDaysIso(anchor, -back)
}

export function rangePreset(key: RangePresetKey, today: string, weekStart = 0): DateRange {
  if (key === 'allTime') return { start: '', end: '' }
  if (key === 'thisWeek' || key === 'lastWeek') {
    const start = addDaysIso(startOfWeek(today, weekStart), key === 'lastWeek' ? -7 : 0)
    return { start, end: addDaysIso(start, 6) }
  }
  const span = key.endsWith('Year') ? 12 : key.endsWith('Quarter') ? 3 : 1
  const date = new Date(today)
  const month = Math.floor(date.getUTCMonth() / span) * span - (key.startsWith('last') ? span : 0)
  date.setUTCMonth(month, 1)
  const start = isoDay(date)
  date.setUTCMonth(date.getUTCMonth() + span, 0)
  return { start, end: isoDay(date) }
}

export function weekDaysOf(anchorIso: string, weekStart = 0) {
  const start = startOfWeek(anchorIso, weekStart)
  return Array.from({ length: 7 }, (_, offset) => {
    const iso = addDaysIso(start, offset)
    return { iso, dayIndex: new Date(iso).getUTCDay(), dayNum: Number(iso.slice(-2)) }
  })
}

export function monthCalendarCells(anchorIso: string, weekStart = 0) {
  const { start, end } = rangePreset('thisMonth', anchorIso)
  const first = startOfWeek(start, weekStart)
  const length = daysBetweenIso(first, end) >= 35 ? 42 : 35
  return Array.from({ length }, (_, offset) => {
    const iso = addDaysIso(first, offset)
    return { iso, dayNum: Number(iso.slice(-2)), inMonth: iso >= start && iso <= end }
  })
}
