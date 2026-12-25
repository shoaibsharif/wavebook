import { invoicePaymentSummary, money } from './invoice'
import { entryBillableCents, formatHMM, resolveEntryRate } from './time'
import type { Client, Project, Service, Workspace } from './types'

export type ProjectBudgetProgress = {
  type: 'hours' | 'amount'
  used: number
  limit: number
  percent: number
  barPercent: number
  over: boolean
  near: boolean
  usedLabel: string
  limitLabel: string
  summary: string
}

export type CurrencyTotals = {
  currency: string
  billedCents: number
  collectedCents: number
  outstandingCents: number
}

export type ClientSummary = {
  activeProjectsCount: number
  totalProjectsCount: number
  unbilledMinutes: number
  unbilledCents: number
  invoiceCount: number
  currencies: CurrencyTotals[]
}

export function formatClientTerms(days: number | null) {
  return days === null ? 'Default terms' : days === 0 ? 'Due on receipt' : 'Net ' + days
}

export function formatCurrencyTotals(
  currencies: CurrencyTotals[],
  field: keyof Omit<CurrencyTotals, 'currency'>,
  fallbackCurrency: string,
) {
  if (!currencies.length) return money(0, fallbackCurrency)
  if (currencies.length === 1) return money(currencies[0][field], currencies[0].currency)
  const nonZero = currencies.filter((item) => item[field] > 0)
  if (!nonZero.length) return money(0, fallbackCurrency)
  return nonZero.map((item) => money(item[field], item.currency)).join(' · ')
}

type LookupMaps = {
  clients: Map<string, Client>
  projects: Map<string, Project>
  services: Map<string, Service>
}

function makeLookups(state: Workspace): LookupMaps {
  return {
    clients: new Map(state.clients.map((c) => [c.id, c])),
    projects: new Map(state.projects.map((p) => [p.id, p])),
    services: new Map(state.services.map((s) => [s.id, s])),
  }
}

export function projectBudgetProgress(
  project: Project,
  state: Workspace,
  lookups?: LookupMaps,
): ProjectBudgetProgress | null {
  if (project.budgetType === 'none' || project.budgetValue <= 0) return null
  const maps = lookups ?? makeLookups(state)
  const client = maps.clients.get(project.clientId)
  const limit = project.budgetValue
  let used = 0
  if (project.budgetType === 'hours') {
    for (const entry of state.entries) {
      if (entry.projectId === project.id) used += entry.minutes ?? 0
    }
  } else {
    for (const entry of state.entries) {
      if (entry.projectId !== project.id || !entry.billable) continue
      const { rateCents } = resolveEntryRate({
        client,
        project,
        service: maps.services.get(entry.serviceId ?? ''),
        billing: state.billing,
      })
      used += entryBillableCents(entry.minutes, rateCents)
    }
  }
  const rawPercent = Math.round((used / limit) * 100)
  const over = used > limit
  const percent = !over && used < limit ? Math.min(99, rawPercent) : rawPercent
  const barPercent = Math.min(100, Math.max(0, percent))
  const near = !over && used * 5 >= limit * 4
  const currency = client?.currency ?? state.billing.defaultCurrency
  const usedLabel = project.budgetType === 'hours' ? formatHMM(used) || '0:00' : money(used, currency)
  const limitLabel = project.budgetType === 'hours' ? formatHMM(limit) : money(limit, currency)
  return {
    type: project.budgetType,
    used,
    limit,
    percent,
    barPercent,
    over,
    near,
    usedLabel,
    limitLabel,
    summary: `${usedLabel} / ${limitLabel} (${percent}%)`,
  }
}

export function projectBudgetMap(state: Workspace): Map<string, ProjectBudgetProgress> {
  const result = new Map<string, ProjectBudgetProgress>()
  const budgeted = state.projects.filter((p) => p.budgetType !== 'none' && p.budgetValue > 0)
  if (!budgeted.length) return result
  const lookups = makeLookups(state)
  for (const project of budgeted) {
    const progress = projectBudgetProgress(project, state, lookups)
    if (progress) result.set(project.id, progress)
  }
  return result
}

export function summarizeClients(state: Workspace): Map<string, ClientSummary> {
  const maps = makeLookups(state)
  const currenciesByClient = new Map<string, Map<string, CurrencyTotals>>()
  const result = new Map<string, ClientSummary>()
  for (const client of state.clients) {
    result.set(client.id, {
      activeProjectsCount: 0,
      totalProjectsCount: 0,
      unbilledMinutes: 0,
      unbilledCents: 0,
      invoiceCount: 0,
      currencies: [],
    })
    currenciesByClient.set(client.id, new Map())
  }
  for (const project of state.projects) {
    const summary = result.get(project.clientId)
    if (!summary) continue
    summary.totalProjectsCount++
    if (!project.archived) summary.activeProjectsCount++
  }
  for (const entry of state.entries) {
    if (!entry.clientId || entry.invoiceId || !entry.billable || !entry.minutes) continue
    const summary = result.get(entry.clientId)
    if (!summary) continue
    const client = maps.clients.get(entry.clientId)
    const project = maps.projects.get(entry.projectId ?? '')
    const service = maps.services.get(entry.serviceId ?? '')
    const { rateCents } = resolveEntryRate({ client, project, service, billing: state.billing })
    summary.unbilledMinutes += entry.minutes
    summary.unbilledCents += entryBillableCents(entry.minutes, rateCents)
  }
  for (const invoice of state.invoices) {
    if (!invoice.clientId) continue
    const summary = result.get(invoice.clientId)
    const bucketMap = currenciesByClient.get(invoice.clientId)
    if (!summary || !bucketMap) continue
    summary.invoiceCount++
    if (invoice.status !== 'issued') continue
    const payment = invoicePaymentSummary(invoice)
    const totals = bucketMap.get(invoice.currency) ?? {
      currency: invoice.currency,
      billedCents: 0,
      collectedCents: 0,
      outstandingCents: 0,
    }
    totals.billedCents += invoice.amountCents
    totals.collectedCents += payment.paidTotalCents
    totals.outstandingCents += payment.balanceDueCents
    bucketMap.set(invoice.currency, totals)
  }
  for (const [clientId, summary] of result) {
    const client = maps.clients.get(clientId)!
    const list = Array.from(currenciesByClient.get(clientId)!.values())
    list.sort((a, b) => Number(b.currency === client.currency) - Number(a.currency === client.currency))
    summary.currencies = list
  }
  return result
}

export function summarizeClient(client: Client, state: Workspace): ClientSummary {
  return (
    summarizeClients(state).get(client.id) ?? {
      activeProjectsCount: 0,
      totalProjectsCount: 0,
      unbilledMinutes: 0,
      unbilledCents: 0,
      invoiceCount: 0,
      currencies: [],
    }
  )
}
