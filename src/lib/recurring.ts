import { addDaysIso, localToday } from './date-ranges'
import { buildInitialDesign } from './invoice'
import type {
  BillingProfile,
  Client,
  InvoiceDesign,
  InvoiceLineItem,
  RecurringCadence,
  RecurringMode,
  RecurringPaymentTerms,
  RecurringSchedule,
  RecurringTemplate,
} from './types'

export const MAX_RETRY_ATTEMPTS = 5
export const RETRY_BACKOFF_MS = [60_000, 300_000, 900_000, 3_600_000, 21_600_000] as const
export const MAX_RUNS_PER_ALARM = 20

export const CADENCE_LABELS: Record<RecurringCadence, string> = {
  weekly: 'Weekly',
  biweekly: 'Every 2 weeks',
  monthly: 'Monthly',
  quarterly: 'Quarterly',
  yearly: 'Yearly',
}

export const RECURRING_MODE_LABELS: Record<RecurringMode, string> = {
  auto_draft: 'Create draft',
  auto_issue: 'Issue automatically (you still send it)',
}

export function cadenceUsesAnchorDay(cadence: RecurringCadence): boolean {
  return cadence === 'monthly' || cadence === 'quarterly' || cadence === 'yearly'
}

export function dayOfIsoDate(isoDate: string): number {
  return Number(isoDate.slice(8, 10))
}

function daysInUtcMonth(year: number, monthIndexZero: number): number {
  return new Date(Date.UTC(year, monthIndexZero + 1, 0)).getUTCDate()
}

export function nextRecurringDate(
  runDate: string,
  cadence: RecurringCadence,
  anchorDay: number | null,
): string {
  if (cadence === 'weekly') return addDaysIso(runDate, 7)
  if (cadence === 'biweekly') return addDaysIso(runDate, 14)
  const year = Number(runDate.slice(0, 4))
  const monthZero = Number(runDate.slice(5, 7)) - 1
  const desiredDay = anchorDay ?? dayOfIsoDate(runDate)
  const deltaMonths = cadence === 'monthly' ? 1 : cadence === 'quarterly' ? 3 : 12
  const totalMonths = year * 12 + monthZero + deltaMonths
  const nextYear = Math.floor(totalMonths / 12)
  const nextMonthZero = totalMonths % 12
  const clampedDay = Math.min(desiredDay, daysInUtcMonth(nextYear, nextMonthZero))
  return (
    String(nextYear).padStart(4, '0') +
    '-' +
    String(nextMonthZero + 1).padStart(2, '0') +
    '-' +
    String(clampedDay).padStart(2, '0')
  )
}

function wallClockUtcMs(epochMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(epochMs))
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'))
}

/**
 * Resolves the epoch millisecond timestamp for 00:05 local time on `isoDate` in `timeZone`.
 * For zones whose DST spring-forward skips midnight (e.g. America/Havana 2026-03-08 or
 * America/Santiago 2026-09-06), steps forward to the first valid instant of `isoDate` and
 * guarantees `localToday(timeZone, result) === isoDate`.
 */
export function localDateAlarmEpochMs(isoDate: string, timeZone: string): number {
  const year = Number(isoDate.slice(0, 4))
  const month = Number(isoDate.slice(5, 7))
  const day = Number(isoDate.slice(8, 10))
  const targetWall = Date.UTC(year, month - 1, day, 0, 5, 0)
  // Two-pass offset convergence for standard and DST transitions.
  let epoch = targetWall - (wallClockUtcMs(targetWall, timeZone) - targetWall)
  epoch = targetWall - (wallClockUtcMs(epoch, timeZone) - epoch)

  const STEP = 15 * 60_000
  let guard = 0
  while (localToday(timeZone, epoch) > isoDate && guard++ < 120) {
    epoch -= STEP
  }
  while (localToday(timeZone, epoch) < isoDate && guard++ < 240) {
    epoch += STEP
  }
  // If stepping backward landed late on `isoDate`, walk back to near the start of `isoDate`.
  while (localToday(timeZone, epoch - STEP) === isoDate && guard++ < 360) {
    epoch -= STEP
  }
  if (localToday(timeZone, epoch) !== isoDate) {
    throw new Error(`Could not resolve local alarm instant for ${isoDate} in ${timeZone}`)
  }
  return epoch
}

export function resolveRecurringDueDate(
  issueDate: string,
  paymentTerms: RecurringPaymentTerms,
  client: Client | null,
  billing: BillingProfile,
): string {
  if (paymentTerms.type === 'none') return ''
  const days =
    paymentTerms.type === 'days'
      ? paymentTerms.days
      : (client?.paymentTermsDays ?? billing.defaultPaymentTermsDays)
  return addDaysIso(issueDate, days)
}

export function applyPauseToRecurringDraft(
  draft: RecurringSchedule | undefined,
  pausedFromRevision: number,
): RecurringSchedule | undefined {
  if (!draft) return undefined
  return {
    ...draft,
    active: false,
    revision: draft.revision === pausedFromRevision ? pausedFromRevision + 1 : draft.revision,
  }
}

export function buildInitialRecurringTemplate({
  client,
  billing,
  today,
  lineItems = [],
}: {
  client: Client | null
  billing: BillingProfile
  today: string
  lineItems?: InvoiceLineItem[]
}): RecurringTemplate {
  const sanitized = lineItems
    .filter((line) => line.kind !== 'expense')
    .map(({ kind: _kind, expenseId: _expenseId, ...line }) => line)
  const resolvedLines =
    sanitized.length > 0 || lineItems.length === 0
      ? sanitized
      : [{ id: crypto.randomUUID(), title: '', description: '', quantity: 1, unit: '', rateCents: 0 }]
  const {
    issueDate: _i,
    dueDate: _d,
    customNumber: _c,
    ...template
  } = buildInitialDesign({
    client,
    billing,
    today,
    lineItems: resolvedLines,
  })
  return { ...template, title: 'INVOICE' }
}

export function buildRecurringTemplateFromInvoice(
  source: InvoiceDesign,
  newLineId: () => string = () => crypto.randomUUID(),
): RecurringTemplate {
  const { issueDate: _i, dueDate: _d, customNumber: _c, ...rest } = source
  const filtered = source.lineItems
    .filter((line) => line.kind !== 'expense')
    .map(({ kind: _kind, expenseId: _expenseId, ...line }) => ({ ...line, id: newLineId() }))
  return {
    ...rest,
    columnLabels: { ...source.columnLabels },
    discount: { ...source.discount },
    tax: { ...source.tax },
    lineItems: filtered.length
      ? filtered
      : [{ id: newLineId(), title: '', description: '', quantity: 1, unit: '', rateCents: 0 }],
  }
}
