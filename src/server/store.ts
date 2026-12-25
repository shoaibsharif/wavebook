import {
  addDaysIso,
  daysBetweenIso,
  isIsoDay,
  localDayStartUtcMs,
  localToday,
  zonedLocalHourToUtcMs,
} from '../lib/date-ranges'
import {
  buildOverdueReminderEmail,
  extractReminderPaymentUrl,
  formatFromHeader,
  isValidBareEmail,
} from '../lib/email'
import {
  buildExpenseInvoiceLines,
  computeMileageCents,
  MAX_EXPENSE_AMOUNT_CENTS,
  normalizeCategory,
} from '../lib/expense'
import {
  buildDuplicateDesign,
  buildInitialDesign,
  buildInitialEstimateDesign,
  buildInvoiceFromEstimateDesign,
  computeInvoiceTotals,
  computeLineCents,
  DEFAULT_BILLING,
  DEFAULT_REMINDERS,
  invoicePaymentSummary,
  isLineTaxable,
  parsePaymentUrl,
  resolveInvoicePaymentUrl,
} from '../lib/invoice'
import {
  buildInitialRecurringTemplate,
  cadenceUsesAnchorDay,
  dayOfIsoDate,
  localDateAlarmEpochMs,
  MAX_RETRY_ATTEMPTS,
  MAX_RUNS_PER_ALARM,
  nextRecurringDate,
  resolveRecurringDueDate,
  RETRY_BACKOFF_MS,
} from '../lib/recurring'
import { buildTimeInvoiceLines } from '../lib/time'
import type {
  Action,
  ActiveTimer,
  BillingProfile,
  Client,
  Command,
  ConsumedReminderStep,
  EmailDelivery,
  EmailDeliveryStatus,
  EmailHealth,
  Estimate,
  EstimateChange,
  EstimateResponseSource,
  EstimateStatus,
  Expense,
  ExpensePricingInput,
  Invoice,
  InvoiceChange,
  InvoiceDesign,
  InvoiceLineItem,
  InvoicePayment,
  MileageDetail,
  MileageUnit,
  Outcome,
  PaymentLinkMode,
  PortalCurrencySummary,
  Project,
  PublicClientPortal,
  PublicEstimate,
  PublicInvoice,
  PublicLineItem,
  PublicPortalEstimate,
  PublicPortalInvoice,
  RecurringCadence,
  RecurringChange,
  RecurringEndCondition,
  RecurringMode,
  RecurringPaymentTerms,
  RecurringRun,
  RecurringSchedule,
  RecurringTemplate,
  Service,
  TimeEntry,
  Workspace,
  WorkspaceCapabilities,
} from '../lib/types'
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  InputError,
  MAX_INVOICE_LINE_ITEMS,
  MIGRATIONS,
  designSchema,
  estimateDesignSchema,
  parse,
  parseBackup,
  parseCommand,
  portalEstimateRespondSchema,
  publicEstimateRespondSchema,
  recurringTemplateSchema,
  requestIdSchema,
  sanitizeMultiline,
  sanitizeSingleLine,
  stableStringify,
  storedDesignSchema,
  storedEstimateDesignSchema,
  storedRecurringTemplateSchema,
  type Backup,
} from './store-schema'

export { InputError } from './store-schema'

type SqlValue = string | number | null | ArrayBuffer
type Row = Record<string, SqlValue>

/** The narrow slice of DurableObjectStorage the store uses. `ctx.storage` satisfies it. */
export interface StoreStorage {
  sql: { exec<T extends Row = Row>(query: string, ...params: (string | number | null)[]): { toArray(): T[] } }
  transactionSync<T>(fn: () => T): T
}

export type AlarmSource = 'recurring'
export type AlarmRunResult = {
  processed: number
  hasMore: boolean
  bySource: Record<AlarmSource, { processed: number; failed: number }>
}

export type EstimateResponseResult =
  | { status: 200; estimate: PublicEstimate }
  | { status: 400; error: string }
  | { status: 404; error: string }
  | { status: 409; error: string; estimate: PublicEstimate }
  | { status: 429; error: string }

export type PortalEstimateResponseResult =
  | { status: 200; portal: PublicClientPortal }
  | { status: 400; error: string }
  | { status: 404; error: string }
  | { status: 409; error: string; portal: PublicClientPortal }
  | { status: 429; error: string }

export type AlarmBackoffState = {
  streak: number
  nextAllowedAtMs: number
}

export type ClaimedReminder = {
  id: string
  invoiceId: string
  dueDate: string
  reminderStep: number
  claimId: string
  attemptCount: number
  hadAmbiguousAttempt: boolean
  idempotencyKey: string
  payload: { from: string; to: string; replyTo?: string; subject: string; text: string }
}

export type ReminderFinalizeInput =
  | { kind: 'sent'; providerId: string }
  | { kind: 'rate_limited'; retryAfterMs: number; error: string }
  | { kind: 'quota_exceeded'; retryAfterMs: number; error: string }
  | { kind: 'config_error'; error: string }
  | { kind: 'concurrent_conflict'; retryAfterMs: number; error: string }
  | { kind: 'idempotency_mismatch'; error: string }
  | { kind: 'rejected'; error: string }
  | { kind: 'ambiguous'; error: string }

export type ManualSendClaimResult =
  | { state: 'claimed'; deliveryId: string; claimId: string }
  | { state: 'replay_sent'; delivery: EmailDelivery }
  | { state: 'conflict'; status: 409 | 429; error: string; delivery?: EmailDelivery }

export const MAX_PORTAL_INVOICES = 200
export const MAX_PORTAL_ESTIMATES = 50
export const MAX_PORTAL_LOGO_BYTES = 1_000_000
export const MAX_REMINDER_OVERDUE_DAYS = 97
export const REMINDER_IDEMPOTENCY_WINDOW_MS = 23 * 3_600_000
export const REMINDER_CRASH_LEASE_MS = 15 * 60_000
export const MAX_REMINDER_ATTEMPTS = 5
export const REMINDER_AMBIGUOUS_BACKOFF_MS = [300_000, 900_000, 2_700_000, 7_200_000] as const
export const MANUAL_SEND_LEASE_MS = 60_000
export const MANUAL_DAILY_EMAIL_LIMIT = 100

type Minted = { token: string; digest: string }
export async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Portal-scoped estimate reference: HMAC-SHA256(portalDigest, estimateId) truncated to 96 bits (24 hex chars). */
export async function hmacRef(portalDigest: string, estimateId: string): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(portalDigest),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(estimateId))
  return [...new Uint8Array(sig).slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function validatePaymentLinkPair(mode: PaymentLinkMode, url: string): string {
  const normalized = parsePaymentUrl(url)
  if (normalized === null) {
    throw new InputError(
      'Payment link must be a valid https:// URL without credentials or control characters',
    )
  }
  if (mode === 'custom' && !normalized) {
    throw new InputError('Provide a valid https:// payment URL when using a custom payment link')
  }
  if (mode !== 'custom' && normalized) {
    throw new InputError('Payment URL must be empty unless payment link mode is custom')
  }
  return normalized
}

async function mintToken(): Promise<Minted> {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const token = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
  return { token, digest: await sha256(token) }
}

const newId = () => crypto.randomUUID()
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/
const MAX_AUTO_SEQ_BUMP = 1_000_000

function checkedAmount(design: Pick<InvoiceDesign, 'lineItems' | 'discount' | 'tax'>) {
  const { subtotalCents, totalCents } = computeInvoiceTotals(design.lineItems, design.discount, design.tax)
  if (!Number.isSafeInteger(subtotalCents) || !Number.isSafeInteger(totalCents))
    throw new InputError('Amount is too large')
  return totalCents
}

function required<T>(value: T | undefined, kind: string): T {
  if (!value) throw new InputError(kind + ' not found')
  return value
}

function checkRevision(row: { revision: number }, expected?: number) {
  if (expected !== undefined && row.revision !== expected)
    throw new InputError(`Revision changed (current revision ${row.revision}). Reload and try again.`)
}

function unclaimed(entry: TimeEntry) {
  if (entry.invoiceId) throw new InputError(`Entry is billed by invoice ${entry.invoiceId}`)
}

function sameMileage(a: MileageDetail | null, b: MileageDetail | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.distanceHundredths === b.distanceHundredths && a.unit === b.unit && a.rateMills === b.rateMills
}

function resolveExpensePricing(pricing: ExpensePricingInput): {
  amountCents: number
  taxCents: number
  mileage: MileageDetail | null
} {
  if (pricing.kind === 'amount') {
    const amountCents = pricing.amountCents
    const taxCents = pricing.taxCents ?? 0
    if (!Number.isSafeInteger(amountCents) || amountCents < 1 || amountCents > MAX_EXPENSE_AMOUNT_CENTS)
      throw new InputError('Expense amount must be greater than zero')
    if (!Number.isSafeInteger(taxCents) || taxCents < 0 || taxCents > amountCents)
      throw new InputError('Tax cannot exceed the expense amount')
    return { amountCents, taxCents, mileage: null }
  }
  const amountCents = computeMileageCents(pricing.mileage.distanceHundredths, pricing.mileage.rateMills)
  if (!Number.isSafeInteger(amountCents) || amountCents < 1)
    throw new InputError('Mileage distance and rate must compute to at least one cent')
  if (amountCents > MAX_EXPENSE_AMOUNT_CENTS) throw new InputError('Expense amount is too large')
  return { amountCents, taxCents: 0, mileage: pricing.mileage }
}

type ExpenseValidationContext = {
  hasClient: (clientId: string) => boolean
  projectClientId: (projectId: string) => string | undefined
}

function validateExpenseInvariants(
  expense: Omit<Expense, 'id' | 'revision' | 'invoiceId'>,
  ctx: ExpenseValidationContext,
) {
  if (!expense.vendor.trim()) throw new InputError('Vendor is required')
  if (!expense.category.trim()) throw new InputError('Category is required')
  if (
    !Number.isSafeInteger(expense.amountCents) ||
    expense.amountCents < 1 ||
    expense.amountCents > MAX_EXPENSE_AMOUNT_CENTS
  )
    throw new InputError('Expense amount must be greater than zero')
  if (
    !Number.isSafeInteger(expense.taxCents) ||
    expense.taxCents < 0 ||
    expense.taxCents > expense.amountCents
  )
    throw new InputError('Tax cannot exceed the expense amount')
  if (expense.clientId !== null && !ctx.hasClient(expense.clientId)) throw new InputError('Client not found')
  if (expense.projectId !== null) {
    const ownerClient = ctx.projectClientId(expense.projectId)
    if (!ownerClient) throw new InputError('Project not found')
    if (ownerClient !== expense.clientId) throw new InputError('Project does not belong to this client')
  }
  if (expense.billable && expense.clientId === null)
    throw new InputError('Assign a client to mark an expense billable')
  if (expense.mileage !== null) {
    if (expense.taxCents !== 0) throw new InputError('Mileage expenses cannot include tax')
    const computed = computeMileageCents(expense.mileage.distanceHundredths, expense.mileage.rateMills)
    if (computed !== expense.amountCents)
      throw new InputError('Expense amount does not match mileage calculation')
  }
}

function validateExpenseClaim(
  expense: Expense | undefined,
  invoice: { clientId: string | null; currency: string },
  claimedBy: string | null,
): Expense {
  if (!expense) throw new InputError('Expense not found')
  if (claimedBy) throw new InputError(`Expense is billed by invoice ${claimedBy}`)
  if (!expense.billable || expense.amountCents <= 0)
    throw new InputError('Only billable expenses with a positive amount can be invoiced')
  if (invoice.clientId === null || expense.clientId !== invoice.clientId)
    throw new InputError('Expense belongs to another client')
  if (expense.currency !== invoice.currency)
    throw new InputError('Expense currency must match the invoice currency')
  return expense
}

function validateInvoiceExpenseLines(lineItems: InvoiceLineItem[], claimedExpenseIds: Iterable<string>) {
  const claimed = new Set(claimedExpenseIds)
  const seen = new Set<string>()
  for (const line of lineItems) {
    const hasKind = line.kind === 'expense'
    const hasExpenseId = line.expenseId !== undefined
    if (hasKind !== hasExpenseId) {
      throw new InputError('Expense line items must specify both kind and expenseId')
    }
    if (line.expenseId !== undefined) {
      if (!claimed.has(line.expenseId)) {
        throw new InputError('Expense line item references an unclaimed expense')
      }
      if (seen.has(line.expenseId)) {
        throw new InputError('Duplicate expense line item')
      }
      seen.add(line.expenseId)
    }
  }
}

function toPublicLine(line: InvoiceLineItem): PublicLineItem {
  const { id: _id, kind: _kind, expenseId: _expenseId, ...rest } = line
  return isLineTaxable(line) ? rest : { ...rest, taxable: false }
}

function checkProjectBudget(project: Pick<Project, 'billingMethod' | 'budgetType' | 'budgetValue'>) {
  if (project.billingMethod === 'flat_rate' && project.budgetType === 'amount')
    throw new InputError('Amount budgets are not supported on flat-rate projects')
  if (project.budgetType === 'none') {
    if (project.budgetValue !== 0)
      throw new InputError('Budget value must be zero when no budget is configured')
    return
  }
  if (project.budgetValue <= 0) throw new InputError('Budget value must be greater than zero')
  if (project.budgetType === 'hours' && project.budgetValue > 6_000_000)
    throw new InputError('Hours budget is too large')
}

function prefixedSeqValue(number: string, prefix: string): number | null {
  if (!number.startsWith(prefix)) return null
  const suffix = number.slice(prefix.length)
  if (!/^\d+$/.test(suffix)) return null
  const parsed = Number(suffix)
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= MAX_AUTO_SEQ_BUMP ? parsed : null
}

type StoredInvoice = Backup['invoices'][number]
type InvoiceRow = Omit<
  StoredInvoice,
  'design' | 'entryIds' | 'expenseIds' | 'payments' | 'showHours' | 'remindersPaused' | 'consumedReminders'
> & {
  design: string
  showHours: number
  remindersPaused: number
  activeLink: number
}
const invoiceQuery = `SELECT i.id, i.revision, i.client_id AS clientId, i.client_name AS client, i.status, i.number,
  i.issued_at AS issuedAt, i.sent_at AS sentAt,
  i.payment_link_mode AS paymentLinkMode, i.payment_url AS paymentUrl, i.reminders_paused AS remindersPaused,
  i.currency, i.show_hours AS showHours, i.business, i.details, i.design, i.amount_cents AS amountCents,
  EXISTS(SELECT 1 FROM wb_invoice_links l WHERE l.invoice_id=i.id AND l.revoked_at IS NULL) AS activeLink
  FROM wb_invoices i`

function toInvoice(
  row: InvoiceRow,
  entryIds: string[],
  expenseIds: string[],
  payments: InvoicePayment[],
): Invoice {
  const { number, issuedAt, sentAt, ...rest } = row
  const summary = invoicePaymentSummary({ amountCents: row.amountCents, payments })
  return {
    ...rest,
    design: JSON.parse(row.design),
    entryIds,
    expenseIds,
    payments,
    paidTotalCents: summary.paidTotalCents,
    balanceDueCents: summary.balanceDueCents,
    activeLink: !!row.activeLink,
    showHours: !!row.showHours,
    remindersPaused: !!row.remindersPaused,
    ...(number && { number }),
    ...(issuedAt && { issuedAt }),
    ...(sentAt && { sentAt }),
    ...(summary.paidAt && { paidAt: summary.paidAt }),
  }
}

type StoredEstimate = Backup['estimates'][number]
type EstimateRow = {
  id: string
  revision: number
  clientId: string | null
  client: string
  status: EstimateStatus
  number: string | null
  sentAt: string | null
  respondedAt: string | null
  responderName: string
  responseSource: EstimateResponseSource | null
  responseNote: string
  convertedInvoiceId: string | null
  currency: string
  showHours: number
  business: string
  details: string
  design: string
  amountCents: number
  activeLink: number
}
const estimateQuery = `SELECT e.id, e.revision, e.client_id AS clientId, e.client_name AS client, e.status, e.number,
  e.sent_at AS sentAt, e.responded_at AS respondedAt, e.responder_name AS responderName,
  e.response_source AS responseSource, e.response_note AS responseNote,
  e.converted_invoice_id AS convertedInvoiceId, e.currency, e.show_hours AS showHours,
  e.business, e.details, e.design, e.amount_cents AS amountCents,
  EXISTS(SELECT 1 FROM wb_estimate_links l WHERE l.estimate_id=e.id AND l.revoked_at IS NULL) AS activeLink
  FROM wb_estimates e`

function toEstimate(row: EstimateRow): Estimate {
  return {
    id: row.id,
    revision: row.revision,
    clientId: row.clientId,
    client: row.client,
    status: row.status,
    ...(row.number && { number: row.number }),
    ...(row.sentAt && { sentAt: row.sentAt }),
    ...(row.respondedAt && { respondedAt: row.respondedAt }),
    ...(row.responderName && { responderName: row.responderName }),
    ...(row.responseSource && { responseSource: row.responseSource }),
    ...(row.responseNote && { responseNote: row.responseNote }),
    convertedInvoiceId: row.convertedInvoiceId,
    activeLink: !!row.activeLink,
    currency: row.currency,
    showHours: !!row.showHours,
    business: row.business,
    details: row.details,
    design: JSON.parse(row.design),
    amountCents: row.amountCents,
  }
}

function toPublicEstimate(estimate: Estimate, today: string): PublicEstimate {
  const clientResponse = estimate.responseSource === 'client'
  return {
    revision: estimate.revision,
    client: estimate.client,
    status: estimate.status as Exclude<EstimateStatus, 'draft'>,
    number: estimate.number!,
    sentAt: estimate.sentAt!,
    ...(estimate.respondedAt && { respondedAt: estimate.respondedAt }),
    ...(clientResponse && estimate.responderName && { responderName: estimate.responderName }),
    ...(estimate.responseSource && { responseSource: estimate.responseSource }),
    ...(clientResponse && estimate.responseNote && { responseNote: estimate.responseNote }),
    currency: estimate.currency,
    showHours: estimate.showHours,
    business: estimate.business,
    details: estimate.details,
    design: {
      ...estimate.design,
      lineItems: estimate.design.lineItems.map(toPublicLine),
    },
    amountCents: estimate.amountCents,
    today,
  }
}

type StoredRecurringSchedule = Backup['recurringSchedules'][number]
type RecurringRow = {
  id: string
  revision: number
  clientId: string | null
  client: string
  liveClientName: string | null
  cadence: RecurringCadence
  anchorDay: number | null
  nextRunDate: string
  endType: 'never' | 'after_count' | 'on_date'
  endMaxRuns: number | null
  endDate: string | null
  mode: RecurringMode
  paymentTermsMode: 'default' | 'days' | 'none'
  paymentTermsDays: number | null
  active: number
  attemptCount: number
  retryAtMs: number | null
  lastError: string
  currency: string
  showHours: number
  businessNameOverride: string | null
  businessOverride: string | null
  detailsOverride: string | null
  billToOverride: string | null
  template: string
}
const recurringQuery = `SELECT s.id, s.revision, s.client_id AS clientId, s.client_name AS client,
  c.name AS liveClientName, s.cadence, s.anchor_day AS anchorDay, s.next_run_date AS nextRunDate,
  s.end_type AS endType, s.end_max_runs AS endMaxRuns, s.end_date AS endDate, s.mode,
  s.payment_terms_mode AS paymentTermsMode, s.payment_terms_days AS paymentTermsDays,
  s.active, s.attempt_count AS attemptCount, s.retry_at_ms AS retryAtMs, s.last_error AS lastError,
  s.currency, s.show_hours AS showHours,
  s.business_name_override AS businessNameOverride, s.business_override AS businessOverride,
  s.details_override AS detailsOverride, s.bill_to_override AS billToOverride, s.template
  FROM wb_recurring_schedules s LEFT JOIN wb_clients c ON c.id = s.client_id`

function toRecurringSchedule(row: RecurringRow, runs: RecurringRun[]): RecurringSchedule {
  const endCondition: RecurringEndCondition =
    row.endType === 'after_count'
      ? { type: 'after_count', maxRuns: row.endMaxRuns! }
      : row.endType === 'on_date'
        ? { type: 'on_date', endDate: row.endDate! }
        : { type: 'never' }
  const paymentTerms: RecurringPaymentTerms =
    row.paymentTermsMode === 'days'
      ? { type: 'days', days: row.paymentTermsDays! }
      : row.paymentTermsMode === 'none'
        ? { type: 'none' }
        : { type: 'default' }
  let lastRunDate: string | undefined
  for (const run of runs) {
    if (!lastRunDate || run.runDate > lastRunDate) lastRunDate = run.runDate
  }
  return {
    id: row.id,
    revision: row.revision,
    clientId: row.clientId,
    client: row.liveClientName ?? row.client,
    cadence: row.cadence,
    anchorDay: row.anchorDay,
    nextRunDate: row.nextRunDate,
    endCondition,
    mode: row.mode,
    paymentTerms,
    active: !!row.active,
    attemptCount: row.attemptCount,
    retryAtMs: row.retryAtMs,
    lastError: row.lastError,
    currency: row.currency,
    showHours: !!row.showHours,
    businessNameOverride: row.businessNameOverride,
    businessOverride: row.businessOverride,
    detailsOverride: row.detailsOverride,
    billToOverride: row.billToOverride,
    template: JSON.parse(row.template),
    runCount: runs.length,
    ...(lastRunDate && { lastRunDate }),
    runs,
  }
}

function isScheduleExhausted(endCondition: RecurringEndCondition, runCount: number, nextRunDate: string) {
  if (endCondition.type === 'after_count') return runCount >= endCondition.maxRuns
  if (endCondition.type === 'on_date') return nextRunDate > endCondition.endDate
  return false
}

const MIN_RECURRING_DATE = '2000-01-01'
const MAX_RECURRING_DATE = '2100-12-31'

function isValidRecurringDate(isoDate: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(isoDate) && isoDate >= MIN_RECURRING_DATE && isoDate <= MAX_RECURRING_DATE
}

function hasAutoIssueContent(template: RecurringTemplate) {
  return (
    template.lineItems.length > 0 &&
    template.lineItems.some(
      (l) => l.title.trim().length > 0 || l.description.trim().length > 0 || computeLineCents(l) > 0,
    )
  )
}

export class Store {
  private sql: StoreStorage['sql']

  constructor(
    private storage: StoreStorage,
    private timeZone = 'UTC',
  ) {
    this.sql = storage.sql
    this.migrate()
  }

  private q<T extends Row = Row>(query: string, ...params: (string | number | null)[]): T[] {
    return this.sql.exec<T>(query, ...params).toArray()
  }

  private one<T extends Row = Row>(query: string, ...params: (string | number | null)[]): T | undefined {
    return this.q<T>(query, ...params)[0]
  }

  private migrate() {
    this.storage.transactionSync(() => {
      this.q(`CREATE TABLE IF NOT EXISTS wb_schema (version INTEGER NOT NULL)`)
      let row = this.one<{ version: number }>(`SELECT version FROM wb_schema`)
      if (!row) {
        this.q(`INSERT INTO wb_schema (version) VALUES (0)`)
        row = { version: 0 }
      }
      if (row.version > MIGRATIONS.length) throw new Error('Storage schema is newer than this release')
      for (let v = row.version; v < MIGRATIONS.length; v++) {
        for (const stmt of MIGRATIONS[v]) this.q(stmt)
        this.q(`UPDATE wb_schema SET version = ?`, v + 1)
      }
    })
  }

  private meta(key: string): number {
    return Number(this.one<{ value: number }>(`SELECT value FROM wb_meta WHERE key = ?`, key)?.value ?? 0)
  }

  private setMeta(key: string, value: number) {
    this.q(
      `INSERT INTO wb_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      key,
      value,
    )
  }

  get revision() {
    return this.meta('revision')
  }

  currentDate(now: Date | number | string = Date.now()) {
    return this.today(now)
  }

  alarmTimeZone(): string | null {
    return this.setting<string | null>('alarm_timezone', null)
  }

  setAlarmTimeZone(timeZone: string) {
    this.setSetting('alarm_timezone', timeZone)
  }

  receiptResultId(requestId: string, op: Action['op']): string | null {
    const row = this.one<{ result_id: string }>(
      'SELECT result_id FROM wb_receipts WHERE request_id=? AND op=?',
      requestId,
      op,
    )
    return row ? row.result_id : null
  }

  mcpConsentVersion(clientId: string): number {
    const row = this.one<{ consent_version: number }>(
      'SELECT consent_version FROM wb_mcp_consents WHERE client_id=?',
      clientId,
    )
    return row ? Number(row.consent_version) : 1
  }

  recordMcpConsent(clientId: string, version: number, now = new Date().toISOString()) {
    this.q(
      `INSERT INTO wb_mcp_consents (client_id, consent_version, consented_at)
       VALUES (?, ?, ?) ON CONFLICT(client_id) DO UPDATE SET consent_version=excluded.consent_version, consented_at=excluded.consented_at`,
      clientId,
      version,
      now,
    )
  }

  clearMcpConsent(clientId?: string) {
    if (clientId) this.q('DELETE FROM wb_mcp_consents WHERE client_id=?', clientId)
    else this.q('DELETE FROM wb_mcp_consents')
  }

  private today(now: Date | number | string) {
    return localToday(this.timeZone, now)
  }

  private setting<T>(key: string, fallback: T): T {
    const row = this.one<{ value: string }>('SELECT value FROM wb_settings WHERE key=?', key)
    return row ? JSON.parse(row.value) : fallback
  }

  private setSetting(
    key: string,
    value: BillingProfile | ActiveTimer | EmailHealth | AlarmBackoffState | string | null,
  ) {
    this.q(
      'INSERT INTO wb_settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
      key,
      JSON.stringify(value),
    )
  }

  billingProfile(): BillingProfile {
    return this.billing()
  }

  emailHealth(): EmailHealth {
    return this.setting<EmailHealth>('email_health', {})
  }

  setEmailHealth(health: EmailHealth) {
    this.setSetting('email_health', health)
  }

  alarmBackoff(source: 'recurring' | 'reminders'): AlarmBackoffState {
    const key = source === 'recurring' ? 'recurring_backoff' : 'reminder_backoff'
    return this.setting<AlarmBackoffState>(key, { streak: 0, nextAllowedAtMs: 0 })
  }

  setAlarmBackoff(source: 'recurring' | 'reminders', state: AlarmBackoffState) {
    const key = source === 'recurring' ? 'recurring_backoff' : 'reminder_backoff'
    this.setSetting(key, state)
  }

  private billing(): BillingProfile {
    const stored = this.setting<Partial<BillingProfile>>('billing', {})
    return {
      ...DEFAULT_BILLING,
      ...stored,
      reminders: {
        ...DEFAULT_REMINDERS,
        ...stored.reminders,
        daysAfterDue: stored.reminders?.daysAfterDue
          ? [...stored.reminders.daysAfterDue]
          : [...DEFAULT_REMINDERS.daysAfterDue],
      },
    }
  }

  private clients(id?: string): Client[] {
    return this.q<
      Omit<Client, 'archived' | 'activePortalLink'> & { archived: number; activePortalLink: number }
    >(
      `SELECT c.id, c.name, c.email, c.billing_address AS billingAddress, c.rate_cents AS rateCents, c.currency,
       c.payment_terms_days AS paymentTermsDays, c.archived,
       EXISTS(SELECT 1 FROM wb_client_links l WHERE l.client_id=c.id AND l.revoked_at IS NULL) AS activePortalLink
       FROM wb_clients c ${id ? 'WHERE c.id=?' : 'ORDER BY c.rowid'}`,
      ...(id ? [id] : []),
    ).map((c) => ({ ...c, archived: !!c.archived, activePortalLink: !!c.activePortalLink }))
  }

  private projects(id?: string): Project[] {
    return this.q<Omit<Project, 'archived'> & { archived: number }>(
      `SELECT id,client_id AS clientId,name,billing_method AS billingMethod,rate_cents AS rateCents,
       budget_type AS budgetType,budget_value AS budgetValue,archived
       FROM wb_projects ${id ? 'WHERE id=?' : 'ORDER BY rowid'}`,
      ...(id ? [id] : []),
    ).map((p) => ({ ...p, archived: !!p.archived }))
  }

  private payments(invoiceId?: string): InvoicePayment[] {
    return this.q<InvoicePayment>(
      `SELECT id, invoice_id AS invoiceId, amount_cents AS amountCents, paid_at AS paidAt, method, note
       FROM wb_invoice_payments ${invoiceId ? 'WHERE invoice_id=?' : ''} ORDER BY paid_at, rowid`,
      ...(invoiceId ? [invoiceId] : []),
    )
  }

  private recurringRuns(scheduleId?: string): RecurringRun[] {
    return this.q<RecurringRun>(
      `SELECT schedule_id AS scheduleId, run_date AS runDate, invoice_id AS invoiceId, executed_at AS executedAt
       FROM wb_recurring_runs ${scheduleId ? 'WHERE schedule_id=?' : ''} ORDER BY run_date, rowid`,
      ...(scheduleId ? [scheduleId] : []),
    )
  }

  private services(id?: string): Service[] {
    return this.q<Omit<Service, 'archived' | 'billable'> & { archived: number; billable: number }>(
      `SELECT id,name,rate_cents AS rateCents,billable,archived FROM wb_services ${id ? 'WHERE id=?' : 'ORDER BY rowid'}`,
      ...(id ? [id] : []),
    ).map((s) => ({ ...s, archived: !!s.archived, billable: !!s.billable }))
  }

  private entries(where = '', ...args: string[]): TimeEntry[] {
    return this.q<Omit<TimeEntry, 'billable'> & { billable: number }>(
      `SELECT e.id,e.revision,e.client_id AS clientId,e.project_id AS projectId,e.service_id AS serviceId,
       e.date,e.minutes,e.note,e.billable,c.invoice_id AS invoiceId
       FROM wb_time_entries e LEFT JOIN wb_claims c ON c.entry_id=e.id
       ${where} ORDER BY e.date,e.rowid`,
      ...args,
    ).map((e) => ({
      id: e.id,
      revision: e.revision,
      date: e.date,
      minutes: e.minutes,
      note: e.note,
      billable: !!e.billable,
      clientId: e.clientId,
      projectId: e.projectId,
      serviceId: e.serviceId,
      invoiceId: e.invoiceId,
    }))
  }

  private expenses(where = '', ...args: string[]): Expense[] {
    type ExpenseRow = {
      id: string
      revision: number
      date: string
      vendor: string
      category: string
      description: string
      amountCents: number
      taxCents: number
      currency: string
      clientId: string | null
      projectId: string | null
      billable: number
      mileageDistanceHundredths: number | null
      mileageUnit: MileageUnit | null
      mileageRateMills: number | null
      receiptRef: string
      invoiceId: string | null
    }
    return this.q<ExpenseRow>(
      `SELECT e.id, e.revision, e.date, e.vendor, e.category, e.description,
       e.amount_cents AS amountCents, e.tax_cents AS taxCents, e.currency,
       e.client_id AS clientId, e.project_id AS projectId, e.billable,
       e.mileage_distance_hundredths AS mileageDistanceHundredths,
       e.mileage_unit AS mileageUnit, e.mileage_rate_mills AS mileageRateMills,
       e.receipt_ref AS receiptRef, c.invoice_id AS invoiceId
       FROM wb_expenses e LEFT JOIN wb_expense_claims c ON c.expense_id=e.id
       ${where} ORDER BY e.date, e.rowid`,
      ...args,
    ).map((e) => ({
      id: e.id,
      revision: e.revision,
      date: e.date,
      vendor: e.vendor,
      category: e.category,
      description: e.description,
      amountCents: e.amountCents,
      taxCents: e.taxCents,
      currency: e.currency,
      clientId: e.clientId,
      projectId: e.projectId,
      billable: !!e.billable,
      invoiceId: e.invoiceId,
      mileage:
        e.mileageDistanceHundredths !== null
          ? {
              distanceHundredths: e.mileageDistanceHundredths,
              unit: e.mileageUnit!,
              rateMills: e.mileageRateMills!,
            }
          : null,
      receiptRef: e.receiptRef,
    }))
  }

  private existingExpenseCategories(excludeId?: string): string[] {
    return (
      excludeId
        ? this.q<{ category: string }>(
            'SELECT DISTINCT category FROM wb_expenses WHERE id <> ? ORDER BY rowid',
            excludeId,
          )
        : this.q<{ category: string }>('SELECT DISTINCT category FROM wb_expenses ORDER BY rowid')
    ).map((r) => r.category)
  }

  private emailDeliveries(nowMs = Date.now()): EmailDelivery[] {
    type DeliveryRow = {
      id: string
      documentKind: 'invoice' | 'estimate'
      documentId: string
      kind: 'manual_send' | 'overdue_reminder'
      recipient: string
      subject: string
      status: EmailDeliveryStatus
      errorMessage: string
      reminderStep: number | null
      firstAttemptAt: string | null
      createdAt: string
      sentAt: string | null
    }
    return this.q<DeliveryRow>(
      `SELECT id, document_kind AS documentKind, document_id AS documentId, kind, recipient, subject, status,
       error_message AS errorMessage, reminder_step AS reminderStep, first_attempt_at AS firstAttemptAt,
       created_at AS createdAt, sent_at AS sentAt
       FROM wb_email_deliveries ORDER BY created_at DESC, rowid DESC LIMIT 500`,
    ).map((r) => {
      const firstMs = r.firstAttemptAt ? Date.parse(r.firstAttemptAt) : NaN
      const expiredPending =
        r.kind === 'manual_send' &&
        r.status === 'pending' &&
        Number.isFinite(firstMs) &&
        nowMs - firstMs >= REMINDER_IDEMPOTENCY_WINDOW_MS
      const status: EmailDeliveryStatus = expiredPending ? 'unknown' : r.status
      const errorMessage = expiredPending
        ? r.errorMessage || 'Delivery could not be confirmed within the 23-hour retry window.'
        : r.errorMessage
      return {
        id: r.id,
        documentKind: r.documentKind,
        documentId: r.documentId,
        kind: r.kind,
        recipient: r.recipient,
        subject: r.subject,
        status,
        ...(errorMessage ? { errorMessage } : {}),
        ...(r.reminderStep !== null ? { reminderStep: r.reminderStep } : {}),
        createdAt: r.createdAt,
        ...(r.sentAt ? { sentAt: r.sentAt } : {}),
      }
    })
  }

  reapExpiredManualDeliveries(nowMs = Date.now()): number {
    const cutoffIso = new Date(nowMs - REMINDER_IDEMPOTENCY_WINDOW_MS).toISOString()
    const leaseCutoffIso = new Date(nowMs - MANUAL_SEND_LEASE_MS).toISOString()
    return this.storage.transactionSync(() => {
      this.q(
        `UPDATE wb_email_deliveries
         SET status='unknown', claim_id=NULL, claimed_at=NULL,
             error_message='Delivery could not be confirmed within the 23-hour retry window.'
         WHERE kind='manual_send' AND status='pending'
           AND first_attempt_at IS NOT NULL AND first_attempt_at <= ?
           AND (claim_id IS NULL OR claimed_at IS NULL OR claimed_at <= ?)`,
        cutoffIso,
        leaseCutoffIso,
      )
      const count = Number(this.one<{ n: number }>('SELECT changes() AS n')?.n ?? 0)
      if (count > 0) this.setMeta('revision', this.meta('revision') + 1)
      return count
    })
  }

  /** Test-only helper (gated to test-* workspaces in WorkspaceObject) to pull pending reminder retry timers to now. */
  fastForwardPendingRemindersForTest(nowMs = Date.now()): void {
    const nowIso = new Date(nowMs).toISOString()
    this.q(
      `UPDATE wb_invoice_reminders
       SET next_attempt_at=?
       WHERE status='pending' AND next_attempt_at IS NOT NULL`,
      nowIso,
    )
  }

  read(runtimeCapabilities?: { emailConfigured: boolean; envEmailFrom: string }): Workspace {
    const claims = new Map<string, string[]>()
    for (const { invoice, entry } of this.q<{ invoice: string; entry: string }>(
      'SELECT invoice_id AS invoice,entry_id AS entry FROM wb_claims ORDER BY rowid',
    )) {
      const ids = claims.get(invoice) ?? []
      ids.push(entry)
      claims.set(invoice, ids)
    }
    const expenseClaims = new Map<string, string[]>()
    for (const { invoice, expense } of this.q<{ invoice: string; expense: string }>(
      'SELECT invoice_id AS invoice,expense_id AS expense FROM wb_expense_claims ORDER BY rowid',
    )) {
      const ids = expenseClaims.get(invoice) ?? []
      ids.push(expense)
      expenseClaims.set(invoice, ids)
    }
    const payments = new Map<string, InvoicePayment[]>()
    for (const payment of this.payments()) {
      const list = payments.get(payment.invoiceId) ?? []
      list.push(payment)
      payments.set(payment.invoiceId, list)
    }
    const runs = new Map<string, RecurringRun[]>()
    for (const run of this.recurringRuns()) {
      const list = runs.get(run.scheduleId) ?? []
      list.push(run)
      runs.set(run.scheduleId, list)
    }
    const capabilities: WorkspaceCapabilities = {
      emailConfigured: runtimeCapabilities?.emailConfigured ?? false,
      envEmailFrom: runtimeCapabilities?.envEmailFrom ?? '',
      emailHealth: this.emailHealth(),
    }
    return {
      clients: this.clients(),
      projects: this.projects(),
      services: this.services(),
      entries: this.entries(),
      expenses: this.expenses(),
      invoices: this.q<InvoiceRow>(invoiceQuery + ' ORDER BY i.rowid').map((row) =>
        toInvoice(row, claims.get(row.id) ?? [], expenseClaims.get(row.id) ?? [], payments.get(row.id) ?? []),
      ),
      estimates: this.q<EstimateRow>(estimateQuery + ' ORDER BY e.rowid').map(toEstimate),
      recurringSchedules: this.q<RecurringRow>(recurringQuery + ' ORDER BY s.rowid').map((row) =>
        toRecurringSchedule(row, runs.get(row.id) ?? []),
      ),
      emailDeliveries: this.emailDeliveries(),
      billing: this.billing(),
      capabilities,
      timer: this.setting('timer', null),
      revision: this.revision,
    }
  }

  async publicInvoice(token: string): Promise<PublicInvoice | null> {
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null
    const row = this.one<InvoiceRow>(
      invoiceQuery +
        ` JOIN wb_invoice_links link ON link.invoice_id=i.id
      WHERE i.status='issued' AND link.digest=? AND link.revoked_at IS NULL`,
      await sha256(token),
    )
    if (!row) return null
    const invoice = toInvoice(row, [], [], this.payments(row.id))
    const paymentUrl = resolveInvoicePaymentUrl(invoice, this.billing())
    // The public contract excludes editor line IDs, expense markers, payment IDs, and private owner payment notes.
    return {
      client: invoice.client,
      status: 'issued',
      number: invoice.number!,
      issuedAt: invoice.issuedAt!,
      ...(invoice.paidAt && { paidAt: invoice.paidAt }),
      currency: invoice.currency,
      showHours: invoice.showHours,
      business: invoice.business,
      details: invoice.details,
      design: {
        ...invoice.design,
        lineItems: invoice.design.lineItems.map(toPublicLine),
      },
      amountCents: invoice.amountCents,
      paidTotalCents: invoice.paidTotalCents,
      balanceDueCents: invoice.balanceDueCents,
      payments: invoice.payments.map(({ amountCents, paidAt, method }) => ({
        amountCents,
        paidAt,
        method,
      })),
      ...(paymentUrl ? { paymentUrl } : {}),
      today: this.today(Date.now()),
    }
  }

  async publicClientPortal(token: string): Promise<PublicClientPortal | null> {
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null
    return this.publicClientPortalByDigest(await sha256(token))
  }

  private async publicClientPortalByDigest(digest: string): Promise<PublicClientPortal | null> {
    const link = this.one<{ clientId: string }>(
      `SELECT client_id AS clientId FROM wb_client_links WHERE digest=? AND revoked_at IS NULL`,
      digest,
    )
    if (!link) return null
    const client = this.clients(link.clientId)[0]
    if (!client) return null

    const billing = this.billing()
    const today = this.today(Date.now())
    const logos: string[] = []
    const logoToIndex = new Map<string, number>()
    let logoBytes = 0
    function registerLogo(dataUrl: string): number | undefined {
      if (!dataUrl) return undefined
      const existing = logoToIndex.get(dataUrl)
      if (existing !== undefined) return existing
      if (logoBytes + dataUrl.length > MAX_PORTAL_LOGO_BYTES) return undefined
      const idx = logos.length
      logos.push(dataUrl)
      logoToIndex.set(dataUrl, idx)
      logoBytes += dataUrl.length
      return idx
    }

    const businessLogoIndex = registerLogo(billing.logoDataUrl)

    const allIssuedRows = this.q<InvoiceRow>(
      invoiceQuery + ` WHERE i.client_id=? AND i.status='issued' ORDER BY i.rowid DESC`,
      client.id,
    )
    const clientPayments = this.q<InvoicePayment>(
      `SELECT p.id, p.invoice_id AS invoiceId, p.amount_cents AS amountCents, p.paid_at AS paidAt, p.method, p.note
       FROM wb_invoice_payments p
       JOIN wb_invoices i ON i.id = p.invoice_id
       WHERE i.client_id=? AND i.status='issued'
       ORDER BY p.paid_at, p.rowid`,
      client.id,
    )
    const allPayments = new Map<string, InvoicePayment[]>()
    for (const p of clientPayments) {
      const list = allPayments.get(p.invoiceId) ?? []
      list.push(p)
      allPayments.set(p.invoiceId, list)
    }
    const allIssued = allIssuedRows.map((r) => toInvoice(r, [], [], allPayments.get(r.id) ?? []))

    const currencyMap = new Map<string, PortalCurrencySummary>()
    for (const inv of allIssued) {
      const bucket = currencyMap.get(inv.currency) ?? {
        currency: inv.currency,
        openBalanceCents: 0,
        overdueCount: 0,
        openInvoiceCount: 0,
        paidInvoiceCount: 0,
      }
      const paySummary = invoicePaymentSummary(inv)
      if (paySummary.state === 'paid') {
        bucket.paidInvoiceCount++
      } else {
        bucket.openInvoiceCount++
        bucket.openBalanceCents += paySummary.balanceDueCents
        if (inv.design.dueDate && inv.design.dueDate < today) bucket.overdueCount++
      }
      currencyMap.set(inv.currency, bucket)
    }
    const currencies = [...currencyMap.values()].sort((a, b) => {
      if (a.currency === client.currency) return -1
      if (b.currency === client.currency) return 1
      return a.currency.localeCompare(b.currency)
    })

    // Open invoices sorted by soonest due date first, then paid invoices newest paidAt first.
    const openInvoices = allIssued
      .filter((inv) => invoicePaymentSummary(inv).state !== 'paid')
      .sort((a, b) => (a.design.dueDate || '9999-99-99').localeCompare(b.design.dueDate || '9999-99-99'))
    const paidInvoices = allIssued
      .filter((inv) => invoicePaymentSummary(inv).state === 'paid')
      .sort((a, b) => (b.paidAt || '').localeCompare(a.paidAt || ''))
    const orderedInvoices = [...openInvoices, ...paidInvoices]
    const invoicesTruncated = orderedInvoices.length > MAX_PORTAL_INVOICES
    const invoices: PublicPortalInvoice[] = orderedInvoices.slice(0, MAX_PORTAL_INVOICES).map((inv) => {
      const logoIndex = registerLogo(inv.design.logoDataUrl)
      const paymentUrl = resolveInvoicePaymentUrl(inv, billing)
      return {
        client: inv.client,
        status: 'issued',
        number: inv.number!,
        issuedAt: inv.issuedAt!,
        ...(inv.paidAt ? { paidAt: inv.paidAt } : {}),
        currency: inv.currency,
        showHours: inv.showHours,
        business: inv.business,
        details: inv.details,
        design: {
          ...inv.design,
          logoDataUrl: '',
          lineItems: inv.design.lineItems.map(toPublicLine),
        },
        amountCents: inv.amountCents,
        paidTotalCents: inv.paidTotalCents,
        balanceDueCents: inv.balanceDueCents,
        payments: inv.payments.map(({ amountCents, paidAt, method }) => ({
          amountCents,
          paidAt,
          method,
        })),
        ...(paymentUrl ? { paymentUrl } : {}),
        ...(logoIndex !== undefined ? { logoIndex } : {}),
      }
    })

    const allClientEstimates = this.q<EstimateRow>(
      estimateQuery + ` WHERE e.client_id=? AND e.status<>'draft' ORDER BY e.rowid DESC`,
      client.id,
    ).map(toEstimate)
    const openEstimateCount = allClientEstimates.filter((e) => e.status === 'sent').length
    const openEstimates = allClientEstimates
      .filter((e) => e.status === 'sent')
      .sort((a, b) => (a.design.dueDate || '9999-99-99').localeCompare(b.design.dueDate || '9999-99-99'))
    const closedEstimates = allClientEstimates
      .filter((e) => e.status !== 'sent')
      .sort((a, b) => (b.respondedAt || b.sentAt || '').localeCompare(a.respondedAt || a.sentAt || ''))
    const orderedEstimates = [...openEstimates, ...closedEstimates]
    const estimatesTruncated = orderedEstimates.length > MAX_PORTAL_ESTIMATES
    const estimates: PublicPortalEstimate[] = await Promise.all(
      orderedEstimates.slice(0, MAX_PORTAL_ESTIMATES).map(async (est) => {
        const pub = toPublicEstimate(est, today)
        const { today: _today, ...rest } = pub
        const logoIndex = registerLogo(est.design.logoDataUrl)
        const ref = await hmacRef(digest, est.id)
        return {
          ...rest,
          ref,
          design: { ...rest.design, logoDataUrl: '' },
          ...(logoIndex !== undefined ? { logoIndex } : {}),
        }
      }),
    )

    return {
      business: {
        name: billing.businessName,
        details: billing.businessDetails,
        headerStyle: billing.headerStyle,
        ...(businessLogoIndex !== undefined ? { logoIndex: businessLogoIndex } : {}),
      },
      client: {
        name: client.name,
        currency: client.currency,
      },
      today,
      logos,
      summary: {
        openEstimateCount,
        invoicesTruncated,
        estimatesTruncated,
        currencies,
      },
      estimates,
      invoices,
    }
  }

  async respondClientPortalEstimate(
    token: string,
    rawBody: unknown,
    checkRateLimit?: (digest: string) => boolean,
  ): Promise<PortalEstimateResponseResult> {
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) {
      return { status: 404, error: 'This client portal is no longer available.' }
    }
    const digest = await sha256(token)
    const link = this.one<{ clientId: string }>(
      `SELECT client_id AS clientId FROM wb_client_links WHERE digest=? AND revoked_at IS NULL`,
      digest,
    )
    if (!link) return { status: 404, error: 'This client portal is no longer available.' }
    if (checkRateLimit && !checkRateLimit(digest)) {
      return { status: 429, error: 'Too many requests. Please wait a moment and try again.' }
    }
    let parsed: ReturnType<typeof portalEstimateRespondSchema.parse>
    try {
      parsed = parse(portalEstimateRespondSchema, rawBody, 'estimate response')
    } catch (err) {
      return {
        status: 400,
        error: err instanceof InputError ? err.message : 'Invalid estimate response.',
      }
    }
    const clientEstimateIds = this.q<{ id: string }>(
      `SELECT id FROM wb_estimates WHERE client_id=? AND status<>'draft'`,
      link.clientId,
    ).map((r) => r.id)
    let matchedEstimateId: string | null = null
    for (const estId of clientEstimateIds) {
      if ((await hmacRef(digest, estId)) === parsed.ref) {
        matchedEstimateId = estId
        break
      }
    }
    if (!matchedEstimateId) {
      return { status: 404, error: 'This estimate is no longer available.' }
    }
    const outcome = this.storage.transactionSync(() => {
      // Re-verify portal link is still active inside the transaction.
      const stillActive = this.one<{ clientId: string }>(
        `SELECT client_id AS clientId FROM wb_client_links WHERE digest=? AND revoked_at IS NULL`,
        digest,
      )
      if (!stillActive) {
        return { status: 404 as const, error: 'This client portal is no longer available.' }
      }
      return this.respondToEstimateInTx(
        matchedEstimateId,
        {
          revision: parsed.revision,
          action: parsed.action,
          source: 'client',
          signerName: parsed.signerName,
          note: parsed.note,
        },
        true,
      )
    })
    if (outcome.status === 400 || outcome.status === 404 || outcome.status === 429) {
      return outcome
    }
    const portal = await this.publicClientPortalByDigest(digest)
    if (!portal) {
      return { status: 404, error: 'This client portal is no longer available.' }
    }
    if (outcome.status === 409) {
      return { status: 409, error: outcome.error, portal }
    }
    return { status: 200, portal }
  }

  async publicEstimate(token: string): Promise<PublicEstimate | null> {
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null
    const row = this.one<EstimateRow>(
      estimateQuery +
        ` JOIN wb_estimate_links link ON link.estimate_id=e.id
      WHERE e.status<>'draft' AND link.digest=? AND link.revoked_at IS NULL`,
      await sha256(token),
    )
    if (!row) return null
    return toPublicEstimate(toEstimate(row), this.today(Date.now()))
  }

  /**
   * Core estimate response entrypoint keyed by estimateId so both `/e/:token` and
   * Milestone 4's `/c/:token` portal share one atomic concurrency and expiry check.
   */
  respondToEstimate(
    estimateId: string,
    input: {
      revision: number
      action: 'accept' | 'request_changes' | 'decline'
      source: EstimateResponseSource
      signerName?: string
      note?: string
      now?: string
    },
  ): EstimateResponseResult {
    return this.storage.transactionSync(() => this.respondToEstimateInTx(estimateId, input, true))
  }

  async respondPublicEstimate(
    token: string,
    rawBody: unknown,
    checkRateLimit?: (digest: string) => boolean,
  ): Promise<EstimateResponseResult> {
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) {
      return { status: 404, error: 'This estimate is no longer available.' }
    }
    const digest = await sha256(token)
    return this.storage.transactionSync(() => {
      const link = this.one<{ estimateId: string }>(
        `SELECT e.id AS estimateId FROM wb_estimates e
         JOIN wb_estimate_links l ON l.estimate_id = e.id
         WHERE l.digest = ? AND l.revoked_at IS NULL AND e.status <> 'draft'`,
        digest,
      )
      if (!link) return { status: 404, error: 'This estimate is no longer available.' }
      if (checkRateLimit && !checkRateLimit(digest)) {
        return { status: 429, error: 'Too many requests. Please wait a moment and try again.' }
      }
      let parsed: ReturnType<typeof publicEstimateRespondSchema.parse>
      try {
        parsed = parse(publicEstimateRespondSchema, rawBody, 'estimate response')
      } catch (err) {
        return {
          status: 400,
          error: err instanceof InputError ? err.message : 'Invalid estimate response.',
        }
      }
      return this.respondToEstimateInTx(
        link.estimateId,
        {
          revision: parsed.revision,
          action: parsed.action,
          source: 'client',
          signerName: parsed.signerName,
          note: parsed.note,
        },
        true,
      )
    })
  }

  private respondToEstimateInTx(
    estimateId: string,
    input: {
      revision: number
      action: 'accept' | 'request_changes' | 'decline'
      source: EstimateResponseSource
      signerName?: string
      note?: string
      now?: string
    },
    bumpMeta: boolean,
  ): EstimateResponseResult {
    const row = this.one<EstimateRow>(estimateQuery + ' WHERE e.id=?', estimateId)
    if (!row || row.status === 'draft') {
      return { status: 404, error: 'This estimate is no longer available.' }
    }
    const estimate = toEstimate(row)
    const now = input.now ?? new Date().toISOString()
    const today = this.today(now)
    const cleanName = sanitizeSingleLine(input.signerName ?? '')
    const cleanNote = sanitizeMultiline(input.note ?? '')
    if (
      input.source === 'client' &&
      input.action === 'accept' &&
      (!cleanName || !/[\p{L}\p{N}]/u.test(cleanName))
    ) {
      return { status: 400, error: 'Please enter your name to accept this estimate.' }
    }
    if (input.action === 'request_changes' && !cleanNote) {
      return { status: 400, error: 'Please describe the changes you are requesting.' }
    }
    const targetStatus: Exclude<EstimateStatus, 'draft' | 'sent'> =
      input.action === 'accept'
        ? 'accepted'
        : input.action === 'request_changes'
          ? 'changes_requested'
          : 'declined'

    // Identical replay returns 200 idempotently with the recorded state.
    if (
      estimate.status === targetStatus &&
      estimate.responseSource === input.source &&
      (estimate.responderName ?? '') === cleanName &&
      (estimate.responseNote ?? '') === cleanNote &&
      (input.revision === estimate.revision || input.revision === estimate.revision - 1)
    ) {
      return { status: 200, estimate: toPublicEstimate(estimate, today) }
    }

    if (estimate.convertedInvoiceId !== null) {
      return {
        status: 409,
        error: 'This estimate has already been finalized.',
        estimate: toPublicEstimate(estimate, today),
      }
    }
    if (estimate.status !== 'sent') {
      return {
        status: 409,
        error: 'This estimate has already been responded to.',
        estimate: toPublicEstimate(estimate, today),
      }
    }
    if (estimate.revision !== input.revision) {
      return {
        status: 409,
        error: 'This estimate was updated. Review the latest version before responding.',
        estimate: toPublicEstimate(estimate, today),
      }
    }
    if (
      input.action === 'accept' &&
      input.source === 'client' &&
      estimate.design.dueDate &&
      estimate.design.dueDate < today
    ) {
      return {
        status: 409,
        error: 'This estimate has expired.',
        estimate: toPublicEstimate(estimate, today),
      }
    }

    this.q(
      `UPDATE wb_estimates
       SET status=?, responded_at=?, responder_name=?, response_source=?, response_note=?, revision=revision+1
       WHERE id=?`,
      targetStatus,
      now,
      cleanName,
      input.source,
      cleanNote,
      estimateId,
    )
    if (bumpMeta) this.setMeta('revision', this.meta('revision') + 1)
    const updated = toEstimate(this.one<EstimateRow>(estimateQuery + ' WHERE e.id=?', estimateId)!)
    return { status: 200, estimate: toPublicEstimate(updated, today) }
  }

  /** Earliest wake epoch ms across all alarm job sources (recurring + opt-in reminders). */
  nextWakeAt(nowMs = Date.now(), options?: { emailReady?: boolean }): number | null {
    const candidates: number[] = []
    const recurringWake = this.nextRecurringWakeAt()
    if (recurringWake !== null) {
      const recBackoff = this.alarmBackoff('recurring')
      candidates.push(Math.max(recurringWake, recBackoff.nextAllowedAtMs))
    }
    if (options?.emailReady) {
      const reminderWake = this.nextReminderWakeAt(nowMs)
      if (reminderWake !== null) {
        const remBackoff = this.alarmBackoff('reminders')
        candidates.push(Math.max(reminderWake, remBackoff.nextAllowedAtMs))
      }
    }
    return candidates.length ? Math.min(...candidates) : null
  }

  nextReminderWakeAt(nowMs = Date.now()): number | null {
    const health = this.emailHealth()
    if (health.configError) return null
    const quotaMs = health.quotaDeferUntil ? Date.parse(health.quotaDeferUntil) : NaN
    const floorMs = Number.isFinite(quotaMs) ? Math.max(nowMs, quotaMs) : nowMs
    const candidates: number[] = []

    const pendingRow = this.one<{ minAt: string | null }>(
      `SELECT MIN(next_attempt_at) AS minAt FROM wb_invoice_reminders
       WHERE status='pending' AND next_attempt_at IS NOT NULL`,
    )
    if (pendingRow?.minAt) {
      const pendingMs = Date.parse(pendingRow.minAt)
      if (Number.isFinite(pendingMs)) {
        candidates.push(Math.max(floorMs, pendingMs))
      }
    }

    const billing = this.billing()
    const { enabled, activeFrom, daysAfterDue, sendHourLocal } = billing.reminders
    if (enabled && activeFrom && daysAfterDue.length > 0) {
      const today = this.today(nowMs)
      const todaySendMs = zonedLocalHourToUtcMs(today, sendHourLocal, this.timeZone)
      const maxSteps = new Map<string, number>()
      for (const r of this.q<{ invoiceId: string; dueDate: string; maxStep: number }>(
        `SELECT invoice_id AS invoiceId, due_date AS dueDate, MAX(reminder_step) AS maxStep
         FROM wb_invoice_reminders GROUP BY invoice_id, due_date`,
      )) {
        maxSteps.set(`${r.invoiceId}/${r.dueDate}`, Number(r.maxStep))
      }
      const clientEmails = new Map<string, string>()
      for (const c of this.clients()) clientEmails.set(c.id, c.email)
      const paymentsByInvoice = new Map<string, InvoicePayment[]>()
      for (const p of this.payments()) {
        const list = paymentsByInvoice.get(p.invoiceId) ?? []
        list.push(p)
        paymentsByInvoice.set(p.invoiceId, list)
      }
      const rows = this.q<InvoiceRow>(
        invoiceQuery + ` WHERE i.status='issued' AND i.sent_at IS NOT NULL AND i.reminders_paused=0`,
      )
      for (const row of rows) {
        const inv = toInvoice(row, [], [], paymentsByInvoice.get(row.id) ?? [])
        if (inv.balanceDueCents <= 0) continue
        const email = inv.clientId ? (clientEmails.get(inv.clientId)?.trim() ?? '') : ''
        if (!isValidBareEmail(email)) continue
        const dueDate = inv.design.dueDate
        if (!dueDate || !isIsoDay(dueDate)) continue
        const daysOverdue = daysBetweenIso(dueDate, today)
        if (daysOverdue > MAX_REMINDER_OVERDUE_DAYS) continue
        const existingMax = maxSteps.get(`${inv.id}/${dueDate}`) ?? 0

        const dueSteps = daysAfterDue.filter(
          (step) => step <= daysOverdue && addDaysIso(dueDate, step) >= activeFrom,
        )
        if (dueSteps.length > 0) {
          const candidate = Math.max(...dueSteps)
          if (candidate > existingMax) {
            if (nowMs < todaySendMs) candidates.push(Math.max(floorMs, todaySendMs))
            else candidates.push(Math.max(floorMs, nowMs + 60_000))
            continue
          }
        }
        const futureStep = daysAfterDue.find(
          (step) => step > existingMax && step > daysOverdue && addDaysIso(dueDate, step) >= activeFrom,
        )
        if (futureStep !== undefined) {
          const targetDate = addDaysIso(dueDate, futureStep)
          const targetMs = zonedLocalHourToUtcMs(targetDate, sendHourLocal, this.timeZone)
          candidates.push(Math.max(floorMs, targetMs))
        }
      }
    }

    return candidates.length ? Math.min(...candidates) : null
  }

  private getDeliveryById(id: string): EmailDelivery | undefined {
    type DeliveryRow = {
      id: string
      documentKind: 'invoice' | 'estimate'
      documentId: string
      kind: 'manual_send' | 'overdue_reminder'
      recipient: string
      subject: string
      status: EmailDeliveryStatus
      errorMessage: string
      reminderStep: number | null
      createdAt: string
      sentAt: string | null
    }
    const r = this.one<DeliveryRow>(
      `SELECT id, document_kind AS documentKind, document_id AS documentId, kind, recipient, subject, status,
       error_message AS errorMessage, reminder_step AS reminderStep, created_at AS createdAt, sent_at AS sentAt
       FROM wb_email_deliveries WHERE id=?`,
      id,
    )
    if (!r) return undefined
    return {
      id: r.id,
      documentKind: r.documentKind,
      documentId: r.documentId,
      kind: r.kind,
      recipient: r.recipient,
      subject: r.subject,
      status: r.status,
      ...(r.errorMessage ? { errorMessage: r.errorMessage } : {}),
      ...(r.reminderStep !== null ? { reminderStep: r.reminderStep } : {}),
      createdAt: r.createdAt,
      ...(r.sentAt ? { sentAt: r.sentAt } : {}),
    }
  }

  countManualEmailsToday(nowMs = Date.now()): number {
    const startIso = new Date(localDayStartUtcMs(this.today(nowMs), this.timeZone)).toISOString()
    const row = this.one<{ n: number }>(
      `SELECT COUNT(*) AS n FROM wb_email_deliveries
       WHERE kind='manual_send' AND status IN ('pending','sent','unknown') AND created_at >= ?`,
      startIso,
    )
    return Number(row?.n ?? 0)
  }

  validateManualEmailDocument(
    documentKind: 'invoice' | 'estimate',
    documentId: string,
    nowMs = Date.now(),
  ): { ok: true } | { ok: false; status: 404 | 409; error: string } {
    const today = this.today(nowMs)
    if (documentKind === 'invoice') {
      const row = this.one<InvoiceRow>(invoiceQuery + ' WHERE i.id=?', documentId)
      if (!row) return { ok: false, status: 404, error: 'Invoice not found.' }
      if (row.status !== 'issued') {
        return { ok: false, status: 409, error: 'Issue this invoice before sending it by email.' }
      }
      return { ok: true }
    }
    const row = this.one<EstimateRow>(estimateQuery + ' WHERE e.id=?', documentId)
    if (!row) return { ok: false, status: 404, error: 'Estimate not found.' }
    const est = toEstimate(row)
    if (est.convertedInvoiceId !== null) {
      return { ok: false, status: 409, error: 'Converted estimates cannot be sent.' }
    }
    if (est.status !== 'draft' && est.status !== 'sent') {
      return { ok: false, status: 409, error: 'Only draft or sent estimates can be emailed.' }
    }
    if (est.status === 'draft') {
      if (est.design.dueDate && est.design.dueDate < today) {
        return { ok: false, status: 409, error: 'Update the expiry date before sending an expired estimate.' }
      }
      const custom = est.design.customNumber.trim()
      if (custom && this.one('SELECT 1 FROM wb_estimates WHERE number=? AND id<>?', custom, est.id)) {
        return { ok: false, status: 409, error: 'Estimate number already in use.' }
      }
    }
    return { ok: true }
  }

  claimManualEmail(params: {
    requestId: string
    documentKind: 'invoice' | 'estimate'
    documentId: string
    recipient: string
    subject: string
    payloadSha256: string
    nowMs?: number
    maxPerDay?: number
  }): ManualSendClaimResult {
    const nowMs = params.nowMs ?? Date.now()
    const nowIso = new Date(nowMs).toISOString()
    const maxPerDay = params.maxPerDay ?? MANUAL_DAILY_EMAIL_LIMIT
    return this.storage.transactionSync(() => {
      const existing = this.one<{
        id: string
        status: EmailDeliveryStatus
        payloadSha256: string
        firstAttemptAt: string | null
        claimedAt: string | null
      }>(
        `SELECT id, status, payload_sha256 AS payloadSha256,
         first_attempt_at AS firstAttemptAt, claimed_at AS claimedAt
         FROM wb_email_deliveries WHERE request_id=?`,
        params.requestId,
      )
      if (existing) {
        const delivery = this.getDeliveryById(existing.id)!
        if (existing.payloadSha256 !== params.payloadSha256) {
          return {
            state: 'conflict',
            status: 409,
            error: 'Request ID was already used for a different email.',
            delivery,
          }
        }
        if (existing.status === 'sent') {
          return { state: 'replay_sent', delivery }
        }
        if (existing.status === 'unknown') {
          return {
            state: 'conflict',
            status: 409,
            error: 'Previous delivery could not be confirmed. Check delivery history before sending again.',
            delivery,
          }
        }
        if (existing.status === 'failed') {
          return {
            state: 'conflict',
            status: 409,
            error: delivery.errorMessage || 'Previous send failed. Start a new send attempt.',
            delivery,
          }
        }
        // existing.status === 'pending'
        const claimedMs = existing.claimedAt ? Date.parse(existing.claimedAt) : 0
        if (claimedMs > 0 && nowMs - claimedMs < MANUAL_SEND_LEASE_MS) {
          return {
            state: 'conflict',
            status: 409,
            error: 'This email is currently being sent.',
            delivery,
          }
        }
        const firstMs = existing.firstAttemptAt ? Date.parse(existing.firstAttemptAt) : nowMs
        if (nowMs - firstMs >= REMINDER_IDEMPOTENCY_WINDOW_MS) {
          const msg = 'Delivery could not be confirmed within the 23-hour idempotency window.'
          this.q(
            `UPDATE wb_email_deliveries SET status='unknown', claim_id=NULL, error_message=? WHERE id=? AND status='pending'`,
            msg,
            existing.id,
          )
          this.setMeta('revision', this.meta('revision') + 1)
          return {
            state: 'conflict',
            status: 409,
            error: msg,
            delivery: this.getDeliveryById(existing.id)!,
          }
        }
        // Stale pending < 23h with matching payload hash: reclaim and resend with same Idempotency-Key.
        // Ensure claimed_at is strictly greater than first_attempt_at even under frozen clocks (P1-B1).
        const claimId = newId()
        const reclaimedIso = new Date(Math.max(nowMs, firstMs + 1)).toISOString()
        this.q(
          `UPDATE wb_email_deliveries SET claim_id=?, claimed_at=? WHERE id=? AND status='pending'`,
          claimId,
          reclaimedIso,
          existing.id,
        )
        return { state: 'claimed', deliveryId: existing.id, claimId }
      }

      if (this.countManualEmailsToday(nowMs) >= maxPerDay) {
        return {
          state: 'conflict',
          status: 429,
          error: `Daily email limit of ${maxPerDay} reached. Try again tomorrow.`,
        }
      }

      const deliveryId = newId()
      const claimId = newId()
      this.q(
        `INSERT INTO wb_email_deliveries
         (id, request_id, document_kind, document_id, kind, recipient, subject, status,
          payload_sha256, claim_id, first_attempt_at, claimed_at, created_at)
         VALUES (?,?,?,?,'manual_send',?,?,'pending',?,?,?,?,?)`,
        deliveryId,
        params.requestId,
        params.documentKind,
        params.documentId,
        params.recipient,
        params.subject,
        params.payloadSha256,
        claimId,
        nowIso,
        nowIso,
        nowIso,
      )
      this.setMeta('revision', this.meta('revision') + 1)
      return { state: 'claimed', deliveryId, claimId }
    })
  }

  finalizeManualEmail(params: {
    deliveryId: string
    claimId: string
    documentKind: 'invoice' | 'estimate'
    documentId: string
    outcome: ReminderFinalizeInput
    nowMs?: number
  }): { applied: boolean; delivery: EmailDelivery | undefined; retryable: boolean } {
    const nowMs = params.nowMs ?? Date.now()
    const nowIso = new Date(nowMs).toISOString()
    const today = this.today(nowMs)
    return this.storage.transactionSync(() => {
      const changed = () => Number(this.one<{ n: number }>('SELECT changes() AS n')?.n ?? 0)
      const pendingRow = this.one<{ firstAttemptAt: string | null; claimedAt: string | null }>(
        `SELECT first_attempt_at AS firstAttemptAt, claimed_at AS claimedAt
         FROM wb_email_deliveries WHERE id=? AND claim_id=? AND status='pending'`,
        params.deliveryId,
        params.claimId,
      )
      if (!pendingRow) {
        return { applied: false, delivery: this.getDeliveryById(params.deliveryId), retryable: false }
      }
      const priorAmbiguous = !!pendingRow.firstAttemptAt && pendingRow.firstAttemptAt !== pendingRow.claimedAt
      const { outcome } = params
      if (outcome.kind === 'sent') {
        this.q(
          `UPDATE wb_email_deliveries
           SET status='sent', provider_id=?, sent_at=?, claim_id=NULL, error_message=''
           WHERE id=? AND claim_id=? AND status='pending'`,
          outcome.providerId,
          nowIso,
          params.deliveryId,
          params.claimId,
        )
        if (changed() === 0) {
          return { applied: false, delivery: this.getDeliveryById(params.deliveryId), retryable: false }
        }
        if (params.documentKind === 'invoice') {
          this.q(
            `UPDATE wb_invoices SET sent_at=coalesce(sent_at,?), revision=revision+1 WHERE id=?`,
            nowIso,
            params.documentId,
          )
        } else {
          const row = this.one<EstimateRow>(estimateQuery + ' WHERE e.id=?', params.documentId)
          if (row) {
            const est = toEstimate(row)
            if (est.status === 'draft') {
              const design = { ...est.design }
              design.issueDate ||= today
              let number: string
              try {
                number = this.estimateNumber(design.customNumber)
              } catch {
                // Never roll back a confirmed sent delivery if a custom number collided in flight (P1-S4).
                design.customNumber = ''
                number = this.estimateNumber('')
              }
              this.q(
                `UPDATE wb_estimates SET status='sent', number=?, sent_at=?, design=?, revision=revision+1 WHERE id=?`,
                number,
                nowIso,
                JSON.stringify(design),
                est.id,
              )
            } else if (est.status === 'sent') {
              this.q(
                `UPDATE wb_estimates SET sent_at=coalesce(sent_at,?), revision=revision+1 WHERE id=?`,
                nowIso,
                est.id,
              )
            }
          }
        }
        const health = this.emailHealth()
        if (health.configError || health.quotaDeferUntil) this.setEmailHealth({})
        this.setMeta('revision', this.meta('revision') + 1)
        return { applied: true, delivery: this.getDeliveryById(params.deliveryId), retryable: false }
      }

      if (
        outcome.kind === 'config_error' ||
        outcome.kind === 'rate_limited' ||
        outcome.kind === 'quota_exceeded'
      ) {
        if (priorAmbiguous) {
          // Preserve pending so owner can safely retry with the SAME requestId/Idempotency-Key (P1-B1).
          this.q(
            `UPDATE wb_email_deliveries
             SET claim_id=NULL, claimed_at=NULL, error_message=?
             WHERE id=? AND claim_id=? AND status='pending'`,
            outcome.error,
            params.deliveryId,
            params.claimId,
          )
        } else {
          this.q(
            `UPDATE wb_email_deliveries
             SET status='failed', claim_id=NULL, error_message=?
             WHERE id=? AND claim_id=? AND status='pending'`,
            outcome.error,
            params.deliveryId,
            params.claimId,
          )
        }
        if (changed() === 0) {
          return { applied: false, delivery: this.getDeliveryById(params.deliveryId), retryable: false }
        }
        if (outcome.kind === 'config_error') {
          this.setEmailHealth({ ...this.emailHealth(), configError: { message: outcome.error, at: nowIso } })
        } else if (outcome.kind === 'quota_exceeded') {
          this.setEmailHealth({
            ...this.emailHealth(),
            quotaDeferUntil: new Date(nowMs + Math.max(300_000, outcome.retryAfterMs)).toISOString(),
          })
        }
        this.setMeta('revision', this.meta('revision') + 1)
        return {
          applied: true,
          delivery: this.getDeliveryById(params.deliveryId),
          retryable: priorAmbiguous,
        }
      }

      if (outcome.kind === 'rejected') {
        const nextStatus: EmailDeliveryStatus = priorAmbiguous ? 'unknown' : 'failed'
        const message = priorAmbiguous
          ? `Delivery could not be confirmed after an earlier uncertain attempt: ${outcome.error}`
          : outcome.error
        this.q(
          `UPDATE wb_email_deliveries
           SET status=?, claim_id=NULL, error_message=?
           WHERE id=? AND claim_id=? AND status='pending'`,
          nextStatus,
          message,
          params.deliveryId,
          params.claimId,
        )
        if (changed() === 0) {
          return { applied: false, delivery: this.getDeliveryById(params.deliveryId), retryable: false }
        }
        this.setMeta('revision', this.meta('revision') + 1)
        return { applied: true, delivery: this.getDeliveryById(params.deliveryId), retryable: false }
      }

      if (outcome.kind === 'idempotency_mismatch') {
        this.q(
          `UPDATE wb_email_deliveries
           SET status='unknown', claim_id=NULL, error_message=?
           WHERE id=? AND claim_id=? AND status='pending'`,
          outcome.error,
          params.deliveryId,
          params.claimId,
        )
        if (changed() === 0) {
          return { applied: false, delivery: this.getDeliveryById(params.deliveryId), retryable: false }
        }
        this.setMeta('revision', this.meta('revision') + 1)
        return { applied: true, delivery: this.getDeliveryById(params.deliveryId), retryable: false }
      }

      // Ambiguous (5xx / timeout / network) or 409 concurrent_conflict: keep 'pending' and clear active lease so retry with same requestId succeeds.
      this.q(
        `UPDATE wb_email_deliveries
         SET claim_id=NULL, claimed_at=NULL, error_message=?
         WHERE id=? AND claim_id=? AND status='pending'`,
        outcome.error,
        params.deliveryId,
        params.claimId,
      )
      if (changed() === 0) {
        return { applied: false, delivery: this.getDeliveryById(params.deliveryId), retryable: false }
      }
      this.setMeta('revision', this.meta('revision') + 1)
      return { applied: true, delivery: this.getDeliveryById(params.deliveryId), retryable: true }
    })
  }

  claimNextDueReminder(
    nowMs: number,
    sender: { fromEmail: string; replyTo?: string },
  ): ClaimedReminder | null {
    const health = this.emailHealth()
    if (health.configError) return null
    if (health.quotaDeferUntil && nowMs < Date.parse(health.quotaDeferUntil)) return null
    const nowIso = new Date(nowMs).toISOString()
    const today = this.today(nowMs)
    const billing = this.billing()

    return this.storage.transactionSync(() => {
      type PendingReminderRow = {
        id: string
        invoiceId: string
        dueDate: string
        reminderStep: number
        claimId: string | null
        attemptCount: number
        hadAmbiguousAttempt: number
        recipient: string
        expectedBalanceCents: number
        idempotencyKey: string
        payloadJson: string
        firstAttemptAt: string
      }

      // Pass 1: Reclaim due pending reminders (retries honor next_attempt_at at any local hour).
      const pendingRows = this.q<PendingReminderRow>(
        `SELECT id, invoice_id AS invoiceId, due_date AS dueDate, reminder_step AS reminderStep,
         claim_id AS claimId, attempt_count AS attemptCount, had_ambiguous_attempt AS hadAmbiguousAttempt,
         recipient, expected_balance_cents AS expectedBalanceCents,
         idempotency_key AS idempotencyKey, payload_json AS payloadJson,
         first_attempt_at AS firstAttemptAt
         FROM wb_invoice_reminders
         WHERE status='pending' AND next_attempt_at IS NOT NULL AND next_attempt_at <= ?
         ORDER BY next_attempt_at ASC, rowid ASC`,
        nowIso,
      )

      for (const row of pendingRows) {
        // V1: An expired crash lease (non-null claim_id) must be treated as ambiguous so we never delete/rebuild an in-flight send.
        const hadAmbiguous = !!row.hadAmbiguousAttempt || row.claimId !== null
        const invRow = this.one<InvoiceRow>(invoiceQuery + ' WHERE i.id=?', row.invoiceId)
        const inv = invRow ? toInvoice(invRow, [], [], this.payments(invRow.id)) : null
        const client = inv?.clientId ? (this.clients(inv.clientId)[0] ?? null) : null
        const currentBalance = inv ? inv.balanceDueCents : 0
        const currentRecipient = client?.email?.trim() ?? ''
        const currentDueDate = inv?.design.dueDate ?? ''

        // Re-check eligibility first: paid, paused, deleted, invalid recipient, or reminders disabled.
        const invalidRecipientOnly =
          !!inv &&
          inv.status === 'issued' &&
          currentBalance > 0 &&
          !inv.remindersPaused &&
          billing.reminders.enabled &&
          !isValidBareEmail(currentRecipient)
        if (
          !inv ||
          inv.status !== 'issued' ||
          currentBalance <= 0 ||
          inv.remindersPaused ||
          !billing.reminders.enabled ||
          !isValidBareEmail(currentRecipient)
        ) {
          if (hadAmbiguous) {
            const msg = 'Delivery could not be confirmed before the invoice became ineligible for reminders.'
            this.q(
              `UPDATE wb_invoice_reminders
               SET status='unknown', claim_id=NULL, next_attempt_at=NULL, last_error=?
               WHERE id=? AND status='pending'`,
              msg,
              row.id,
            )
            this.insertReminderDelivery(
              row.invoiceId,
              row.recipient,
              row.payloadJson,
              'unknown',
              row.reminderStep,
              '',
              msg,
              nowIso,
            )
          } else if (invalidRecipientOnly) {
            // Slice A S1: Clearing/editing a client email on a non-ambiguous retry deletes the pending row so fixing the email can still send.
            this.q('DELETE FROM wb_invoice_reminders WHERE id=? AND status=?', row.id, 'pending')
          } else {
            this.q(
              `UPDATE wb_invoice_reminders
               SET status='cancelled', claim_id=NULL, next_attempt_at=NULL,
               last_error='Cancelled because invoice is paid, paused, or reminders were disabled.'
               WHERE id=? AND status='pending'`,
              row.id,
            )
          }
          this.setMeta('revision', this.meta('revision') + 1)
          continue
        }

        // Non-ambiguous pending retry (e.g. after 429 rate limit): delete so Pass 2 rebuilds fresh payload & window (P1-S1).
        if (!hadAmbiguous) {
          this.q('DELETE FROM wb_invoice_reminders WHERE id=? AND status=?', row.id, 'pending')
          continue
        }

        // Ambiguous row: check for balance, recipient, due date, sender, replyTo, or payment URL drift (P1-S1/S2).
        let storedPayload: { from?: string; replyTo?: string; text?: string } = {}
        try {
          storedPayload = JSON.parse(row.payloadJson) as { from?: string; replyTo?: string; text?: string }
        } catch {
          storedPayload = {}
        }
        const currentFrom = formatFromHeader(billing.businessName, sender.fromEmail)
        const currentReplyTo = sender.replyTo || undefined
        const currentPayUrl = resolveInvoicePaymentUrl(inv, billing) ?? ''
        const storedPayUrl = extractReminderPaymentUrl(storedPayload.text ?? '')

        if (
          currentBalance !== row.expectedBalanceCents ||
          currentRecipient !== row.recipient ||
          currentDueDate !== row.dueDate ||
          currentFrom !== (storedPayload.from ?? '') ||
          currentReplyTo !== storedPayload.replyTo ||
          currentPayUrl !== storedPayUrl
        ) {
          const msg =
            'Invoice balance, due date, payment link, sender, or recipient changed after an ambiguous delivery attempt.'
          this.q(
            `UPDATE wb_invoice_reminders
             SET status='unknown', claim_id=NULL, next_attempt_at=NULL, last_error=?
             WHERE id=? AND status='pending'`,
            msg,
            row.id,
          )
          this.insertReminderDelivery(
            row.invoiceId,
            row.recipient,
            row.payloadJson,
            'unknown',
            row.reminderStep,
            '',
            msg,
            nowIso,
          )
          this.setMeta('revision', this.meta('revision') + 1)
          continue
        }

        // 23-hour idempotency window expiry or attempt budget exhausted.
        const firstMs = Date.parse(row.firstAttemptAt)
        if (
          !Number.isFinite(firstMs) ||
          nowMs - firstMs >= REMINDER_IDEMPOTENCY_WINDOW_MS ||
          row.attemptCount >= MAX_REMINDER_ATTEMPTS
        ) {
          const terminal: EmailDeliveryStatus = hadAmbiguous ? 'unknown' : 'failed'
          const msg =
            nowMs - firstMs >= REMINDER_IDEMPOTENCY_WINDOW_MS
              ? 'Delivery could not be confirmed within the 23-hour idempotency window.'
              : 'Stopped retrying after maximum delivery attempts.'
          this.q(
            `UPDATE wb_invoice_reminders
             SET status=?, claim_id=NULL, next_attempt_at=NULL, last_error=?
             WHERE id=? AND status='pending'`,
            terminal,
            msg,
            row.id,
          )
          this.insertReminderDelivery(
            row.invoiceId,
            row.recipient,
            row.payloadJson,
            terminal,
            row.reminderStep,
            '',
            msg,
            nowIso,
          )
          this.setMeta('revision', this.meta('revision') + 1)
          continue
        }

        const claimId = newId()
        const nextAttempts = row.attemptCount + 1
        const leaseIso = new Date(nowMs + REMINDER_CRASH_LEASE_MS).toISOString()
        this.q(
          `UPDATE wb_invoice_reminders
           SET claim_id=?, claimed_at=?, next_attempt_at=?, attempt_count=?, had_ambiguous_attempt=1
           WHERE id=? AND status='pending'`,
          claimId,
          nowIso,
          leaseIso,
          nextAttempts,
          row.id,
        )
        return {
          id: row.id,
          invoiceId: row.invoiceId,
          dueDate: row.dueDate,
          reminderStep: row.reminderStep,
          claimId,
          attemptCount: nextAttempts,
          hadAmbiguousAttempt: hadAmbiguous,
          idempotencyKey: row.idempotencyKey,
          payload: JSON.parse(row.payloadJson),
        }
      }

      // Pass 2: Claim ONE new due candidate only after local sendHourLocal.
      const { enabled, activeFrom, daysAfterDue, sendHourLocal } = billing.reminders
      if (!enabled || !activeFrom || daysAfterDue.length === 0) return null
      const todaySendMs = zonedLocalHourToUtcMs(today, sendHourLocal, this.timeZone)
      if (nowMs < todaySendMs) return null

      const maxSteps = new Map<string, number>()
      for (const r of this.q<{ invoiceId: string; dueDate: string; maxStep: number }>(
        `SELECT invoice_id AS invoiceId, due_date AS dueDate, MAX(reminder_step) AS maxStep
         FROM wb_invoice_reminders GROUP BY invoice_id, due_date`,
      )) {
        maxSteps.set(`${r.invoiceId}/${r.dueDate}`, Number(r.maxStep))
      }

      const clientsById = new Map(this.clients().map((c) => [c.id, c]))
      const paymentsByInvoice = new Map<string, InvoicePayment[]>()
      for (const p of this.payments()) {
        const list = paymentsByInvoice.get(p.invoiceId) ?? []
        list.push(p)
        paymentsByInvoice.set(p.invoiceId, list)
      }
      const invoices = this.q<InvoiceRow>(
        invoiceQuery + ` WHERE i.status='issued' AND i.sent_at IS NOT NULL AND i.reminders_paused=0`,
      )
        .map((r) => toInvoice(r, [], [], paymentsByInvoice.get(r.id) ?? []))
        .sort((a, b) => {
          const cmp = (a.design.dueDate || '9999-99-99').localeCompare(b.design.dueDate || '9999-99-99')
          return cmp || a.id.localeCompare(b.id)
        })

      for (const inv of invoices) {
        if (inv.balanceDueCents <= 0) continue
        const client = inv.clientId ? clientsById.get(inv.clientId) : undefined
        const recipient = client?.email?.trim() ?? ''
        if (!isValidBareEmail(recipient)) continue
        const dueDate = inv.design.dueDate
        if (!dueDate || !isIsoDay(dueDate)) continue
        const daysOverdue = daysBetweenIso(dueDate, today)
        if (daysOverdue < 1 || daysOverdue > MAX_REMINDER_OVERDUE_DAYS) continue

        const qualifying = daysAfterDue.filter(
          (step) => step <= daysOverdue && addDaysIso(dueDate, step) >= activeFrom,
        )
        if (qualifying.length === 0) continue
        const candidate = Math.max(...qualifying)
        const existingMax = maxSteps.get(`${inv.id}/${dueDate}`) ?? 0
        if (existingMax >= candidate) continue

        const paymentUrl = resolveInvoicePaymentUrl(inv, billing)
        const emailContent = buildOverdueReminderEmail({
          invoice: inv,
          billing,
          balanceDueCents: inv.balanceDueCents,
          daysOverdue,
          paymentUrl,
        })
        const from = formatFromHeader(billing.businessName, sender.fromEmail)
        const payload = {
          from,
          to: recipient,
          ...(sender.replyTo ? { replyTo: sender.replyTo } : {}),
          subject: emailContent.subject,
          text: emailContent.text,
        }
        const payloadJson = JSON.stringify(payload)
        const idempotencyKey = `wb-rem-${inv.id}-${dueDate}-s${candidate}`
        const reminderId = newId()
        const claimId = newId()
        const leaseIso = new Date(nowMs + REMINDER_CRASH_LEASE_MS).toISOString()

        this.q(
          `INSERT INTO wb_invoice_reminders
           (id, invoice_id, due_date, reminder_step, status, attempt_count, had_ambiguous_attempt,
            recipient, expected_balance_cents, idempotency_key, payload_json, claim_id,
            first_attempt_at, claimed_at, next_attempt_at)
           VALUES (?,?,?,?,'pending',1,1,?,?,?,?,?,?,?,?)`,
          reminderId,
          inv.id,
          dueDate,
          candidate,
          recipient,
          inv.balanceDueCents,
          idempotencyKey,
          payloadJson,
          claimId,
          nowIso,
          nowIso,
          leaseIso,
        )
        return {
          id: reminderId,
          invoiceId: inv.id,
          dueDate,
          reminderStep: candidate,
          claimId,
          attemptCount: 1,
          hadAmbiguousAttempt: false,
          idempotencyKey,
          payload,
        }
      }

      return null
    })
  }

  private insertReminderDelivery(
    invoiceId: string,
    recipient: string,
    payloadJson: string,
    status: EmailDeliveryStatus,
    reminderStep: number,
    providerId: string,
    errorMessage: string,
    nowIso: string,
  ) {
    let subject = 'Overdue invoice reminder'
    try {
      const parsed = JSON.parse(payloadJson) as { subject?: string }
      if (parsed.subject) subject = parsed.subject
    } catch {
      // Fall back to generic subject if payloadJson is empty on restored records.
    }
    this.q(
      `INSERT INTO wb_email_deliveries
       (id, request_id, document_kind, document_id, kind, recipient, subject, status,
        provider_id, error_message, reminder_step, created_at, sent_at)
       VALUES (?,NULL,'invoice',?,'overdue_reminder',?,?,?,?,?,?,?,?)`,
      newId(),
      invoiceId,
      recipient,
      subject,
      status,
      providerId,
      errorMessage,
      reminderStep,
      nowIso,
      status === 'sent' ? nowIso : null,
    )
  }

  finalizeReminderAttempt(
    claim: ClaimedReminder,
    outcome: ReminderFinalizeInput,
    nowMs = Date.now(),
  ): { applied: boolean; stopBatch: boolean } {
    const nowIso = new Date(nowMs).toISOString()
    const payloadJson = JSON.stringify(claim.payload)
    return this.storage.transactionSync(() => {
      const changed = () => Number(this.one<{ n: number }>('SELECT changes() AS n')?.n ?? 0)

      if (outcome.kind === 'sent') {
        this.q(
          `UPDATE wb_invoice_reminders
           SET status='sent', provider_id=?, sent_at=?, claim_id=NULL, next_attempt_at=NULL, last_error=''
           WHERE id=? AND claim_id=? AND status='pending'`,
          outcome.providerId,
          nowIso,
          claim.id,
          claim.claimId,
        )
        if (changed() === 0) return { applied: false, stopBatch: false }
        this.insertReminderDelivery(
          claim.invoiceId,
          claim.payload.to,
          payloadJson,
          'sent',
          claim.reminderStep,
          outcome.providerId,
          '',
          nowIso,
        )
        const health = this.emailHealth()
        if (health.configError || health.quotaDeferUntil) this.setEmailHealth({})
        this.setMeta('revision', this.meta('revision') + 1)
        return { applied: true, stopBatch: false }
      }

      if (outcome.kind === 'rate_limited') {
        const retryAt = new Date(
          nowMs + Math.max(60_000, Math.min(outcome.retryAfterMs, 3_600_000)),
        ).toISOString()
        this.q(
          `UPDATE wb_invoice_reminders
           SET attempt_count=?, had_ambiguous_attempt=?, claim_id=NULL, next_attempt_at=?, last_error=?
           WHERE id=? AND claim_id=? AND status='pending'`,
          Math.max(0, claim.attemptCount - 1),
          claim.hadAmbiguousAttempt ? 1 : 0,
          retryAt,
          outcome.error,
          claim.id,
          claim.claimId,
        )
        return { applied: changed() === 1, stopBatch: true }
      }

      if (outcome.kind === 'quota_exceeded') {
        const deferUntil = new Date(nowMs + Math.max(300_000, outcome.retryAfterMs)).toISOString()
        if (!claim.hadAmbiguousAttempt) {
          this.q(
            `DELETE FROM wb_invoice_reminders WHERE id=? AND claim_id=? AND status='pending'`,
            claim.id,
            claim.claimId,
          )
        } else {
          this.q(
            `UPDATE wb_invoice_reminders
             SET attempt_count=?, had_ambiguous_attempt=1, claim_id=NULL, next_attempt_at=?, last_error=?
             WHERE id=? AND claim_id=? AND status='pending'`,
            Math.max(1, claim.attemptCount - 1),
            deferUntil,
            outcome.error,
            claim.id,
            claim.claimId,
          )
        }
        if (changed() === 0) return { applied: false, stopBatch: true }
        this.setEmailHealth({ ...this.emailHealth(), quotaDeferUntil: deferUntil })
        this.setMeta('revision', this.meta('revision') + 1)
        return { applied: true, stopBatch: true }
      }

      if (outcome.kind === 'config_error') {
        if (!claim.hadAmbiguousAttempt) {
          this.q(
            `DELETE FROM wb_invoice_reminders WHERE id=? AND claim_id=? AND status='pending'`,
            claim.id,
            claim.claimId,
          )
        } else {
          this.q(
            `UPDATE wb_invoice_reminders
             SET attempt_count=?, had_ambiguous_attempt=1, claim_id=NULL, next_attempt_at=?, last_error=?
             WHERE id=? AND claim_id=? AND status='pending'`,
            Math.max(1, claim.attemptCount - 1),
            nowIso,
            outcome.error,
            claim.id,
            claim.claimId,
          )
        }
        if (changed() === 0) return { applied: false, stopBatch: true }
        this.setEmailHealth({ ...this.emailHealth(), configError: { message: outcome.error, at: nowIso } })
        this.setMeta('revision', this.meta('revision') + 1)
        return { applied: true, stopBatch: true }
      }

      if (outcome.kind === 'concurrent_conflict') {
        const retryAt = new Date(nowMs + Math.max(60_000, outcome.retryAfterMs)).toISOString()
        this.q(
          `UPDATE wb_invoice_reminders
           SET claim_id=NULL, next_attempt_at=?, had_ambiguous_attempt=1, last_error=?
           WHERE id=? AND claim_id=? AND status='pending'`,
          retryAt,
          outcome.error,
          claim.id,
          claim.claimId,
        )
        return { applied: changed() === 1, stopBatch: false }
      }

      if (outcome.kind === 'idempotency_mismatch') {
        this.q(
          `UPDATE wb_invoice_reminders
           SET status='unknown', claim_id=NULL, next_attempt_at=NULL, last_error=?
           WHERE id=? AND claim_id=? AND status='pending'`,
          outcome.error,
          claim.id,
          claim.claimId,
        )
        if (changed() === 0) return { applied: false, stopBatch: false }
        this.insertReminderDelivery(
          claim.invoiceId,
          claim.payload.to,
          payloadJson,
          'unknown',
          claim.reminderStep,
          '',
          outcome.error,
          nowIso,
        )
        this.setMeta('revision', this.meta('revision') + 1)
        return { applied: true, stopBatch: false }
      }

      if (outcome.kind === 'rejected') {
        const terminal: EmailDeliveryStatus = claim.hadAmbiguousAttempt ? 'unknown' : 'failed'
        const message = claim.hadAmbiguousAttempt
          ? `Delivery could not be confirmed after an earlier uncertain attempt: ${outcome.error}`
          : outcome.error
        this.q(
          `UPDATE wb_invoice_reminders
           SET status=?, claim_id=NULL, next_attempt_at=NULL, last_error=?
           WHERE id=? AND claim_id=? AND status='pending'`,
          terminal,
          message,
          claim.id,
          claim.claimId,
        )
        if (changed() === 0) return { applied: false, stopBatch: false }
        this.insertReminderDelivery(
          claim.invoiceId,
          claim.payload.to,
          payloadJson,
          terminal,
          claim.reminderStep,
          '',
          message,
          nowIso,
        )
        this.setMeta('revision', this.meta('revision') + 1)
        return { applied: true, stopBatch: false }
      }

      // Ambiguous (5xx / timeout / network)
      const row = this.one<{ firstAttemptAt: string }>(
        `SELECT first_attempt_at AS firstAttemptAt FROM wb_invoice_reminders WHERE id=? AND claim_id=? AND status='pending'`,
        claim.id,
        claim.claimId,
      )
      if (!row) return { applied: false, stopBatch: false }
      const firstMs = Date.parse(row.firstAttemptAt)
      if (
        claim.attemptCount >= MAX_REMINDER_ATTEMPTS ||
        !Number.isFinite(firstMs) ||
        nowMs - firstMs >= REMINDER_IDEMPOTENCY_WINDOW_MS
      ) {
        this.q(
          `UPDATE wb_invoice_reminders
           SET status='unknown', claim_id=NULL, next_attempt_at=NULL, last_error=?
           WHERE id=? AND claim_id=? AND status='pending'`,
          outcome.error,
          claim.id,
          claim.claimId,
        )
        if (changed() === 0) return { applied: false, stopBatch: false }
        this.insertReminderDelivery(
          claim.invoiceId,
          claim.payload.to,
          payloadJson,
          'unknown',
          claim.reminderStep,
          '',
          outcome.error,
          nowIso,
        )
        this.setMeta('revision', this.meta('revision') + 1)
        return { applied: true, stopBatch: false }
      }
      const backoff =
        REMINDER_AMBIGUOUS_BACKOFF_MS[
          Math.min(claim.attemptCount - 1, REMINDER_AMBIGUOUS_BACKOFF_MS.length - 1)
        ]
      const retryAt = new Date(nowMs + backoff).toISOString()
      this.q(
        `UPDATE wb_invoice_reminders
         SET claim_id=NULL, next_attempt_at=?, had_ambiguous_attempt=1, last_error=?
         WHERE id=? AND claim_id=? AND status='pending'`,
        retryAt,
        outcome.error,
        claim.id,
        claim.claimId,
      )
      return { applied: changed() === 1, stopBatch: false }
    })
  }

  private nextRecurringWakeAt(): number | null {
    const rows = this.q<{ id: string; nextRunDate: string; retryAtMs: number | null }>(
      `SELECT id, next_run_date AS nextRunDate, retry_at_ms AS retryAtMs
       FROM wb_recurring_schedules WHERE active = 1`,
    )
    let earliest: number | null = null
    for (const row of rows) {
      if (!isValidRecurringDate(row.nextRunDate)) {
        console.error('Skipping recurring schedule with out-of-range next_run_date', row.id, row.nextRunDate)
        continue
      }
      try {
        const runMs = localDateAlarmEpochMs(row.nextRunDate, this.timeZone)
        const wakeMs = row.retryAtMs !== null ? Math.max(runMs, row.retryAtMs) : runMs
        if (earliest === null || wakeMs < earliest) earliest = wakeMs
      } catch (err) {
        console.error(
          'Skipping recurring schedule with invalid alarm date',
          row.id,
          err instanceof Error ? err.message : err,
        )
      }
    }
    return earliest
  }

  /** Runs due alarm jobs across all sources without throwing for per-job failures. */
  runDueJobs(nowMs = Date.now(), maxRunsPerSource = MAX_RUNS_PER_ALARM): AlarmRunResult {
    const recurring = this.processDueRecurring(nowMs, maxRunsPerSource)
    return {
      processed: recurring.processed,
      hasMore: recurring.hasMore,
      bySource: { recurring: { processed: recurring.processed, failed: recurring.failed } },
    }
  }

  processDueRecurring(
    nowMs = Date.now(),
    maxRuns = MAX_RUNS_PER_ALARM,
  ): { processed: number; failed: number; hasMore: boolean; createdInvoiceIds: string[] } {
    const today = this.today(nowMs)
    let processed = 0
    let failed = 0
    const createdInvoiceIds: string[] = []

    for (let step = 0; step < maxRuns; step++) {
      const due = this.one<{ id: string }>(
        `SELECT id FROM wb_recurring_schedules
         WHERE active = 1 AND next_run_date <= ? AND (retry_at_ms IS NULL OR retry_at_ms <= ?)
         ORDER BY next_run_date ASC, rowid ASC LIMIT 1`,
        today,
        nowMs,
      )
      if (!due) break
      try {
        const result = this.storage.transactionSync(() =>
          this.executeOccurrenceInTx(due.id, nowMs, { bumpMeta: true }),
        )
        processed++
        if (result.invoiceId && !result.alreadyRan) createdInvoiceIds.push(result.invoiceId)
      } catch (err) {
        failed++
        console.error('Recurring alarm failed', due.id, err instanceof Error ? err.message : err)
        // Record backoff or auto-pause in a separate transaction after rollback; never throw from alarm().
        this.storage.transactionSync(() => {
          const row = this.one<{ attemptCount: number }>(
            'SELECT attempt_count AS attemptCount FROM wb_recurring_schedules WHERE id=?',
            due.id,
          )
          if (!row) return
          const nextAttempt = row.attemptCount + 1
          if (err instanceof InputError) {
            this.q(
              `UPDATE wb_recurring_schedules
               SET active=0, attempt_count=?, retry_at_ms=NULL, last_error=?, revision=revision+1
               WHERE id=?`,
              nextAttempt,
              err.message,
              due.id,
            )
          } else if (nextAttempt >= MAX_RETRY_ATTEMPTS) {
            this.q(
              `UPDATE wb_recurring_schedules
               SET active=0, attempt_count=?, retry_at_ms=NULL, last_error=?, revision=revision+1
               WHERE id=?`,
              nextAttempt,
              `Paused after ${MAX_RETRY_ATTEMPTS} failed attempts. Review schedule and resume.`,
              due.id,
            )
          } else {
            const backoff = RETRY_BACKOFF_MS[Math.min(nextAttempt - 1, RETRY_BACKOFF_MS.length - 1)]
            this.q(
              `UPDATE wb_recurring_schedules
               SET attempt_count=?, retry_at_ms=?, last_error=?, revision=revision+1
               WHERE id=?`,
              nextAttempt,
              nowMs + backoff,
              'Temporary error while generating invoice. Retrying automatically.',
              due.id,
            )
          }
          this.setMeta('revision', this.meta('revision') + 1)
        })
      }
    }

    const remaining = this.one<{ id: string }>(
      `SELECT id FROM wb_recurring_schedules
       WHERE active = 1 AND next_run_date <= ? AND (retry_at_ms IS NULL OR retry_at_ms <= ?)
       LIMIT 1`,
      today,
      nowMs,
    )
    return { processed, failed, hasMore: !!remaining, createdInvoiceIds }
  }

  async checkReceipt(
    requestId: string,
    fingerprintInput: unknown,
  ): Promise<{ fingerprint: string; resultId: string | null }> {
    const validId = parse(requestIdSchema, requestId, 'requestId')
    const fingerprint = await sha256(stableStringify(fingerprintInput))
    const receipt = this.one<{ fingerprint: string; result_id: string }>(
      `SELECT fingerprint, result_id FROM wb_receipts WHERE request_id = ?`,
      validId,
    )
    if (receipt) {
      if (receipt.fingerprint !== fingerprint)
        throw new InputError('Request ID was already used for a different request')
      return { fingerprint, resultId: receipt.result_id }
    }
    return { fingerprint, resultId: null }
  }

  async run(command: Command, options?: { fingerprintOverride?: string }): Promise<Outcome> {
    const { requestId, action } = parseCommand(command)
    const minted =
      action.op === 'invoiceLink' || action.op === 'estimateLink' || action.op === 'clientPortalLink'
        ? await mintToken()
        : undefined
    const fingerprint = options?.fingerprintOverride ?? (await sha256(stableStringify(action)))
    return this.storage.transactionSync(() => {
      const receipt = this.one<{ op: string; fingerprint: string; result_id: string }>(
        `SELECT op, fingerprint, result_id FROM wb_receipts WHERE request_id = ?`,
        requestId,
      )
      if (receipt) {
        if (receipt.fingerprint !== fingerprint)
          throw new InputError('Request ID was already used for a different request')
        return { id: receipt.result_id } // never replay a link secret
      }
      const outcome = this.apply(action, minted)
      this.q(
        `INSERT INTO wb_receipts (request_id, op, fingerprint, result_id) VALUES (?, ?, ?, ?)`,
        requestId,
        action.op,
        fingerprint,
        outcome.id,
      )
      this.setMeta('revision', this.meta('revision') + 1)
      return outcome
    })
  }

  private saveClient(c: Omit<Client, 'activePortalLink'>) {
    this.q(
      `INSERT INTO wb_clients (id,name,email,billing_address,rate_cents,currency,payment_terms_days,archived)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,email=excluded.email,
      billing_address=excluded.billing_address,rate_cents=excluded.rate_cents,currency=excluded.currency,
      payment_terms_days=excluded.payment_terms_days,archived=excluded.archived`,
      c.id,
      c.name,
      c.email,
      c.billingAddress,
      c.rateCents,
      c.currency,
      c.paymentTermsDays,
      +c.archived,
    )
  }

  private saveProject(p: Project) {
    this.q(
      `INSERT INTO wb_projects (id,client_id,name,billing_method,rate_cents,budget_type,budget_value,archived)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET client_id=excluded.client_id,name=excluded.name,
      billing_method=excluded.billing_method,rate_cents=excluded.rate_cents,budget_type=excluded.budget_type,
      budget_value=excluded.budget_value,archived=excluded.archived`,
      p.id,
      p.clientId,
      p.name,
      p.billingMethod,
      p.rateCents,
      p.budgetType,
      p.budgetValue,
      +p.archived,
    )
  }

  private saveService(s: Service) {
    this.q(
      `INSERT INTO wb_services (id,name,rate_cents,billable,archived)
      VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,rate_cents=excluded.rate_cents,
      billable=excluded.billable,archived=excluded.archived`,
      s.id,
      s.name,
      s.rateCents,
      +s.billable,
      +s.archived,
    )
  }

  private saveEntry(e: TimeEntry) {
    this.q(
      `INSERT INTO wb_time_entries (id,client_id,project_id,service_id,date,minutes,note,billable,revision)
      VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET client_id=excluded.client_id,
      project_id=excluded.project_id,service_id=excluded.service_id,date=excluded.date,minutes=excluded.minutes,
      note=excluded.note,billable=excluded.billable,revision=excluded.revision`,
      e.id,
      e.clientId,
      e.projectId,
      e.serviceId,
      e.date,
      e.minutes,
      e.note,
      +e.billable,
      e.revision,
    )
  }

  private saveExpense(e: Expense) {
    this.q(
      `INSERT INTO wb_expenses (id,revision,date,vendor,category,description,amount_cents,tax_cents,currency,
      client_id,project_id,billable,mileage_distance_hundredths,mileage_unit,mileage_rate_mills,receipt_ref)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      revision=excluded.revision,date=excluded.date,vendor=excluded.vendor,category=excluded.category,
      description=excluded.description,amount_cents=excluded.amount_cents,tax_cents=excluded.tax_cents,
      currency=excluded.currency,client_id=excluded.client_id,project_id=excluded.project_id,
      billable=excluded.billable,mileage_distance_hundredths=excluded.mileage_distance_hundredths,
      mileage_unit=excluded.mileage_unit,mileage_rate_mills=excluded.mileage_rate_mills,
      receipt_ref=excluded.receipt_ref`,
      e.id,
      e.revision,
      e.date,
      e.vendor,
      e.category,
      e.description,
      e.amountCents,
      e.taxCents,
      e.currency,
      e.clientId,
      e.projectId,
      +e.billable,
      e.mileage ? e.mileage.distanceHundredths : null,
      e.mileage ? e.mileage.unit : null,
      e.mileage ? e.mileage.rateMills : null,
      e.receiptRef,
    )
  }

  private insertInvoice(i: StoredInvoice) {
    const nowIso = new Date().toISOString()
    this.q(
      `INSERT INTO wb_invoices (id,client_id,client_name,status,number,issued_at,sent_at,
      payment_link_mode,payment_url,reminders_paused,
      currency,show_hours,business,details,design,amount_cents,revision)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      i.id,
      i.clientId,
      i.client,
      i.status,
      i.number ?? null,
      i.issuedAt ?? null,
      i.sentAt ?? null,
      i.paymentLinkMode,
      i.paymentUrl,
      +i.remindersPaused,
      i.currency,
      +i.showHours,
      i.business,
      i.details,
      JSON.stringify(i.design),
      i.amountCents,
      i.revision,
    )
    for (const entry of i.entryIds)
      this.q('INSERT INTO wb_claims (entry_id,invoice_id) VALUES (?,?)', entry, i.id)
    for (const expense of i.expenseIds)
      this.q('INSERT INTO wb_expense_claims (expense_id,invoice_id) VALUES (?,?)', expense, i.id)
    for (const payment of i.payments)
      this.q(
        'INSERT INTO wb_invoice_payments (id,invoice_id,amount_cents,paid_at,method,note) VALUES (?,?,?,?,?,?)',
        payment.id,
        payment.invoiceId,
        payment.amountCents,
        payment.paidAt,
        payment.method,
        payment.note,
      )
    for (const consumed of i.consumedReminders)
      this.q(
        `INSERT INTO wb_invoice_reminders
         (id, invoice_id, due_date, reminder_step, status, attempt_count, had_ambiguous_attempt,
          recipient, expected_balance_cents, idempotency_key, payload_json, claim_id,
          first_attempt_at, claimed_at, next_attempt_at, sent_at)
         VALUES (?,?,?,?,?,1,?,'',0,'','',NULL,?,?,NULL,?)`,
        newId(),
        i.id,
        consumed.dueDate,
        consumed.step,
        consumed.status,
        consumed.status === 'unknown' ? 1 : 0,
        nowIso,
        nowIso,
        consumed.status === 'sent' ? nowIso : null,
      )
  }

  private insertEstimate(e: StoredEstimate) {
    this.q(
      `INSERT INTO wb_estimates (id,client_id,client_name,status,number,sent_at,responded_at,
      responder_name,response_source,response_note,converted_invoice_id,currency,show_hours,
      business,details,design,amount_cents,revision) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      e.id,
      e.clientId,
      e.client,
      e.status,
      e.number ?? null,
      e.sentAt ?? null,
      e.respondedAt ?? null,
      e.responderName ?? '',
      e.responseSource ?? null,
      e.responseNote ?? '',
      e.convertedInvoiceId,
      e.currency,
      +e.showHours,
      e.business,
      e.details,
      JSON.stringify(e.design),
      e.amountCents,
      e.revision,
    )
  }

  private insertRecurringSchedule(s: StoredRecurringSchedule, forcePaused = false) {
    this.q(
      `INSERT INTO wb_recurring_schedules (id,client_id,client_name,cadence,anchor_day,next_run_date,
      end_type,end_max_runs,end_date,mode,payment_terms_mode,payment_terms_days,active,attempt_count,
      retry_at_ms,last_error,currency,show_hours,business_name_override,business_override,
      details_override,bill_to_override,template,revision)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      s.id,
      s.clientId,
      s.client,
      s.cadence,
      s.anchorDay,
      s.nextRunDate,
      s.endCondition.type,
      s.endCondition.type === 'after_count' ? s.endCondition.maxRuns : null,
      s.endCondition.type === 'on_date' ? s.endCondition.endDate : null,
      s.mode,
      s.paymentTerms.type,
      s.paymentTerms.type === 'days' ? s.paymentTerms.days : null,
      forcePaused ? 0 : +s.active,
      0,
      null,
      '',
      s.currency,
      +s.showHours,
      s.businessNameOverride,
      s.businessOverride,
      s.detailsOverride,
      s.billToOverride,
      JSON.stringify(s.template),
      s.revision,
    )
  }

  private insertRecurringRun(r: RecurringRun) {
    this.q(
      `INSERT INTO wb_recurring_runs (schedule_id,run_date,invoice_id,executed_at) VALUES (?,?,?,?)`,
      r.scheduleId,
      r.runDate,
      r.invoiceId,
      r.executedAt,
    )
  }

  private checkAssignment({ clientId, projectId, serviceId }: TimeEntry | ActiveTimer) {
    if (clientId) required(this.clients(clientId)[0], 'Client')
    if (projectId && required(this.projects(projectId)[0], 'Project').clientId !== clientId)
      throw new InputError('Project does not belong to this client')
    if (serviceId) return required(this.services(serviceId)[0], 'Service')
  }

  private apply(a: Action, minted?: Minted): Outcome {
    switch (a.op) {
      case 'addClient':
      case 'editClient': {
        const previous = a.op === 'editClient' ? required(this.clients(a.id)[0], 'Client') : undefined
        const c: Omit<Client, 'activePortalLink'> =
          a.op === 'addClient'
            ? {
                id: newId(),
                email: '',
                billingAddress: '',
                paymentTermsDays: null,
                currency: this.billing().defaultCurrency,
                rateCents: 0,
                archived: false,
                ...a,
              }
            : { ...previous!, ...a }
        this.saveClient(c)
        if (previous && !previous.archived && c.archived) {
          this.q(
            `UPDATE wb_recurring_schedules
             SET active=0, retry_at_ms=NULL, attempt_count=0, revision=revision+1
             WHERE client_id=? AND active=1`,
            c.id,
          )
        }
        return { id: c.id }
      }
      case 'clientPortalLink':
      case 'clientPortalRevoke': {
        required(this.clients(a.id)[0], 'Client')
        const now = new Date().toISOString()
        this.q('UPDATE wb_client_links SET revoked_at=? WHERE client_id=? AND revoked_at IS NULL', now, a.id)
        if (a.op === 'clientPortalLink') {
          this.q(
            'INSERT INTO wb_client_links (id, client_id, digest, created_at) VALUES (?,?,?,?)',
            newId(),
            a.id,
            minted!.digest,
            now,
          )
          return { id: a.id, token: minted!.token }
        }
        return { id: a.id }
      }
      case 'addProject':
      case 'editProject': {
        const current = a.op === 'editProject' ? required(this.projects(a.id)[0], 'Project') : undefined
        const p: Project =
          a.op === 'addProject'
            ? {
                id: newId(),
                billingMethod: 'client_rate',
                rateCents: 0,
                budgetType: 'none',
                budgetValue: 0,
                archived: false,
                ...a,
              }
            : { ...current!, ...a }
        if (
          current &&
          a.budgetType !== undefined &&
          a.budgetType !== 'none' &&
          a.budgetType !== current.budgetType &&
          a.budgetValue === undefined
        )
          throw new InputError('Provide a budget value when changing the budget type')
        if (p.budgetType === 'none' && a.budgetValue === undefined) p.budgetValue = 0
        checkProjectBudget(p)
        required(this.clients(p.clientId)[0], 'Client')
        if (
          current &&
          current.clientId !== p.clientId &&
          (this.one('SELECT 1 FROM wb_time_entries WHERE project_id=? LIMIT 1', p.id) ||
            this.one('SELECT 1 FROM wb_expenses WHERE project_id=? LIMIT 1', p.id) ||
            this.setting<ActiveTimer | null>('timer', null)?.projectId === p.id)
        )
          throw new InputError('Cannot move a project with tracked time or expenses to another client')
        if (
          this.one(
            'SELECT 1 FROM wb_projects WHERE client_id=? AND name=? AND id<>?',
            p.clientId,
            p.name,
            p.id,
          )
        )
          throw new InputError('Project name already exists for this client')
        this.saveProject(p)
        return { id: p.id }
      }
      case 'addService':
      case 'editService': {
        const s: Service =
          a.op === 'addService'
            ? { id: newId(), rateCents: 0, billable: true, archived: false, ...a }
            : { ...required(this.services(a.id)[0], 'Service'), ...a }
        this.saveService(s)
        return { id: s.id }
      }
      case 'updateBilling': {
        const prev = this.billing()
        const { reminders: remPatch, ...restPatch } = a.billing
        const nextEnabled = remPatch?.enabled ?? prev.reminders.enabled
        const nextDays =
          remPatch?.daysAfterDue !== undefined ? [...remPatch.daysAfterDue] : [...prev.reminders.daysAfterDue]
        const daysChanged =
          nextDays.length !== prev.reminders.daysAfterDue.length ||
          nextDays.some((step, i) => step !== prev.reminders.daysAfterDue[i])
        const resetActiveFrom =
          nextEnabled && (!prev.reminders.enabled || !prev.reminders.activeFrom || daysChanged)
        const nextReminders = {
          ...prev.reminders,
          daysAfterDue: nextDays,
          ...(remPatch?.sendHourLocal !== undefined ? { sendHourLocal: remPatch.sendHourLocal } : {}),
          enabled: nextEnabled,
          activeFrom: nextEnabled
            ? resetActiveFrom
              ? this.today(Date.now())
              : prev.reminders.activeFrom
            : '',
        }
        const nextBilling: BillingProfile = {
          ...prev,
          ...restPatch,
          reminders: nextReminders,
        }
        this.setSetting('billing', nextBilling)
        const health = this.emailHealth()
        if (health.configError) {
          const { configError: _cleared, ...restHealth } = health
          this.setEmailHealth(restHealth)
        }
        return { id: 'billing' }
      }
      case 'setTimer':
        if (a.timer) this.checkAssignment(a.timer)
        this.setSetting('timer', a.timer)
        return { id: 'timer' }
      case 'logTime': {
        const e: TimeEntry = {
          id: newId(),
          revision: 1,
          invoiceId: null,
          clientId: null,
          projectId: null,
          serviceId: null,
          note: '',
          billable: true,
          ...a.entry,
        }
        const service = this.checkAssignment(e)
        e.billable = a.entry.billable ?? service?.billable ?? true
        this.saveEntry(e)
        return { id: e.id }
      }
      case 'updateTime':
      case 'setTimeMinutes':
      case 'removeTime': {
        const e = required(this.entries('WHERE e.id=?', a.id)[0], 'Entry')
        checkRevision(e, a.expectedRevision)
        unclaimed(e)
        if (a.op === 'removeTime') this.q('DELETE FROM wb_time_entries WHERE id=?', a.id)
        else {
          const updated = {
            ...e,
            ...(a.op === 'updateTime' ? a.entry : { minutes: a.minutes }),
            revision: e.revision + 1,
          }
          this.checkAssignment(updated)
          this.saveEntry(updated)
        }
        return { id: a.id }
      }
      case 'copyWeek': {
        const offset = daysBetweenIso(a.from, a.to)
        if (!offset || offset % 7)
          throw new InputError('Choose a different week starting on the same weekday')
        const end = addDaysIso(a.from, 6)
        const entries = this.entries('WHERE e.date BETWEEN ? AND ?', a.from, end)
        for (const entry of entries) {
          const date = addDaysIso(entry.date, offset)
          this.saveEntry({
            ...entry,
            id: newId(),
            date,
            revision: 1,
            invoiceId: null,
            minutes: a.copyMinutes ? entry.minutes : null,
          })
        }
        return { id: a.to }
      }
      case 'logExpense': {
        const input = a.expense
        const clientId = input.clientId ?? null
        const client = clientId ? required(this.clients(clientId)[0], 'Client') : null
        const pricing = resolveExpensePricing(
          input.kind === 'amount'
            ? { kind: 'amount', amountCents: input.amountCents, taxCents: input.taxCents }
            : { kind: 'mileage', mileage: input.mileage },
        )
        const category = normalizeCategory(input.category, this.existingExpenseCategories())
        const expense: Expense = {
          id: newId(),
          revision: 1,
          date: input.date,
          vendor: input.vendor.trim(),
          category,
          description: input.description ?? '',
          amountCents: pricing.amountCents,
          taxCents: pricing.taxCents,
          currency: input.currency ?? client?.currency ?? this.billing().defaultCurrency,
          clientId,
          projectId: input.projectId ?? null,
          billable: input.billable ?? false,
          invoiceId: null,
          mileage: pricing.mileage,
          receiptRef: input.receiptRef ?? '',
        }
        validateExpenseInvariants(expense, {
          hasClient: (cid) => this.clients(cid).length > 0,
          projectClientId: (pid) => this.projects(pid)[0]?.clientId,
        })
        this.saveExpense(expense)
        return { id: expense.id }
      }
      case 'updateExpense': {
        const existing = required(this.expenses('WHERE e.id=?', a.id)[0], 'Expense')
        checkRevision(existing, a.expectedRevision)
        const patch = a.expense
        const pricing = patch.pricing
          ? resolveExpensePricing(patch.pricing)
          : {
              amountCents: existing.amountCents,
              taxCents: existing.taxCents,
              mileage: existing.mileage,
            }
        const category =
          patch.category !== undefined
            ? normalizeCategory(patch.category, this.existingExpenseCategories(a.id))
            : existing.category
        const updated: Expense = {
          ...existing,
          date: patch.date ?? existing.date,
          vendor: patch.vendor !== undefined ? patch.vendor.trim() : existing.vendor,
          category,
          description: patch.description ?? existing.description,
          amountCents: pricing.amountCents,
          taxCents: pricing.taxCents,
          currency: patch.currency ?? existing.currency,
          clientId: patch.clientId !== undefined ? patch.clientId : existing.clientId,
          projectId: patch.projectId !== undefined ? patch.projectId : existing.projectId,
          billable: patch.billable ?? existing.billable,
          mileage: pricing.mileage,
          receiptRef: patch.receiptRef ?? existing.receiptRef,
          revision: existing.revision + 1,
        }
        if (existing.invoiceId !== null) {
          const billingChanged =
            updated.amountCents !== existing.amountCents ||
            updated.taxCents !== existing.taxCents ||
            !sameMileage(updated.mileage, existing.mileage) ||
            updated.currency !== existing.currency ||
            updated.clientId !== existing.clientId ||
            updated.projectId !== existing.projectId ||
            updated.billable !== existing.billable
          if (billingChanged) {
            throw new InputError(
              `Cannot change billing fields on an expense billed by invoice ${existing.invoiceId}`,
            )
          }
        }
        validateExpenseInvariants(updated, {
          hasClient: (cid) => this.clients(cid).length > 0,
          projectClientId: (pid) => this.projects(pid)[0]?.clientId,
        })
        this.saveExpense(updated)
        return { id: a.id }
      }
      case 'removeExpense': {
        const existing = required(this.expenses('WHERE e.id=?', a.id)[0], 'Expense')
        checkRevision(existing, a.expectedRevision)
        if (existing.invoiceId !== null)
          throw new InputError(`Expense is billed by invoice ${existing.invoiceId}`)
        this.q('DELETE FROM wb_expenses WHERE id=?', a.id)
        return { id: a.id }
      }
      case 'draftInvoice':
        return this.draft(a)
      case 'draftEstimate':
      case 'editEstimate':
      case 'sendEstimate':
      case 'reopenEstimate':
      case 'recordEstimateResponse':
      case 'estimateLink':
      case 'estimateRevoke':
      case 'convertEstimateToInvoice':
      case 'deleteEstimate':
        return this.changeEstimate(a, minted)
      case 'createRecurring':
      case 'updateRecurring':
      case 'setRecurringActive':
      case 'runRecurringNow':
      case 'deleteRecurring':
        return this.changeRecurring(a)
      default:
        return this.changeInvoice(a, minted)
    }
  }

  private draft(a: Extract<Action, { op: 'draftInvoice' }>): Outcome {
    const billing = this.billing()
    const client = a.clientId ? required(this.clients(a.clientId)[0], 'Client') : null
    const entryIds = a.entryIds ?? []
    const expenseIds = a.expenseIds ?? []
    const currency = a.currency ?? client?.currency ?? billing.defaultCurrency
    const initial = buildInitialDesign({ client, billing, today: this.today(Date.now()) })
    const projects = entryIds.length || expenseIds.length ? this.projects() : []
    const generatedLines: InvoiceDesign['lineItems'] = []
    if (entryIds.length) {
      const selected = this.entries(
        'WHERE e.id IN (SELECT value FROM json_each(?))',
        JSON.stringify(entryIds),
      )
      const byId = new Map(selected.map((e) => [e.id, e]))
      const entries = entryIds.map((id) => {
        const entry = required(byId.get(id), 'Entry')
        unclaimed(entry)
        if (entry.clientId !== a.clientId) throw new InputError('Entry belongs to another client')
        if (!entry.minutes || !entry.billable)
          throw new InputError('Only billable entries with positive minutes can be invoiced')
        return entry
      })
      if (!a.design?.lineItems) {
        // Claims are the only persisted source of entry IDs, independent of later line edits.
        generatedLines.push(
          ...buildTimeInvoiceLines(a.format ?? 'grouped', entries, {
            clients: client ? [client] : [],
            projects,
            services: this.services(),
            billing,
            explicitRateCents: a.explicitRateCents,
          }).map(({ entryIds: _entryIds, ...line }) => line),
        )
      }
    }
    if (expenseIds.length) {
      const selected = this.expenses(
        'WHERE e.id IN (SELECT value FROM json_each(?))',
        JSON.stringify(expenseIds),
      )
      const byId = new Map(selected.map((e) => [e.id, e]))
      const claimedExpenses = expenseIds.map((id) => {
        const expense = validateExpenseClaim(
          byId.get(id),
          { clientId: a.clientId, currency },
          byId.get(id)?.invoiceId ?? null,
        )
        if (a.expenseRevisions?.[id] !== undefined) checkRevision(expense, a.expenseRevisions[id])
        return expense
      })
      if (!a.design?.lineItems) {
        generatedLines.push(
          ...buildExpenseInvoiceLines(claimedExpenses, {
            projects,
            lineStartIndex: generatedLines.length,
          }),
        )
      }
    }
    if (generatedLines.length && !a.design?.lineItems) {
      initial.lineItems = generatedLines
    }
    const design = parse(designSchema, { ...initial, ...a.design }, 'invoice design')
    validateInvoiceExpenseLines(design.lineItems, expenseIds)
    const paymentLinkMode: PaymentLinkMode = a.paymentLinkMode ?? 'inherit'
    const paymentUrl = validatePaymentLinkPair(paymentLinkMode, a.paymentUrl ?? '')
    const id = newId()
    this.insertInvoice({
      id,
      revision: 1,
      clientId: a.clientId,
      client: a.client ?? client?.name ?? design.billTo.split('\n')[0].slice(0, 200),
      status: 'draft',
      paymentLinkMode,
      paymentUrl,
      remindersPaused: false,
      consumedReminders: [],
      currency,
      showHours: a.showHours ?? true,
      business: a.business ?? billing.businessDetails,
      details: a.details ?? billing.defaultDetails,
      design,
      amountCents: checkedAmount(design),
      entryIds,
      expenseIds,
      payments: [],
    })
    return { id }
  }

  private invoiceNumber(custom: string) {
    const used = (number: string) => this.one('SELECT 1 FROM wb_invoices WHERE number=?', number)
    const chosen = custom.trim()
    if (chosen) {
      if (used(chosen)) throw new InputError('Invoice number already in use')
      return chosen
    }
    const { invoicePrefix } = this.billing()
    let seq = this.meta('invoiceSeq')
    let number: string
    do {
      seq++
      if (!Number.isSafeInteger(seq)) throw new InputError('Invoice sequence exhausted')
      number = invoicePrefix + String(seq).padStart(4, '0')
    } while (used(number))
    this.setMeta('invoiceSeq', seq)
    return number
  }

  private estimateNumber(custom: string) {
    const used = (number: string) => this.one('SELECT 1 FROM wb_estimates WHERE number=?', number)
    const { estimatePrefix } = this.billing()
    const chosen = custom.trim()
    if (chosen) {
      if (used(chosen)) throw new InputError('Estimate number already in use')
      const numeric = prefixedSeqValue(chosen, estimatePrefix)
      if (numeric !== null && numeric > this.meta('estimateSeq')) this.setMeta('estimateSeq', numeric)
      return chosen
    }
    let seq = this.meta('estimateSeq')
    let number: string
    do {
      seq++
      if (!Number.isSafeInteger(seq)) throw new InputError('Estimate sequence exhausted')
      number = estimatePrefix + String(seq).padStart(4, '0')
    } while (used(number))
    this.setMeta('estimateSeq', seq)
    return number
  }

  private changeEstimate(a: EstimateChange, minted?: Minted): Outcome {
    const now = new Date().toISOString()
    const today = this.today(now)
    if (a.op === 'draftEstimate') {
      const billing = this.billing()
      const client = a.clientId ? required(this.clients(a.clientId)[0], 'Client') : null
      const initial = buildInitialEstimateDesign({ client, billing, today })
      const design = parse(estimateDesignSchema, { ...initial, ...a.design }, 'estimate design')
      const id = newId()
      this.insertEstimate({
        id,
        revision: 1,
        clientId: a.clientId,
        client: a.client ?? client?.name ?? design.billTo.split('\n')[0].slice(0, 200),
        status: 'draft',
        convertedInvoiceId: null,
        currency: a.currency ?? client?.currency ?? billing.defaultCurrency,
        showHours: a.showHours ?? true,
        business: a.business ?? billing.businessDetails,
        details: a.details ?? '',
        design,
        amountCents: checkedAmount(design),
      })
      return { id }
    }

    const { id } = a
    const estimate = toEstimate(
      required(this.one<EstimateRow>(estimateQuery + ' WHERE e.id=?', id), 'Estimate'),
    )

    if (a.op === 'estimateRevoke') {
      if (estimate.status === 'draft') throw new InputError('Only a sent estimate has a share link')
      this.q('UPDATE wb_estimate_links SET revoked_at=? WHERE estimate_id=? AND revoked_at IS NULL', now, id)
      this.q('UPDATE wb_estimates SET revision=revision+1 WHERE id=?', id)
      return { id }
    }

    if (estimate.convertedInvoiceId !== null) {
      throw new InputError('Converted estimates are locked and cannot be modified')
    }

    switch (a.op) {
      case 'deleteEstimate': {
        checkRevision(estimate, a.expectedRevision)
        if (estimate.status !== 'draft' || estimate.number)
          throw new InputError('Only draft estimates that have never been numbered can be deleted')
        this.q('DELETE FROM wb_email_deliveries WHERE document_kind=? AND document_id=?', 'estimate', id)
        this.q('DELETE FROM wb_estimates WHERE id=?', id)
        return { id }
      }
      case 'editEstimate': {
        if (estimate.status === 'accepted') throw new InputError('Accepted estimates cannot be edited')
        checkRevision(estimate, a.expectedRevision)
        const mergedEstimate = { ...estimate.design, ...a.design }
        const estSchema =
          estimate.design.lineItems.length > MAX_INVOICE_LINE_ITEMS &&
          mergedEstimate.lineItems.length <= estimate.design.lineItems.length
            ? storedEstimateDesignSchema
            : estimateDesignSchema
        const design = parse(estSchema, mergedEstimate, 'estimate design')
        let number = estimate.number ?? null
        if (estimate.status !== 'draft') {
          design.issueDate ||= estimate.sentAt ? this.today(estimate.sentAt) : today
          const requested = design.customNumber.trim()
          if (requested && requested !== estimate.number) {
            if (this.one('SELECT 1 FROM wb_estimates WHERE number=? AND id<>?', requested, id))
              throw new InputError('Estimate number already in use')
            number = requested
            const numeric = prefixedSeqValue(requested, this.billing().estimatePrefix)
            if (numeric !== null && numeric > this.meta('estimateSeq')) this.setMeta('estimateSeq', numeric)
          }
        }
        this.q(
          `UPDATE wb_estimates
           SET client_name=?,number=?,currency=?,show_hours=?,business=?,details=?,design=?,amount_cents=?,revision=revision+1
           WHERE id=?`,
          a.client ?? estimate.client,
          number,
          a.currency ?? estimate.currency,
          +(a.showHours ?? estimate.showHours),
          a.business ?? estimate.business,
          a.details ?? estimate.details,
          JSON.stringify(design),
          checkedAmount(design),
          id,
        )
        return { id }
      }
      case 'sendEstimate': {
        checkRevision(estimate, a.expectedRevision)
        if (
          estimate.status !== 'draft' &&
          estimate.status !== 'changes_requested' &&
          estimate.status !== 'declined'
        ) {
          throw new InputError('Only draft, changes-requested, or declined estimates can be sent')
        }
        const design = { ...estimate.design }
        if (design.dueDate && design.dueDate < today) {
          throw new InputError('Update the expiry date before sending an expired estimate')
        }
        design.issueDate ||= today
        const number =
          estimate.status === 'draft' ? this.estimateNumber(design.customNumber) : estimate.number!
        this.q(
          `UPDATE wb_estimates
           SET status='sent',number=?,sent_at=?,responded_at=NULL,responder_name='',response_source=NULL,
           response_note='',design=?,revision=revision+1
           WHERE id=?`,
          number,
          now,
          JSON.stringify(design),
          id,
        )
        return { id }
      }
      case 'reopenEstimate': {
        checkRevision(estimate, a.expectedRevision)
        if (estimate.status !== 'accepted') throw new InputError('Only accepted estimates can be reopened')
        this.q(
          `UPDATE wb_estimates
           SET status='sent',responded_at=NULL,responder_name='',response_source=NULL,response_note='',revision=revision+1
           WHERE id=?`,
          id,
        )
        return { id }
      }
      case 'recordEstimateResponse': {
        const action =
          a.status === 'accepted'
            ? 'accept'
            : a.status === 'changes_requested'
              ? 'request_changes'
              : 'decline'
        const res = this.respondToEstimateInTx(
          id,
          {
            revision: a.expectedRevision,
            action,
            source: 'owner',
            signerName: a.responderName,
            note: a.responseNote,
            now,
          },
          false,
        )
        if (res.status !== 200) throw new InputError(res.error)
        return { id }
      }
      case 'estimateLink': {
        if (estimate.status === 'changes_requested' || estimate.status === 'declined') {
          throw new InputError('Resend the estimate before creating a share link')
        }
        if (estimate.status === 'draft') {
          const design = { ...estimate.design }
          if (design.dueDate && design.dueDate < today) {
            throw new InputError('Update the expiry date before sharing an expired estimate')
          }
          design.issueDate ||= today
          const number = this.estimateNumber(design.customNumber)
          this.q(
            `UPDATE wb_estimates SET status='sent',number=?,sent_at=?,design=? WHERE id=?`,
            number,
            now,
            JSON.stringify(design),
            id,
          )
        }
        this.q(
          'UPDATE wb_estimate_links SET revoked_at=? WHERE estimate_id=? AND revoked_at IS NULL',
          now,
          id,
        )
        this.q(
          'INSERT INTO wb_estimate_links (id,estimate_id,digest,created_at) VALUES (?,?,?,?)',
          newId(),
          id,
          minted!.digest,
          now,
        )
        this.q('UPDATE wb_estimates SET revision=revision+1 WHERE id=?', id)
        return { id, token: minted!.token }
      }
      case 'convertEstimateToInvoice': {
        checkRevision(estimate, a.expectedRevision)
        if (estimate.status !== 'accepted' && estimate.status !== 'sent') {
          throw new InputError('Only sent or accepted estimates can be converted to an invoice')
        }
        const billing = this.billing()
        const client = estimate.clientId ? (this.clients(estimate.clientId)[0] ?? null) : null
        const hasEstimateDetails = estimate.details.trim().length > 0
        const rawDesign = buildInvoiceFromEstimateDesign(estimate.design, {
          client,
          billing,
          today,
          newLineId: newId,
        })
        if (hasEstimateDetails) rawDesign.detailsLabel = estimate.design.detailsLabel
        const design = parse(designSchema, rawDesign, 'invoice design')
        const invoiceId = newId()
        this.insertInvoice({
          id: invoiceId,
          revision: 1,
          clientId: estimate.clientId,
          client: estimate.client,
          status: 'draft',
          paymentLinkMode: 'inherit',
          paymentUrl: '',
          remindersPaused: false,
          consumedReminders: [],
          currency: estimate.currency,
          showHours: estimate.showHours,
          business: estimate.business,
          details: hasEstimateDetails ? estimate.details : billing.defaultDetails,
          design,
          amountCents: checkedAmount(design),
          entryIds: [],
          expenseIds: [],
          payments: [],
        })
        if (estimate.status === 'sent') {
          this.q(
            `UPDATE wb_estimates
             SET status='accepted',responded_at=?,responder_name='',response_source='owner',
             response_note='',converted_invoice_id=?,revision=revision+1
             WHERE id=?`,
            now,
            invoiceId,
            id,
          )
        } else {
          this.q(
            `UPDATE wb_estimates SET converted_invoice_id=?,revision=revision+1 WHERE id=?`,
            invoiceId,
            id,
          )
        }
        return { id: invoiceId }
      }
    }
  }

  private changeRecurring(a: RecurringChange): Outcome {
    const nowMs = Date.now()
    const today = this.today(nowMs)
    if (a.op === 'createRecurring') {
      const billing = this.billing()
      const client = a.clientId ? required(this.clients(a.clientId)[0], 'Client') : null
      const cadence: RecurringCadence = a.cadence ?? 'monthly'
      const nextRunDate = a.nextRunDate ?? today
      if (nextRunDate < today) throw new InputError('Next run date cannot be in the past')
      const endCondition: RecurringEndCondition = a.endCondition ?? { type: 'never' }
      if (endCondition.type === 'on_date' && endCondition.endDate < nextRunDate) {
        throw new InputError('End date must be on or after the next run date')
      }
      const mode: RecurringMode = a.mode ?? 'auto_draft'
      const paymentTerms: RecurringPaymentTerms = a.paymentTerms ?? { type: 'default' }
      const initial = buildInitialRecurringTemplate({ client, billing, today })
      const template = parse(recurringTemplateSchema, { ...initial, ...a.template }, 'recurring template')
      checkedAmount(template)
      const id = newId()
      const anchorDay = cadenceUsesAnchorDay(cadence) ? dayOfIsoDate(nextRunDate) : null
      this.insertRecurringSchedule({
        id,
        revision: 1,
        clientId: a.clientId,
        client: a.client ?? client?.name ?? template.billTo.split('\n')[0].slice(0, 200),
        cadence,
        anchorDay,
        nextRunDate,
        endCondition,
        mode,
        paymentTerms,
        active: false,
        currency: a.currency ?? client?.currency ?? billing.defaultCurrency,
        showHours: a.showHours ?? true,
        businessNameOverride: a.businessNameOverride ?? null,
        businessOverride: a.businessOverride ?? null,
        detailsOverride: a.detailsOverride ?? null,
        billToOverride: a.billToOverride ?? null,
        template,
      })
      return { id }
    }

    const { id } = a
    const row = required(this.one<RecurringRow>(recurringQuery + ' WHERE s.id=?', id), 'Recurring schedule')
    const runs = this.recurringRuns(id)
    const schedule = toRecurringSchedule(row, runs)

    if (a.op === 'deleteRecurring') {
      checkRevision(schedule, a.expectedRevision)
      this.q('DELETE FROM wb_recurring_schedules WHERE id=?', id)
      return { id }
    }

    if (a.op === 'runRecurringNow') {
      checkRevision(schedule, a.expectedRevision)
      if (schedule.clientId) {
        const client = this.clients(schedule.clientId)[0]
        if (client?.archived) throw new InputError('Cannot run a recurring schedule for an archived client')
      }
      if (schedule.mode === 'auto_issue' && !hasAutoIssueContent(schedule.template)) {
        throw new InputError(
          'Add at least one line item with a title, description, or amount before running an auto-issue schedule',
        )
      }
      const result = this.executeOccurrenceInTx(id, nowMs, { bumpMeta: false })
      if (!result.invoiceId) throw new InputError('Schedule has already completed all occurrences')
      return { id: result.invoiceId }
    }

    if (a.op === 'setRecurringActive') {
      checkRevision(schedule, a.expectedRevision)
      if (!a.active) {
        this.q(
          `UPDATE wb_recurring_schedules
           SET active=0, retry_at_ms=NULL, attempt_count=0, revision=revision+1
           WHERE id=?`,
          id,
        )
        return { id }
      }
      if (schedule.clientId) {
        const client = this.clients(schedule.clientId)[0]
        if (client?.archived)
          throw new InputError('Cannot activate a recurring schedule for an archived client')
      }
      if (schedule.mode === 'auto_issue' && !hasAutoIssueContent(schedule.template)) {
        throw new InputError(
          'Add at least one line item with a title, description, or amount before activating an auto-issue schedule',
        )
      }
      let effectiveNext = a.nextRunDate ?? schedule.nextRunDate
      if (schedule.lastRunDate && effectiveNext <= schedule.lastRunDate) {
        throw new InputError(`Next run date must be after the last run date (${schedule.lastRunDate})`)
      }
      const nextChanged = a.nextRunDate !== undefined && a.nextRunDate !== schedule.nextRunDate
      const anchorDay = cadenceUsesAnchorDay(schedule.cadence)
        ? nextChanged
          ? dayOfIsoDate(effectiveNext)
          : (schedule.anchorDay ?? dayOfIsoDate(effectiveNext))
        : null
      if (
        schedule.endCondition.type === 'after_count' &&
        schedule.runCount >= schedule.endCondition.maxRuns
      ) {
        throw new InputError('Schedule has already completed all occurrences')
      }
      if (schedule.endCondition.type === 'on_date' && effectiveNext > schedule.endCondition.endDate) {
        throw new InputError('Schedule end date has already passed')
      }
      if (effectiveNext < today) {
        if (!a.missed) {
          throw new InputError(
            'Schedule has missed run dates. Specify missed as "skip" or "run", or choose a next run date of today or later.',
          )
        }
        if (a.missed === 'skip') {
          while (effectiveNext < today) {
            effectiveNext = nextRecurringDate(effectiveNext, schedule.cadence, anchorDay)
          }
          if (schedule.endCondition.type === 'on_date' && effectiveNext > schedule.endCondition.endDate) {
            throw new InputError('Schedule end date has already passed')
          }
        }
      }
      this.q(
        `UPDATE wb_recurring_schedules
         SET active=1, next_run_date=?, anchor_day=?, retry_at_ms=NULL, attempt_count=0, last_error='', revision=revision+1
         WHERE id=?`,
        effectiveNext,
        anchorDay,
        id,
      )
      return { id }
    }

    // updateRecurring
    checkRevision(schedule, a.expectedRevision)
    const cadence = a.cadence ?? schedule.cadence
    const nextRunDate = a.nextRunDate ?? schedule.nextRunDate
    const nextChanged = a.nextRunDate !== undefined && a.nextRunDate !== schedule.nextRunDate
    if (nextChanged && nextRunDate < today) {
      throw new InputError('Next run date cannot be in the past')
    }
    if (schedule.lastRunDate && nextRunDate <= schedule.lastRunDate) {
      throw new InputError(`Next run date must be after the last run date (${schedule.lastRunDate})`)
    }
    const endCondition = a.endCondition ?? schedule.endCondition
    if (endCondition.type === 'on_date' && endCondition.endDate < nextRunDate) {
      throw new InputError('End date must be on or after the next run date')
    }
    if (schedule.active && endCondition.type === 'after_count' && endCondition.maxRuns <= schedule.runCount) {
      throw new InputError('Total occurrences must exceed runs already completed')
    }
    const anchorDay = cadenceUsesAnchorDay(cadence)
      ? nextChanged || schedule.anchorDay === null
        ? dayOfIsoDate(nextRunDate)
        : schedule.anchorDay
      : null
    const mode = a.mode ?? schedule.mode
    const paymentTerms = a.paymentTerms ?? schedule.paymentTerms
    const mergedTemplate = { ...schedule.template, ...a.template }
    const tplSchema =
      schedule.template.lineItems.length > MAX_INVOICE_LINE_ITEMS &&
      mergedTemplate.lineItems.length <= schedule.template.lineItems.length
        ? storedRecurringTemplateSchema
        : recurringTemplateSchema
    const template = parse(tplSchema, mergedTemplate, 'recurring template')
    checkedAmount(template)
    if (schedule.active && mode === 'auto_issue' && !hasAutoIssueContent(template)) {
      throw new InputError(
        'Active auto-issue schedules require at least one line item with a title, description, or amount',
      )
    }
    const client = a.client ?? schedule.client
    const currency = a.currency ?? schedule.currency
    const showHours = a.showHours ?? schedule.showHours
    const businessNameOverride =
      a.businessNameOverride !== undefined ? a.businessNameOverride : schedule.businessNameOverride
    const businessOverride = a.businessOverride !== undefined ? a.businessOverride : schedule.businessOverride
    const detailsOverride = a.detailsOverride !== undefined ? a.detailsOverride : schedule.detailsOverride
    const billToOverride = a.billToOverride !== undefined ? a.billToOverride : schedule.billToOverride

    this.q(
      `UPDATE wb_recurring_schedules
       SET client_name=?, cadence=?, anchor_day=?, next_run_date=?, end_type=?, end_max_runs=?, end_date=?,
       mode=?, payment_terms_mode=?, payment_terms_days=?, retry_at_ms=NULL, attempt_count=0, last_error='',
       currency=?, show_hours=?,
       business_name_override=?, business_override=?, details_override=?, bill_to_override=?,
       template=?, revision=revision+1
       WHERE id=?`,
      client,
      cadence,
      anchorDay,
      nextRunDate,
      endCondition.type,
      endCondition.type === 'after_count' ? endCondition.maxRuns : null,
      endCondition.type === 'on_date' ? endCondition.endDate : null,
      mode,
      paymentTerms.type,
      paymentTerms.type === 'days' ? paymentTerms.days : null,
      currency,
      +showHours,
      businessNameOverride,
      businessOverride,
      detailsOverride,
      billToOverride,
      JSON.stringify(template),
      id,
    )
    return { id }
  }

  private executeOccurrenceInTx(
    scheduleId: string,
    nowMs: number,
    options: { bumpMeta: boolean },
  ): { invoiceId: string | null; alreadyRan: boolean; exhausted: boolean } {
    const row = required(
      this.one<RecurringRow>(recurringQuery + ' WHERE s.id=?', scheduleId),
      'Recurring schedule',
    )
    const runs = this.recurringRuns(scheduleId)
    const schedule = toRecurringSchedule(row, runs)
    const runDate = schedule.nextRunDate
    const nowIso = new Date(nowMs).toISOString()

    // If (scheduleId, runDate) already ran, advance without creating a duplicate invoice.
    const existing = this.one<{ invoiceId: string | null }>(
      'SELECT invoice_id AS invoiceId FROM wb_recurring_runs WHERE schedule_id=? AND run_date=?',
      scheduleId,
      runDate,
    )
    if (existing) {
      const nextRun = nextRecurringDate(runDate, schedule.cadence, schedule.anchorDay)
      const exhausted = isScheduleExhausted(schedule.endCondition, schedule.runCount, nextRun)
      this.q(
        `UPDATE wb_recurring_schedules
         SET next_run_date=?, active=?, attempt_count=0, retry_at_ms=NULL, last_error='', revision=revision+1
         WHERE id=?`,
        nextRun,
        exhausted ? 0 : +schedule.active,
        scheduleId,
      )
      if (options.bumpMeta) this.setMeta('revision', this.meta('revision') + 1)
      return { invoiceId: existing.invoiceId, alreadyRan: true, exhausted }
    }

    // Check end condition BEFORE generating an invoice.
    if (isScheduleExhausted(schedule.endCondition, schedule.runCount, runDate)) {
      this.q(
        `UPDATE wb_recurring_schedules
         SET active=0, attempt_count=0, retry_at_ms=NULL, last_error='', revision=revision+1
         WHERE id=?`,
        scheduleId,
      )
      if (options.bumpMeta) this.setMeta('revision', this.meta('revision') + 1)
      return { invoiceId: null, alreadyRan: false, exhausted: true }
    }

    const billing = this.billing()
    const client = schedule.clientId ? (this.clients(schedule.clientId)[0] ?? null) : null
    const issueDate = this.today(nowMs)
    const dueDate = resolveRecurringDueDate(issueDate, schedule.paymentTerms, client, billing)
    const liveBillTo = client
      ? [client.name, client.billingAddress, client.email].filter(Boolean).join('\n')
      : schedule.template.billTo
    const designSchemaForRun =
      schedule.template.lineItems.length > MAX_INVOICE_LINE_ITEMS ? storedDesignSchema : designSchema
    const design: InvoiceDesign = parse(
      designSchemaForRun,
      {
        ...schedule.template,
        businessName: schedule.businessNameOverride ?? billing.businessName,
        billTo: schedule.billToOverride ?? liveBillTo,
        customNumber: '',
        issueDate,
        dueDate,
        columnLabels: { ...schedule.template.columnLabels },
        discount: { ...schedule.template.discount },
        tax: { ...schedule.template.tax },
        lineItems: schedule.template.lineItems.map((line) => ({ ...line, id: newId() })),
      },
      'invoice design',
    )
    const amountCents = checkedAmount(design)
    const invoiceId = newId()
    const issued = schedule.mode === 'auto_issue'
    const number = issued ? this.invoiceNumber('') : undefined

    this.insertInvoice({
      id: invoiceId,
      revision: 1,
      clientId: schedule.clientId,
      client: client?.name ?? schedule.client,
      status: issued ? 'issued' : 'draft',
      ...(number && { number }),
      ...(issued && { issuedAt: nowIso }),
      paymentLinkMode: 'inherit',
      paymentUrl: '',
      remindersPaused: false,
      consumedReminders: [],
      currency: schedule.currency,
      showHours: schedule.showHours,
      business: schedule.businessOverride ?? billing.businessDetails,
      details: schedule.detailsOverride ?? billing.defaultDetails,
      design,
      amountCents,
      entryIds: [],
      expenseIds: [],
      payments: [],
    })
    this.insertRecurringRun({ scheduleId, runDate, invoiceId, executedAt: nowIso })

    const newRunCount = schedule.runCount + 1
    const nextRun = nextRecurringDate(runDate, schedule.cadence, schedule.anchorDay)
    const exhausted = isScheduleExhausted(schedule.endCondition, newRunCount, nextRun)
    this.q(
      `UPDATE wb_recurring_schedules
       SET next_run_date=?, active=?, attempt_count=0, retry_at_ms=NULL, last_error='', revision=revision+1
       WHERE id=?`,
      nextRun,
      exhausted ? 0 : +schedule.active,
      scheduleId,
    )
    if (options.bumpMeta) this.setMeta('revision', this.meta('revision') + 1)
    return { invoiceId, alreadyRan: false, exhausted }
  }

  private changeInvoice(a: InvoiceChange, minted?: Minted): Outcome {
    const now = new Date().toISOString()
    if (a.op === 'deletePayment') {
      const payment = required(
        this.one<InvoicePayment>(
          `SELECT id, invoice_id AS invoiceId, amount_cents AS amountCents, paid_at AS paidAt, method, note
           FROM wb_invoice_payments WHERE id=?`,
          a.id,
        ),
        'Payment',
      )
      if (a.invoiceId && payment.invoiceId !== a.invoiceId)
        throw new InputError('Payment does not belong to this invoice')
      this.q('DELETE FROM wb_invoice_payments WHERE id=?', payment.id)
      this.q('UPDATE wb_invoices SET revision=revision+1 WHERE id=?', payment.invoiceId)
      return { id: payment.id }
    }
    const id = a.op === 'recordPayment' ? a.invoiceId : a.id
    const invoice = toInvoice(
      required(this.one<InvoiceRow>(invoiceQuery + ' WHERE i.id=?', id), 'Invoice'),
      [],
      [],
      this.payments(id),
    )
    if (a.op === 'discardInvoice') {
      checkRevision(invoice, a.expectedRevision)
      // Bump linked estimate revision before ON DELETE SET NULL clears converted_invoice_id.
      this.q('UPDATE wb_estimates SET revision=revision+1 WHERE converted_invoice_id=?', id)
      this.q('DELETE FROM wb_email_deliveries WHERE document_kind=? AND document_id=?', 'invoice', id)
      // ON DELETE CASCADE releases claimed time and expenses, removes share links, payments, and reminders.
      this.q('DELETE FROM wb_invoices WHERE id=?', id)
      return { id }
    }
    if (a.op === 'duplicateInvoice') {
      const billing = this.billing()
      const client = invoice.clientId ? (this.clients(invoice.clientId)[0] ?? null) : null
      const design = parse(
        designSchema,
        buildDuplicateDesign(invoice.design, { client, billing, today: this.today(now), newLineId: newId }),
        'invoice design',
      )
      const copyId = newId()
      // Always reset custom payment link and remindersPaused on duplicate invoices.
      this.insertInvoice({
        id: copyId,
        revision: 1,
        clientId: invoice.clientId,
        client: invoice.client,
        status: 'draft',
        paymentLinkMode: 'inherit',
        paymentUrl: '',
        remindersPaused: false,
        consumedReminders: [],
        currency: invoice.currency,
        showHours: invoice.showHours,
        business: invoice.business,
        details: invoice.details,
        design,
        amountCents: checkedAmount(design),
        entryIds: [],
        expenseIds: [],
        payments: [],
      })
      return { id: copyId }
    }
    if (a.op === 'editDraft') {
      if (invoice.status !== 'draft' && (invoice.sentAt || invoice.payments.length > 0))
        throw new InputError('Sent or paid invoices cannot be edited')
      checkRevision(invoice, a.expectedRevision)
      const timeClaimCount = this.one<{ n: number }>(
        'SELECT COUNT(*) AS n FROM wb_claims WHERE invoice_id=?',
        id,
      )!.n
      const currentExpenseClaims = this.q<{ expense_id: string }>(
        'SELECT expense_id FROM wb_expense_claims WHERE invoice_id=?',
        id,
      ).map((r) => r.expense_id)
      const nextExpenseIds =
        a.expenseIds !== undefined ? new Set(a.expenseIds) : new Set(currentExpenseClaims)
      if (a.expenseIds !== undefined) {
        const currentSet = new Set(currentExpenseClaims)
        for (const expId of nextExpenseIds) {
          if (!currentSet.has(expId))
            throw new InputError('Cannot add unclaimed expenses while editing an invoice')
        }
      }
      if (
        a.currency !== undefined &&
        a.currency !== invoice.currency &&
        (timeClaimCount > 0 || nextExpenseIds.size > 0)
      ) {
        throw new InputError('Cannot change currency on an invoice with billed time or expenses')
      }
      const mergedDesign = { ...invoice.design, ...a.design }
      if (a.expenseIds !== undefined && a.design?.lineItems === undefined) {
        const keptLines = mergedDesign.lineItems.filter(
          (line) => !line.expenseId || nextExpenseIds.has(line.expenseId),
        )
        mergedDesign.lineItems = keptLines.length
          ? keptLines
          : [{ id: newId(), title: '', description: '', quantity: 1, unit: '', rateCents: 0 }]
      }
      const invSchema =
        invoice.design.lineItems.length > MAX_INVOICE_LINE_ITEMS &&
        mergedDesign.lineItems.length <= invoice.design.lineItems.length
          ? storedDesignSchema
          : designSchema
      const design = parse(invSchema, mergedDesign, 'invoice design')
      validateInvoiceExpenseLines(design.lineItems, nextExpenseIds)
      if (a.expenseIds !== undefined) {
        for (const expId of currentExpenseClaims) {
          if (!nextExpenseIds.has(expId)) {
            this.q('DELETE FROM wb_expense_claims WHERE invoice_id=? AND expense_id=?', id, expId)
          }
        }
      }
      let number = invoice.number ?? null
      if (invoice.status === 'issued') {
        design.issueDate ||= invoice.issuedAt?.slice(0, 10) || this.today(now)
        const requested = design.customNumber.trim()
        if (requested && requested !== invoice.number) {
          if (this.one('SELECT 1 FROM wb_invoices WHERE number=? AND id<>?', requested, id))
            throw new InputError('Invoice number already in use')
          number = requested
        }
      }
      const nextPaymentLinkMode = a.paymentLinkMode ?? invoice.paymentLinkMode
      const rawPaymentUrl =
        a.paymentUrl !== undefined ? a.paymentUrl : nextPaymentLinkMode === 'custom' ? invoice.paymentUrl : ''
      const nextPaymentUrl = validatePaymentLinkPair(nextPaymentLinkMode, rawPaymentUrl)
      this.q(
        `UPDATE wb_invoices
         SET client_name=?,number=?,payment_link_mode=?,payment_url=?,currency=?,show_hours=?,business=?,details=?,design=?,amount_cents=?,revision=revision+1
         WHERE id=?`,
        a.client ?? invoice.client,
        number,
        nextPaymentLinkMode,
        nextPaymentUrl,
        a.currency ?? invoice.currency,
        +(a.showHours ?? invoice.showHours),
        a.business ?? invoice.business,
        a.details ?? invoice.details,
        JSON.stringify(design),
        checkedAmount(design),
        id,
      )
      return { id }
    }
    if (a.op === 'issueInvoice') {
      if (invoice.status !== 'draft') throw new InputError('Only a draft invoice can be issued')
      checkRevision(invoice, a.expectedRevision)
      const { design } = invoice
      design.issueDate ||= this.today(now)
      this.q(
        `UPDATE wb_invoices SET status='issued',number=?,issued_at=?,design=?,revision=revision+1 WHERE id=?`,
        this.invoiceNumber(design.customNumber),
        now,
        JSON.stringify(design),
        id,
      )
      return { id }
    }
    if (invoice.status !== 'issued') throw new InputError('An issued invoice is required')
    switch (a.op) {
      case 'recordPayment': {
        checkRevision(invoice, a.expectedRevision)
        const summary = invoicePaymentSummary(invoice)
        if (summary.state === 'paid') throw new InputError('Invoice is already paid in full')
        const amountCents = a.amountCents ?? summary.balanceDueCents
        if (invoice.amountCents === 0) {
          if (amountCents !== 0) throw new InputError('Payment amount cannot exceed the remaining balance')
        } else {
          if (amountCents <= 0) throw new InputError('Payment amount must be greater than zero')
          if (amountCents > summary.balanceDueCents)
            throw new InputError('Payment amount cannot exceed the remaining balance')
        }
        const paymentId = newId()
        this.q(
          'INSERT INTO wb_invoice_payments (id,invoice_id,amount_cents,paid_at,method,note) VALUES (?,?,?,?,?,?)',
          paymentId,
          id,
          amountCents,
          a.paidAt ?? this.today(now),
          a.method ?? '',
          a.note ?? '',
        )
        this.q('UPDATE wb_invoices SET revision=revision+1 WHERE id=?', id)
        return { id: paymentId }
      }
      case 'invoiceRevoke':
      case 'invoiceLink':
        this.q('UPDATE wb_invoice_links SET revoked_at=? WHERE invoice_id=? AND revoked_at IS NULL', now, id)
        if (a.op === 'invoiceLink')
          this.q(
            'INSERT INTO wb_invoice_links (id,invoice_id,digest,created_at) VALUES (?,?,?,?)',
            newId(),
            id,
            minted!.digest,
            now,
          )
        this.q(
          'UPDATE wb_invoices SET sent_at=coalesce(sent_at,?),revision=revision+1 WHERE id=?',
          a.op === 'invoiceLink' ? now : null,
          id,
        )
        if (a.op === 'invoiceLink') return { id, token: minted!.token }
        break
      case 'setInvoicePaymentLink': {
        if (invoicePaymentSummary(invoice).balanceDueCents <= 0) {
          throw new InputError('Payment links can only be updated on unpaid or partially paid invoices')
        }
        const normalizedUrl = validatePaymentLinkPair(a.paymentLinkMode, a.paymentUrl)
        this.q(
          'UPDATE wb_invoices SET payment_link_mode=?,payment_url=?,revision=revision+1 WHERE id=?',
          a.paymentLinkMode,
          normalizedUrl,
          id,
        )
        break
      }
      case 'setInvoiceRemindersPaused':
        this.q('UPDATE wb_invoices SET reminders_paused=?,revision=revision+1 WHERE id=?', +a.paused, id)
        break
      case 'markSent':
        this.q('UPDATE wb_invoices SET sent_at=coalesce(sent_at,?),revision=revision+1 WHERE id=?', now, id)
        break
    }
    return { id }
  }

  private consumedRemindersByInvoice(): Map<string, ConsumedReminderStep[]> {
    const out = new Map<string, ConsumedReminderStep[]>()
    for (const r of this.q<{
      invoiceId: string
      dueDate: string
      step: number
      status: 'pending' | 'sent' | 'unknown'
    }>(
      `SELECT invoice_id AS invoiceId, due_date AS dueDate, reminder_step AS step, status
       FROM wb_invoice_reminders
       WHERE status IN ('sent','pending','unknown')
       ORDER BY invoice_id, due_date, reminder_step`,
    )) {
      const list = out.get(r.invoiceId) ?? []
      list.push({
        dueDate: r.dueDate,
        step: Number(r.step),
        status: r.status === 'sent' ? 'sent' : 'unknown',
      })
      out.set(r.invoiceId, list)
    }
    return out
  }

  backup(): Backup {
    const state = this.read()
    const recurringRuns = this.recurringRuns()
    const consumedMap = this.consumedRemindersByInvoice()
    return {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      invoiceSeq: this.meta('invoiceSeq'),
      estimateSeq: this.meta('estimateSeq'),
      clients: state.clients.map(({ activePortalLink: _activePortalLink, ...client }) => client),
      projects: state.projects,
      services: state.services,
      entries: state.entries,
      expenses: state.expenses,
      timer: state.timer,
      billing: state.billing,
      revision: state.revision,
      invoices: state.invoices.map(
        ({
          activeLink: _activeLink,
          paidAt: _paidAt,
          paidTotalCents: _paidTotalCents,
          balanceDueCents: _balanceDueCents,
          ...invoice
        }) => ({
          ...invoice,
          consumedReminders: consumedMap.get(invoice.id) ?? [],
        }),
      ),
      estimates: state.estimates.map(({ activeLink: _activeLink, ...estimate }) => estimate),
      recurringSchedules: state.recurringSchedules.map(
        ({
          attemptCount: _attemptCount,
          retryAtMs: _retryAtMs,
          lastError: _lastError,
          runCount: _runCount,
          lastRunDate: _lastRunDate,
          runs: _runs,
          ...schedule
        }) => schedule,
      ),
      recurringRuns,
    }
  }

  restore(data: unknown) {
    const backup = parseBackup(data)
    verifyBackup(backup)
    this.storage.transactionSync(() => {
      for (const table of [
        'wb_clients',
        'wb_client_links',
        'wb_projects',
        'wb_services',
        'wb_time_entries',
        'wb_expenses',
        'wb_expense_claims',
        'wb_invoices',
        'wb_invoice_payments',
        'wb_invoice_reminders',
        'wb_email_deliveries',
        'wb_estimates',
        'wb_recurring_schedules',
        'wb_recurring_runs',
        'wb_receipts',
        'wb_meta',
      ]) {
        if (this.one(`SELECT 1 FROM ${table} LIMIT 1`))
          throw new InputError('Restore requires an empty workspace')
      }
      if (
        this.one(
          `SELECT 1 FROM wb_settings WHERE key NOT IN ('alarm_timezone','email_health','alarm_backoff','recurring_backoff','reminder_backoff') LIMIT 1`,
        )
      )
        throw new InputError('Restore requires an empty workspace')
      for (const c of backup.clients) this.saveClient(c)
      for (const p of backup.projects) this.saveProject(p)
      for (const s of backup.services) this.saveService(s)
      for (const e of backup.entries) this.saveEntry(e)
      for (const exp of backup.expenses) this.saveExpense(exp)
      for (const i of backup.invoices) this.insertInvoice(i)
      for (const est of backup.estimates) this.insertEstimate(est)
      // Always import recurring schedules paused so restoring a backup never triggers unexpected auto-billing.
      for (const sched of backup.recurringSchedules) this.insertRecurringSchedule(sched, true)
      for (const run of backup.recurringRuns) this.insertRecurringRun(run)
      // Always force reminders disabled on restore so restored workspaces never blast clients.
      const safeBilling: BillingProfile = {
        ...backup.billing,
        reminders: {
          ...backup.billing.reminders,
          enabled: false,
        },
      }
      this.setSetting('billing', safeBilling)
      this.setSetting('timer', backup.timer)
      this.setEmailHealth({})
      this.setAlarmBackoff('recurring', { streak: 0, nextAllowedAtMs: 0 })
      this.setAlarmBackoff('reminders', { streak: 0, nextAllowedAtMs: 0 })
      this.setMeta('invoiceSeq', backup.invoiceSeq)
      let estimateSeq = backup.estimateSeq
      for (const est of backup.estimates) {
        if (est.number) {
          const numeric = prefixedSeqValue(est.number, backup.billing.estimatePrefix)
          if (numeric !== null && numeric > estimateSeq) estimateSeq = numeric
        }
      }
      this.setMeta('estimateSeq', estimateSeq)
      this.setMeta('revision', backup.revision)
    })
  }
}

function verifyBackup(b: Backup) {
  function fail(reason: string): never {
    throw new InputError('Invalid backup: ' + reason)
  }
  function unique(values: string[], kind: string) {
    if (new Set(values).size !== values.length) fail('duplicate ' + kind)
  }
  for (const rows of [
    b.clients,
    b.projects,
    b.services,
    b.entries,
    b.expenses,
    b.invoices,
    b.estimates,
    b.recurringSchedules,
  ])
    unique(
      rows.map((r) => r.id),
      'id',
    )
  unique(
    b.invoices.flatMap((i) => i.payments.map((p) => p.id)),
    'payment id',
  )
  unique(
    b.projects.map((p) => p.clientId + '/' + p.name),
    'project name',
  )
  unique(
    b.recurringRuns.map((r) => r.scheduleId + '/' + r.runDate),
    'recurring run',
  )
  const clients = new Set(b.clients.map((c) => c.id))
  const services = new Set(b.services.map((s) => s.id))
  const projects = new Map(b.projects.map((p) => [p.id, p.clientId]))
  const entries = new Map(b.entries.map((e) => [e.id, e]))
  const expenses = new Map(b.expenses.map((e) => [e.id, e]))
  const expenseCtx: ExpenseValidationContext = {
    hasClient: (cid) => clients.has(cid),
    projectClientId: (pid) => projects.get(pid),
  }
  for (const exp of b.expenses) {
    try {
      validateExpenseInvariants(exp, expenseCtx)
    } catch (err) {
      fail(`expense ${exp.id}: ${err instanceof Error ? err.message : 'invalid expense'}`)
    }
  }
  for (const project of b.projects) {
    if (!clients.has(project.clientId)) fail('unknown project client')
    checkProjectBudget(project)
  }
  for (const item of [...b.entries, b.timer]) {
    if (!item) continue
    if (item.clientId && !clients.has(item.clientId)) fail('unknown client')
    if (item.projectId && projects.get(item.projectId) !== item.clientId)
      fail('unknown or mismatched project')
    if (item.serviceId && !services.has(item.serviceId)) fail('unknown service')
  }
  if (b.billing.defaultPaymentUrl && parsePaymentUrl(b.billing.defaultPaymentUrl) === null) {
    fail('invalid default payment URL')
  }
  const invoiceIds = new Set(b.invoices.map((i) => i.id))
  const numbers = new Set<string>()
  const claims = new Map<string, string>()
  const expenseClaims = new Map<string, string>()
  for (const i of b.invoices) {
    if (i.clientId && !clients.has(i.clientId)) fail('unknown invoice client')
    try {
      validatePaymentLinkPair(i.paymentLinkMode, i.paymentUrl)
    } catch (err) {
      fail(`invoice ${i.id}: ${err instanceof Error ? err.message : 'invalid payment link'}`)
    }
    unique(
      i.consumedReminders.map((r) => `${r.dueDate}/${r.step}`),
      'consumed reminder',
    )
    if (i.status === 'draft') {
      if (i.number || i.issuedAt || i.sentAt || i.payments.length > 0 || i.consumedReminders.length > 0)
        fail('unexpected draft status fields')
    } else {
      if (!i.number || !i.issuedAt) fail('missing invoice number or issue date')
      if (numbers.has(i.number)) fail('duplicate invoice number')
      numbers.add(i.number)
    }
    if (checkedAmount(i.design) !== i.amountCents) fail('incorrect invoice amount')
    let paidSum = 0
    for (const payment of i.payments) {
      if (payment.invoiceId !== i.id) fail('mismatched payment invoice')
      if (i.amountCents === 0) {
        if (payment.amountCents !== 0 || i.payments.length > 1) fail('invalid payment amount')
      } else if (payment.amountCents <= 0) {
        fail('invalid payment amount')
      }
      paidSum += payment.amountCents
    }
    if (paidSum > i.amountCents) fail('payments exceed invoice amount')
    for (const id of i.entryIds) {
      if (claims.has(id)) fail('duplicate claim')
      const e = entries.get(id)
      if (!e || e.clientId !== i.clientId || !e.billable || !e.minutes) fail('invalid claimed entry')
      claims.set(id, i.id)
    }
    for (const expId of i.expenseIds) {
      validateExpenseClaim(expenses.get(expId), i, expenseClaims.get(expId) ?? null)
      expenseClaims.set(expId, i.id)
    }
    validateInvoiceExpenseLines(i.design.lineItems, i.expenseIds)
  }
  for (const e of b.entries)
    if ((claims.get(e.id) ?? null) !== e.invoiceId) fail('inconsistent invoice claim')
  for (const e of b.expenses)
    if ((expenseClaims.get(e.id) ?? null) !== e.invoiceId) fail('inconsistent expense claim')

  const estimateNumbers = new Set<string>()
  const convertedInvoices = new Set<string>()
  for (const est of b.estimates) {
    if (est.clientId && !clients.has(est.clientId)) fail('unknown estimate client')
    if (checkedAmount(est.design) !== est.amountCents) fail('incorrect estimate amount')
    if (est.status === 'draft') {
      if (
        est.number ||
        est.sentAt ||
        est.respondedAt ||
        est.responderName ||
        est.responseSource ||
        est.responseNote ||
        est.convertedInvoiceId
      )
        fail('unexpected draft estimate fields')
    } else {
      if (!est.number || !est.sentAt) fail('missing estimate number or sent timestamp')
      if (estimateNumbers.has(est.number)) fail('duplicate estimate number')
      estimateNumbers.add(est.number)
    }
    if (est.convertedInvoiceId !== null) {
      if (!invoiceIds.has(est.convertedInvoiceId)) fail('unknown converted invoice')
      if (convertedInvoices.has(est.convertedInvoiceId)) fail('duplicate converted invoice link')
      if (est.status !== 'accepted') fail('converted estimate must be accepted')
      convertedInvoices.add(est.convertedInvoiceId)
    }
  }

  const scheduleIds = new Set(b.recurringSchedules.map((s) => s.id))
  const maxRunDateBySchedule = new Map<string, string>()
  for (const run of b.recurringRuns) {
    if (!scheduleIds.has(run.scheduleId)) fail('unknown recurring run schedule')
    if (run.invoiceId !== null && !invoiceIds.has(run.invoiceId)) fail('unknown recurring run invoice')
    const prev = maxRunDateBySchedule.get(run.scheduleId)
    if (!prev || run.runDate > prev) maxRunDateBySchedule.set(run.scheduleId, run.runDate)
  }
  for (const sched of b.recurringSchedules) {
    if (sched.clientId && !clients.has(sched.clientId)) fail('unknown recurring schedule client')
    if (!isValidRecurringDate(sched.nextRunDate)) fail('recurring nextRunDate out of range')
    if (sched.endCondition.type === 'on_date' && !isValidRecurringDate(sched.endCondition.endDate))
      fail('recurring endDate out of range')
    const maxRunDate = maxRunDateBySchedule.get(sched.id)
    if (maxRunDate && sched.nextRunDate <= maxRunDate) fail('recurring nextRunDate must be after last run')
    checkedAmount(sched.template)
    const usesAnchor = cadenceUsesAnchorDay(sched.cadence)
    if (usesAnchor && sched.anchorDay === null) fail('missing recurring anchorDay')
    if (!usesAnchor && sched.anchorDay !== null) fail('unexpected recurring anchorDay')
  }
}
