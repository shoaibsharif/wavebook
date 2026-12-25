import test from 'node:test'
import assert from 'node:assert/strict'
import {
  formatClientTerms,
  formatCurrencyTotals,
  projectBudgetMap,
  projectBudgetProgress,
  summarizeClient,
  summarizeClients,
} from '../src/lib/clients'
import { buildInitialDesign } from '../src/lib/invoice'
import type { Client, Invoice, Project, Workspace } from '../src/lib/types'
import { billing, client, entry, line, project, service } from './fixtures'

const today = '2026-12-23'
const design = buildInitialDesign({ client, billing, today, lineItems: [line] })
const client2: Client = {
  ...client,
  id: 'c2',
  name: 'Northwind',
  currency: 'USD',
  rateCents: 10000,
}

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
    paymentLinkMode: 'inherit',
    paymentUrl: '',
    remindersPaused: false,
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
    expenseIds: [],
    ...patch,
  }
}

const base: Workspace = {
  clients: [client, client2],
  projects: [project],
  services: [service],
  entries: [],
  expenses: [],
  timer: null,
  invoices: [],
  estimates: [],
  recurringSchedules: [],
  emailDeliveries: [],
  billing,
  capabilities: { emailConfigured: false, envEmailFrom: '', emailHealth: {} },
  revision: 1,
}

test('projectBudgetProgress handles billing methods, exact near/over ratios, and percent capping', () => {
  assert.equal(projectBudgetProgress(project, base), null)

  const hoursProject: Project = {
    ...project,
    id: 'p-hours',
    billingMethod: 'flat_rate',
    budgetType: 'hours',
    budgetValue: 1000,
  }
  const clientRateAmt: Project = {
    ...project,
    id: 'p-client-rate',
    billingMethod: 'client_rate',
    budgetType: 'amount',
    budgetValue: 10000,
  }
  const projectRateAmt: Project = {
    ...project,
    id: 'p-proj-rate',
    billingMethod: 'project_rate',
    rateCents: 7000,
    budgetType: 'amount',
    budgetValue: 10000,
  }
  const amountProject: Project = { ...project, id: 'p-amt', budgetType: 'amount', budgetValue: 20000 }
  const state: Workspace = {
    ...base,
    projects: [project, hoursProject, clientRateAmt, projectRateAmt, amountProject],
    entries: [
      { ...entry, id: 'e-c', projectId: 'p-client-rate', minutes: 60, billable: true }, // 1h * €60 client rate = €60
      { ...entry, id: 'e-p', projectId: 'p-proj-rate', minutes: 60, billable: true }, // 1h * €70 project rate = €70
      { ...entry, id: 'e2', projectId: 'p-amt', minutes: 90, billable: true }, // 1.5h * €80 = €120
      { ...entry, id: 'e3', projectId: 'p-amt', minutes: 90, billable: false }, // non-billable ignored for amount budget
      { ...entry, id: 'e4', projectId: 'p-amt', minutes: 90, billable: true, invoiceId: 'inv-1' }, // billed counts
    ],
  }

  assert.equal(projectBudgetProgress(clientRateAmt, state)?.used, 6000)
  assert.equal(projectBudgetProgress(projectRateAmt, state)?.used, 7000)
  const amount = projectBudgetProgress(amountProject, state)!
  assert.equal(amount.used, 24000)
  assert.equal(amount.percent, 120)
  assert.equal(amount.barPercent, 100)
  assert.equal(amount.over, true)
  assert.equal(amount.near, false)
  assert.equal(amount.summary, '€240.00 / €200.00 (120%)')

  // Boundary ratios: 79%, 79.5%, 80%, 99.9%, 100%, 100.1%
  const checkHours = (minutes: number) =>
    projectBudgetProgress(hoursProject, {
      ...state,
      entries: [{ ...entry, id: 'b', projectId: 'p-hours', minutes }],
    })!
  const at79 = checkHours(790)
  assert.equal(at79.percent, 79)
  assert.equal(at79.near, false)
  assert.equal(at79.over, false)

  const at795 = checkHours(795)
  assert.equal(at795.percent, 80)
  assert.equal(at795.near, false)
  assert.equal(at795.over, false)

  const at80 = checkHours(800)
  assert.equal(at80.percent, 80)
  assert.equal(at80.near, true)
  assert.equal(at80.over, false)

  const at999 = checkHours(999)
  assert.equal(at999.percent, 99)
  assert.equal(at999.barPercent, 99)
  assert.equal(at999.near, true)
  assert.equal(at999.over, false)

  const at100 = checkHours(1000)
  assert.equal(at100.percent, 100)
  assert.equal(at100.barPercent, 100)
  assert.equal(at100.near, true)
  assert.equal(at100.over, false)

  const atOver = checkHours(1001)
  assert.equal(atOver.over, true)
  assert.equal(atOver.near, false)
  assert.equal(atOver.barPercent, 100)

  const map = projectBudgetMap(state)
  assert.equal(map.has(project.id), false)
  assert.equal(map.get('p-amt')?.used, 24000)
})

test('summarizeClients isolates each client from other clients and standalone invoices', () => {
  const archivedProject: Project = { ...project, id: 'p2', name: 'Old', archived: true }
  const client2Project: Project = { ...project, id: 'p-c2', clientId: client2.id, name: 'App' }
  const state: Workspace = {
    ...base,
    projects: [project, archivedProject, client2Project],
    entries: [
      { ...entry, id: 'e1', minutes: 90, billable: true, invoiceId: null }, // client1 unbilled: 1:30, €120
      { ...entry, id: 'e2', minutes: 60, billable: false, invoiceId: null }, // non-billable ignored
      { ...entry, id: 'e3', minutes: 60, billable: true, invoiceId: 'inv-1' }, // already billed
      { ...entry, id: 'e4', clientId: client2.id, projectId: 'p-c2', minutes: 120, billable: true }, // client2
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
      makeInvoice('c2-inv', {
        clientId: client2.id,
        client: client2.name,
        currency: 'USD',
        amountCents: 50000,
        balanceDueCents: 50000,
      }),
      makeInvoice('standalone', {
        clientId: null,
        client: 'Walk-in',
        currency: 'EUR',
        amountCents: 77777,
        balanceDueCents: 77777,
      }),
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

  const summary2 = all.get(client2.id)!
  assert.equal(summary2.activeProjectsCount, 1)
  assert.equal(summary2.unbilledMinutes, 120)
  assert.equal(formatCurrencyTotals(summary2.currencies, 'outstandingCents', client2.currency), '$500.00')
  assert.equal(formatClientTerms(null), 'Default terms')
  assert.equal(formatClientTerms(0), 'Due on receipt')
  assert.equal(formatClientTerms(30), 'Net 30')
})
