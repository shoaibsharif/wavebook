import type { Client, InvoiceLineItem, Project, Service, TimeEntry } from '../src/lib/types'
import { DEFAULT_BILLING } from '../src/lib/invoice'

export const client: Client = {
  id: 'c',
  name: 'Agency',
  currency: 'EUR',
  email: 'accounts@example.org',
  billingAddress: 'Main Street',
  rateCents: 6000,
  paymentTermsDays: 7,
  archived: false,
  activePortalLink: false,
}
export const project: Project = {
  id: 'p',
  name: 'Web',
  clientId: client.id,
  rateCents: 7000,
  billingMethod: 'service_rate',
  budgetType: 'none',
  budgetValue: 0,
  archived: false,
}
export const service: Service = { id: 's', name: 'Design', rateCents: 8000, billable: true, archived: false }
export const billing = { ...DEFAULT_BILLING, defaultHourlyRateCents: 5000 }
export const entry: TimeEntry = {
  id: 'e',
  clientId: 'c',
  projectId: 'p',
  serviceId: 's',
  revision: 1,
  date: '2026-01-03',
  minutes: 90,
  note: 'Review',
  billable: true,
  invoiceId: null,
}
export const line: InvoiceLineItem = {
  id: 'l',
  title: 'Strategy',
  description: 'Discovery',
  quantity: 1.5,
  unit: 'hrs',
  rateCents: 10000,
}
