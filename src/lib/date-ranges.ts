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
const localTodayFormatters = new Map<string, Intl.DateTimeFormat>()
const dateTimePartFormatters = new Map<string, Intl.DateTimeFormat>()

function getLocalTodayFormatter(timeZone: string) {
  let fmt = localTodayFormatters.get(timeZone)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('sv-SE', { timeZone })
    localTodayFormatters.set(timeZone, fmt)
  }
  return fmt
}

function getDateTimePartFormatter(timeZone: string) {
  let fmt = dateTimePartFormatters.get(timeZone)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
    dateTimePartFormatters.set(timeZone, fmt)
  }
  return fmt
}

export function localToday(timeZone: string, now: Date | number | string = Date.now()): string {
  return getLocalTodayFormatter(timeZone).format(now instanceof Date ? now : new Date(now))
}

export type LocalDateTimeParts = {
  date: string
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

export function localDateTimeParts(epochMs: number, timeZone: string): LocalDateTimeParts {
  const parts = getDateTimePartFormatter(timeZone).formatToParts(new Date(epochMs))
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  const year = get('year')
  const month = get('month')
  const day = get('day')
  const hour = get('hour')
  const minute = get('minute')
  const second = get('second')
  return {
    date: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    year,
    month,
    day,
    hour,
    minute,
    second,
  }
}

function wallClockUtcMs(epochMs: number, timeZone: string): number {
  const p = localDateTimeParts(epochMs, timeZone)
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
}

/**
 * Resolves the UTC epoch ms for local `hour:00:00` on civil date `isoDate` in IANA `timeZone`.
 * - Normal day: exact UTC instant of `isoDate HH:00:00`.
 * - DST spring-forward nonexistent hour: first valid instant immediately after the gap.
 * - DST fall-back repeated hour: first (earlier UTC) occurrence.
 */
export function zonedLocalHourToUtcMs(isoDate: string, hour: number, timeZone: string): number {
  if (!isIsoDay(isoDate) || !Number.isInteger(hour) || hour < 0 || hour > 23) {
    throw new Error(`Invalid civil date or hour: ${isoDate} ${hour}`)
  }
  const year = Number(isoDate.slice(0, 4))
  const month = Number(isoDate.slice(5, 7))
  const day = Number(isoDate.slice(8, 10))
  const targetWall = Date.UTC(year, month - 1, day, hour, 0, 0)
  const STEP = 15 * 60_000
  const start = targetWall - 15 * 3_600_000
  const end = targetWall + 15 * 3_600_000

  let lo = start
  let hi: number | null = null
  for (let probe = start; probe <= end; probe += STEP) {
    if (wallClockUtcMs(probe, timeZone) >= targetWall) {
      hi = probe
      lo = probe - STEP
      break
    }
  }
  if (hi === null) {
    throw new Error(`Could not resolve local hour ${hour} on ${isoDate} in ${timeZone}`)
  }
  let upper: number = hi
  // Binary search down to 1-second precision to land on the exact first instant >= targetWall.
  while (upper - lo > 1_000) {
    const mid: number = Math.floor((lo + upper) / 2_000) * 1_000
    if (mid <= lo) break
    if (wallClockUtcMs(mid, timeZone) >= targetWall) upper = mid
    else lo = mid
  }
  while (upper > lo && wallClockUtcMs(upper - 1_000, timeZone) >= targetWall) {
    upper -= 1_000
  }
  return upper
}

export function localDayStartUtcMs(isoDate: string, timeZone: string): number {
  return zonedLocalHourToUtcMs(isoDate, 0, timeZone)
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

function daysInUtcMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function isoYmd(year: number, month: number, day: number) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function shiftMonthsClamped(year: number, month: number, day: number, deltaMonths: number) {
  const total = year * 12 + (month - 1) + deltaMonths
  const nextYear = Math.floor(total / 12)
  const nextMonth = (((total % 12) + 12) % 12) + 1
  const nextDay = Math.min(day, daysInUtcMonth(nextYear, nextMonth))
  return isoYmd(nextYear, nextMonth, nextDay)
}

export function priorDateRange(from: string, to: string): DateRange | null {
  if (!from || !to || !isIsoDay(from) || !isIsoDay(to) || from > to) return null
  const [fy, fm, fd] = from.split('-').map(Number)
  const [ty, tm, td] = to.split('-').map(Number)
  const isMonthEnd = td === daysInUtcMonth(ty, tm)

  // Whole calendar year(s): Jan 1 .. Dec 31 -> preceding equal span of years.
  if (fm === 1 && fd === 1 && tm === 12 && td === 31) {
    const years = ty - fy + 1
    return { start: isoYmd(fy - years, 1, 1), end: isoYmd(ty - years, 12, 31) }
  }

  // Single full calendar month -> preceding full calendar month.
  if (fy === ty && fm === tm && fd === 1 && isMonthEnd) {
    return { start: shiftMonthsClamped(fy, fm, 1, -1), end: addDaysIso(from, -1) }
  }

  // Full calendar quarter (Q1..Q4) -> preceding full calendar quarter.
  if (
    fy === ty &&
    fd === 1 &&
    (fm === 1 || fm === 4 || fm === 7 || fm === 10) &&
    tm === fm + 2 &&
    isMonthEnd
  ) {
    return { start: shiftMonthsClamped(fy, fm, 1, -3), end: addDaysIso(from, -1) }
  }

  // Boundary-start to-date ranges within a single year (including month-end YTD and QTD).
  if (fy === ty && fd === 1) {
    if (fm === tm) {
      return {
        start: shiftMonthsClamped(fy, fm, 1, -1),
        end: shiftMonthsClamped(ty, tm, td, -1),
      }
    }
    if (fm === 1) {
      return {
        start: shiftMonthsClamped(fy, 1, 1, -12),
        end: shiftMonthsClamped(ty, tm, td, -12),
      }
    }
    if ((fm === 4 || fm === 7 || fm === 10) && tm - fm >= 1 && tm - fm <= 2) {
      return {
        start: shiftMonthsClamped(fy, fm, 1, -3),
        end: shiftMonthsClamped(ty, tm, isMonthEnd ? 31 : td, -3),
      }
    }
  }

  // Other whole calendar multi-month spans (e.g., May 1 .. Jun 30 or cross-year whole months).
  if (fd === 1 && isMonthEnd) {
    const months = (ty - fy) * 12 + (tm - fm) + 1
    return { start: shiftMonthsClamped(fy, fm, 1, -months), end: addDaysIso(from, -1) }
  }

  // Custom ranges (including weeks and arbitrary spans): equal-day preceding window.
  const spanDays = daysBetweenIso(from, to)
  const end = addDaysIso(from, -1)
  return { start: addDaysIso(end, -spanDays), end }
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
