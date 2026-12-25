import { money } from './invoice'
import type { Client, Expense, Invoice, InvoiceLineItem, MileageDetail, Project, Workspace } from './types'

export const DEFAULT_EXPENSE_CATEGORIES = [
  'Software & Subscriptions',
  'Hardware & Equipment',
  'Travel',
  'Mileage',
  'Meals',
  'Office Supplies',
  'Contractors',
  'Professional Services',
  'Marketing & Advertising',
  'Utilities & Internet',
  'Rent & Coworking',
  'Insurance',
  'Bank & Payment Fees',
  'Education & Training',
  'Taxes & Remittances',
  'Other',
] as const

export const MAX_EXPENSE_AMOUNT_CENTS = 1_000_000_000
export const MAX_MILEAGE_DISTANCE_HUNDREDTHS = 100_000_000 // 1,000,000.00 mi/km
export const MAX_MILEAGE_RATE_MILLS = 10_000_000_000 // 10,000,000.000 units per mi/km
export const EXPENSE_LINE_TITLE_MAX = 200

export type ExpenseStatus = 'unbilled' | 'billed' | 'non-billable'
export type ExpenseDisplayStatus = 'unbilled' | 'on-draft' | 'billed' | 'non-billable'

export const EXPENSE_STATUS_LABELS: Record<ExpenseStatus, string> = {
  unbilled: 'Unbilled',
  billed: 'Billed',
  'non-billable': 'Non-billable',
}

export const EXPENSE_DISPLAY_STATUS_LABELS: Record<ExpenseDisplayStatus, string> = {
  unbilled: 'Unbilled',
  'on-draft': 'On draft',
  billed: 'Billed',
  'non-billable': 'Non-billable',
}

export function expenseInvoiceLabel(
  invoice?: Pick<Invoice, 'number' | 'design'>,
  fallback = 'Draft',
): string {
  if (!invoice) return fallback
  return invoice.number || invoice.design.customNumber || fallback
}

/**
 * Computes exact rounded cents from integer distance hundredths and integer rate mills (tenths of a cent).
 * Example: 120.00 mi (12000) * $0.725/mi (725) = (8_700_000 + 500) / 1000 = 8700 cents ($87.00).
 */
export function computeMileageCents(distanceHundredths: number, rateMills: number): number {
  if (
    !Number.isSafeInteger(distanceHundredths) ||
    distanceHundredths < 1 ||
    !Number.isSafeInteger(rateMills) ||
    rateMills < 1
  ) {
    return 0
  }
  const cents = (BigInt(distanceHundredths) * BigInt(rateMills) + 500n) / 1000n
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) return Number.POSITIVE_INFINITY
  return Number(cents)
}

function parseScaledInteger(raw: string, decimals: number): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const pattern = new RegExp(`^(?:(\\d+)(?:\\.(\\d{1,${decimals}}))?|\\.(\\d{1,${decimals}}))$`)
  const match = pattern.exec(trimmed)
  if (!match) return null
  const whole = match[1] ?? '0'
  const frac = (match[2] ?? match[3] ?? '').padEnd(decimals, '0')
  const scaled = Number(whole + frac)
  return Number.isSafeInteger(scaled) ? scaled : null
}

export function parseMoneyCents(raw: string): number | null {
  const value = parseScaledInteger(raw, 2)
  return value !== null && value <= MAX_EXPENSE_AMOUNT_CENTS ? value : null
}

export function parseMileageDistanceHundredths(raw: string): number | null {
  const value = parseScaledInteger(raw, 2)
  return value !== null && value >= 1 && value <= MAX_MILEAGE_DISTANCE_HUNDREDTHS ? value : null
}

export function parseMileageRateMills(raw: string): number | null {
  const value = parseScaledInteger(raw, 3)
  return value !== null && value >= 1 && value <= MAX_MILEAGE_RATE_MILLS ? value : null
}

export function formatMileageDistance(distanceHundredths: number): string {
  const whole = Math.floor(distanceHundredths / 100)
  const frac = distanceHundredths % 100
  if (frac === 0) return String(whole)
  const padded = String(frac).padStart(2, '0').replace(/0+$/, '')
  return `${whole}.${padded}`
}

export function formatMileageRateDecimal(rateMills: number): string {
  const whole = Math.floor(rateMills / 1000)
  const frac = rateMills % 1000
  if (frac === 0) return `${whole}.00`
  const padded = String(frac).padStart(3, '0')
  return frac % 10 === 0 ? `${whole}.${padded.slice(0, 2)}` : `${whole}.${padded}`
}

export function formatMileageRate(rateMills: number, currency: string): string {
  if (rateMills % 10 === 0) return money(rateMills / 10, currency)
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: 3,
      maximumFractionDigits: 3,
    }).format(rateMills / 1000)
  } catch {
    return `${formatMileageRateDecimal(rateMills)} ${currency}`
  }
}

export function formatMileageSummary(mileage: MileageDetail, currency: string): string {
  return `${formatMileageDistance(mileage.distanceHundredths)} ${mileage.unit} @ ${formatMileageRate(mileage.rateMills, currency)}/${mileage.unit}`
}

export function normalizeCategory(raw: string, existingCategories: Iterable<string> = []): string {
  const clean = raw.trim().replace(/\s+/g, ' ')
  if (!clean) return ''
  const lower = clean.toLowerCase()
  for (const builtin of DEFAULT_EXPENSE_CATEGORIES) {
    if (builtin.toLowerCase() === lower) return builtin
  }
  for (const existing of existingCategories) {
    const trimmed = existing.trim().replace(/\s+/g, ' ')
    if (trimmed && trimmed.toLowerCase() === lower) return trimmed
  }
  return clean
}

export function allExpenseCategories(expenses: Pick<Expense, 'category'>[]): string[] {
  const seen = new Set<string>(DEFAULT_EXPENSE_CATEGORIES.map((c) => c.toLowerCase()))
  const custom: string[] = []
  for (const exp of expenses) {
    const clean = exp.category.trim().replace(/\s+/g, ' ')
    const key = clean.toLowerCase()
    if (clean && !seen.has(key)) {
      seen.add(key)
      custom.push(clean)
    }
  }
  custom.sort((a, b) => a.localeCompare(b))
  return [...DEFAULT_EXPENSE_CATEGORIES, ...custom]
}

export function isSafeHttpsUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed || /\p{Cc}/u.test(trimmed)) return false
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password
  } catch {
    return false
  }
}

export function expenseStatus(expense: Pick<Expense, 'billable' | 'invoiceId'>): ExpenseStatus {
  return expense.invoiceId ? 'billed' : expense.billable ? 'unbilled' : 'non-billable'
}

export function expenseDisplayStatus(
  expense: Pick<Expense, 'billable' | 'invoiceId'>,
  invoiceById?: Map<string, Pick<Invoice, 'status'>>,
): ExpenseDisplayStatus {
  if (!expense.invoiceId) return expense.billable ? 'unbilled' : 'non-billable'
  const invoice = invoiceById?.get(expense.invoiceId)
  return invoice?.status === 'draft' ? 'on-draft' : 'billed'
}

export function canInvoiceExpense(expense: Pick<Expense, 'invoiceId' | 'billable' | 'amountCents'>): boolean {
  return !expense.invoiceId && expense.billable && expense.amountCents > 0
}

export function expenseToLine(
  expense: Expense,
  projectName?: string,
  lineIndex = 0,
  id?: string,
): InvoiceLineItem {
  const rawTitle = `${expense.category}: ${expense.vendor}`
  const title =
    rawTitle.length > EXPENSE_LINE_TITLE_MAX
      ? rawTitle.slice(0, EXPENSE_LINE_TITLE_MAX - 1).trimEnd() + '…'
      : rawTitle
  const mileagePart = expense.mileage ? formatMileageSummary(expense.mileage, expense.currency) : ''
  const header = [expense.date, projectName, mileagePart].filter(Boolean).join(' · ')
  const note = expense.description.trim()
  const description = note ? (header ? `${header}\n${note}` : note) : header
  return {
    id: id ?? 'line_' + (lineIndex + 1),
    title,
    description,
    quantity: 1,
    unit: '',
    rateCents: expense.amountCents,
    taxable: false,
    kind: 'expense',
    expenseId: expense.id,
  }
}

export function buildExpenseInvoiceLines(
  expenses: Expense[],
  ctx: { projects: Pick<Project, 'id' | 'name'>[]; lineStartIndex?: number },
): InvoiceLineItem[] {
  const projects = new Map(ctx.projects.map((p) => [p.id, p.name]))
  const start = ctx.lineStartIndex ?? 0
  return expenses.map((expense, index) =>
    expenseToLine(expense, expense.projectId ? projects.get(expense.projectId) : undefined, start + index),
  )
}

export type ExpenseLookup = ReturnType<typeof expenseLookup>
export function expenseLookup(state: Pick<Workspace, 'clients' | 'projects' | 'invoices'>) {
  const clients = new Map<string, Client>(state.clients.map((c) => [c.id, c]))
  const projects = new Map<string, Project>(state.projects.map((p) => [p.id, p]))
  const invoices = new Map<string, Invoice>(state.invoices.map((i) => [i.id, i]))
  return (expense: Pick<Expense, 'clientId' | 'projectId' | 'invoiceId'>) => ({
    client: expense.clientId ? clients.get(expense.clientId) : undefined,
    project: expense.projectId ? projects.get(expense.projectId) : undefined,
    invoice: expense.invoiceId ? invoices.get(expense.invoiceId) : undefined,
  })
}

export type ExpenseFilterCriteria = {
  q?: string
  from?: string
  to?: string
  category?: string
  clientId?: string
  status?: 'all' | ExpenseStatus
  currency?: string
}

export function filterExpenses(
  expenses: Expense[],
  lookup: ExpenseLookup,
  filters: ExpenseFilterCriteria,
): Expense[] {
  const query = filters.q?.trim().toLowerCase()
  const categoryKey = filters.category?.trim().toLowerCase()
  return expenses
    .filter((expense) => {
      if (filters.currency && expense.currency !== filters.currency) return false
      if ((filters.from && expense.date < filters.from) || (filters.to && expense.date > filters.to))
        return false
      if (categoryKey && expense.category.trim().toLowerCase() !== categoryKey) return false
      if (filters.clientId && (expense.clientId ?? 'overhead') !== filters.clientId) return false
      if (filters.status && filters.status !== 'all' && expenseStatus(expense) !== filters.status)
        return false
      if (!query) return true
      const { client, project, invoice } = lookup(expense)
      return [
        expense.vendor,
        expense.category,
        expense.description,
        expense.receiptRef,
        client?.name ?? 'Overhead',
        project?.name,
        invoice?.number,
      ].some((value) => value?.toLowerCase().includes(query))
    })
    .sort((a, b) => b.date.localeCompare(a.date))
}

export function resolveInvoiceModalClientId(
  selected: { clientId: string | null }[],
  selectedExpenses: { clientId: string | null }[] = [],
): string | null | undefined {
  return selected.length ? selected[0].clientId : selectedExpenses[0]?.clientId
}

export function filterReviewExpenses<T extends Pick<Expense, 'id' | 'date'>>(
  expenses: T[],
  range: { start: string; end: string },
  preselectedExpenseIds?: Set<string>,
): T[] {
  return expenses.filter(
    (e) =>
      preselectedExpenseIds?.has(e.id) ||
      ((!range.start || e.date >= range.start) && (!range.end || e.date <= range.end)),
  )
}
