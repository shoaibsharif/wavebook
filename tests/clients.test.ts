import test from 'node:test'
import assert from 'node:assert/strict'
import {
  formatClientTerms,
  formatCurrencyTotals,
  projectBudgetProgress,
  summarizeClient,
  summarizeClients,
} from '../src/lib/clients'
import { buildInitialDesign } from '../src/lib/invoice'
import type { Invoice, Project, Workspace } from '../src/lib/types'
import { billing, client, entry, line, project, service } from './fixtures'

const today = '2026-12-23'
const design = buildInitialDesign({ client, billing, today, lineItems: [line] })

function makeInvoice(id: string, patch: Partial<Invoice> = {}): Invoice {
  return {
    id,
    revision: 1,
    clientId: client.id,
    client: client.name,
    status: 'issued',
    number: 'INV-' + id,
    issuedAt: today + 'T00:00:00Z',
    activeLink: false,
    currency: client.currency,
    showHours: true,
    business: '',
    details: '',
    design,
    amountCents: 15000,
    paidTotalCents: 0,
    balanceDueCents: 15000,
    payments: [],
    entryIds: [],
    ...patch,
  }
}

const base: Workspace = {
  clients: [client],
  projects: [project],
  services: [service],
  entries: [],
  timer: null,
  invoices: [],
  billing,
  revision: 1,
}

test('projectBudgetProgress returns null for unbudgeted projects and tracks hours and amount budgets', () => {
  assert.equal(projectBudgetProgress(project, base), null)

  const hoursProject: Project = { ...project, id: 'p-hours', budgetType: 'hours', budgetValue: 600 }
  const amountProject: Project = { ...project, id: 'p-amt', budgetType: 'amount', budgetValue: 20000 }
  const state: Workspace = {
    ...base,
    projects: [hoursProject, amountProject],
    entries: [
      { ...entry, id: 'e1', projectId: 'p-hours', minutes: 480 }, // 8h / 10h = 80% (near)
      { ...entry, id: 'e2', projectId: 'p-amt', minutes: 90, billable: true }, // 1.5h * €80 = €120
      { ...entry, id: 'e3', projectId: 'p-amt', minutes: 90, billable: false }, // non-billable ignored for amount budget
      { ...entry, id: 'e4', projectId: 'p-amt', minutes: 90, billable: true, invoiceId: 'inv-1' }, // billed still counts toward project budget
    ],
  }

  const hours = projectBudgetProgress(hoursProject, state)!
  assert.equal(hours.used, 480)
  assert.equal(hours.limit, 600)
  assert.equal(hours.percent, 80)
  assert.equal(hours.barPercent, 80)
  assert.equal(hours.near, true)
  assert.equal(hours.over, false)
  assert.equal(hours.summary, '8:00 / 10:00 (80%)')

  const amount = projectBudgetProgress(amountProject, state)!
  assert.equal(amount.used, 24000)
  assert.equal(amount.limit, 20000)
  assert.equal(amount.percent, 120)
  assert.equal(amount.barPercent, 100)
  assert.equal(amount.over, true)
  assert.equal(amount.near, false)
  assert.equal(amount.summary, '€240.00 / €200.00 (120%)')
})

test('summarizeClients aggregates active projects, unbilled time/value, and partial invoice balances per currency', () => {
  const archivedProject: Project = { ...project, id: 'p2', name: 'Old', archived: true }
  const state: Workspace = {
    ...base,
    projects: [project, archivedProject],
    entries: [
      { ...entry, id: 'e1', minutes: 90, billable: true, invoiceId: null }, // unbilled: 1:30, €120
      { ...entry, id: 'e2', minutes: 60, billable: false, invoiceId: null }, // non-billable ignored
      { ...entry, id: 'e3', minutes: 60, billable: true, invoiceId: 'inv-1' }, // already billed
    ],
    invoices: [
      makeInvoice('1', {
        amountCents: 10000,
        paidTotalCents: 4000,
        balanceDueCents: 6000,
        payments: [
          { id: 'pay1', invoiceId: '1', amountCents: 4000, paidAt: today, method: 'bank_transfer', note: '' },
        ],
      }),
      makeInvoice('2', {
        currency: 'USD',
        amountCents: 5000,
        paidTotalCents: 5000,
        balanceDueCents: 0,
        paidAt: today,
        payments: [{ id: 'pay2', invoiceId: '2', amountCents: 5000, paidAt: today, method: '', note: '' }],
      }),
      makeInvoice('3', { status: 'draft', number: undefined, amountCents: 99999 }),
    ],
  }

  const all = summarizeClients(state)
  const summary = summarizeClient(client, state)
  assert.deepEqual(all.get(client.id), summary)
  assert.equal(summary.activeProjectsCount, 1)
  assert.equal(summary.totalProjectsCount, 2)
  assert.equal(summary.unbilledMinutes, 90)
  assert.equal(summary.unbilledCents, 12000)
  assert.equal(summary.invoiceCount, 3)
  assert.equal(formatCurrencyTotals(summary.currencies, 'outstandingCents', client.currency), '€60.00')
  assert.equal(formatCurrencyTotals(summary.currencies, 'billedCents', client.currency), '€100.00 · $50.00')
  assert.equal(formatCurrencyTotals(summary.currencies, 'collectedCents', client.currency), '€40.00 · $50.00')
  assert.equal(formatClientTerms(null), 'Default terms')
  assert.equal(formatClientTerms(0), 'Due on receipt')
  assert.equal(formatClientTerms(30), 'Net 30')
})
