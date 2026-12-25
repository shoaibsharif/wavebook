import type {
  BillingProfile,
  InvoiceDesign,
  InvoiceLineItem,
  InvoicePayment,
  PaymentMethod,
  PublicInvoicePayment,
} from './invoice'
import type { BillingMethod, TimeInvoiceFormat } from './time'
export type {
  BillingProfile,
  InvoiceDesign,
  InvoiceLineItem,
  InvoicePayment,
  PaymentMethod,
  PublicInvoicePayment,
} from './invoice'
export type { BillingMethod, TimeInvoiceFormat } from './time'

export type ProjectBudgetType = 'none' | 'hours' | 'amount'

export type Client = {
  id: string
  name: string
  email: string
  billingAddress: string
  rateCents: number
  currency: string
  paymentTermsDays: number | null
  archived: boolean
}
export type Project = {
  id: string
  clientId: string
  name: string
  billingMethod: BillingMethod
  rateCents: number
  budgetType: ProjectBudgetType
  budgetValue: number
  archived: boolean
}
export type Service = {
  id: string
  name: string
  rateCents: number
  billable: boolean
  archived: boolean
}
type TimeAssignment = {
  clientId: string | null
  projectId: string | null
  serviceId: string | null
  note: string
  billable: boolean
}
export type TimeEntry = TimeAssignment & {
  id: string
  revision: number
  date: string
  minutes: number | null
  invoiceId: string | null
}
export type ActiveTimer = TimeAssignment & {
  startedAt: string | null
  accumulatedSeconds: number
  running: boolean
}
export type Invoice = {
  id: string
  revision: number
  clientId: string | null
  client: string
  status: 'draft' | 'issued'
  number?: string
  issuedAt?: string
  sentAt?: string
  paidAt?: string
  activeLink: boolean
  currency: string
  showHours: boolean
  business: string
  details: string
  design: InvoiceDesign
  amountCents: number
  paidTotalCents: number
  balanceDueCents: number
  payments: InvoicePayment[]
  entryIds: string[]
}

export type PublicInvoice = Pick<
  Invoice,
  | 'client'
  | 'paidAt'
  | 'currency'
  | 'showHours'
  | 'business'
  | 'details'
  | 'amountCents'
  | 'paidTotalCents'
  | 'balanceDueCents'
> & {
  status: 'issued'
  number: string
  issuedAt: string
  today: string
  payments: PublicInvoicePayment[]
  design: Omit<InvoiceDesign, 'lineItems'> & { lineItems: Omit<InvoiceLineItem, 'id'>[] }
}

export type Workspace = {
  clients: Client[]
  projects: Project[]
  services: Service[]
  entries: TimeEntry[]
  timer: ActiveTimer | null
  invoices: Invoice[]
  billing: BillingProfile
  revision: number
}

type New<T, K extends keyof T> = Pick<T, K> & Partial<Omit<T, K | 'id'>>
type Edit<T extends { id: string }> = Pick<T, 'id'> & Partial<Omit<T, 'id'>>
type TimeInput = Partial<TimeAssignment> & Pick<TimeEntry, 'date' | 'minutes'>
type InvoiceFields = Partial<Pick<Invoice, 'client' | 'currency' | 'showHours' | 'business' | 'details'>> & {
  design?: Partial<InvoiceDesign>
}
export type Action =
  | ({ op: 'addClient' } & New<Client, 'name'>)
  | ({ op: 'editClient' } & Edit<Client>)
  | ({ op: 'addProject' } & New<Project, 'name' | 'clientId'>)
  | ({ op: 'editProject' } & Edit<Project>)
  | ({ op: 'addService' } & New<Service, 'name'>)
  | ({ op: 'editService' } & Edit<Service>)
  | { op: 'updateBilling'; billing: Partial<BillingProfile> }
  | { op: 'logTime'; entry: TimeInput }
  | { op: 'updateTime'; id: string; expectedRevision: number; entry: Partial<TimeInput> }
  | { op: 'setTimeMinutes'; id: string; expectedRevision: number; minutes: number | null }
  | { op: 'removeTime'; id: string; expectedRevision: number }
  | { op: 'copyWeek'; from: string; to: string; copyMinutes?: boolean }
  | { op: 'setTimer'; timer: ActiveTimer | null }
  | ({
      op: 'draftInvoice'
      clientId: string | null
      entryIds?: string[]
      format?: TimeInvoiceFormat
      explicitRateCents?: number
    } & InvoiceFields)
  | InvoiceChange

export type InvoiceChange =
  | ({ op: 'editDraft'; id: string; expectedRevision: number } & InvoiceFields)
  | { op: 'discardInvoice' | 'issueInvoice'; id: string; expectedRevision?: number }
  | {
      op: 'recordPayment'
      invoiceId: string
      expectedRevision?: number
      amountCents?: number
      paidAt?: string
      method?: PaymentMethod | ''
      note?: string
    }
  | { op: 'deletePayment'; id: string; invoiceId?: string }
  | { op: 'markSent' | 'invoiceLink' | 'invoiceRevoke' | 'duplicateInvoice'; id: string }

export type Outcome = { id: string; token?: string }
export type Command = Action & { requestId: string }
export type Run = (action: Action) => Promise<Outcome>
