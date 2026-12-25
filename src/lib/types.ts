import type {
  BillingProfile,
  InvoiceDesign,
  InvoiceLineItem,
  InvoicePayment,
  MileageUnit,
  PaymentLinkMode,
  PaymentMethod,
  PublicInvoicePayment,
  ReminderSettings,
} from './invoice'
import type { BillingMethod, TimeInvoiceFormat } from './time'
export type {
  BillingProfile,
  EstimateDisplayStatus,
  InvoiceDesign,
  InvoiceLineItem,
  InvoicePayment,
  MileageUnit,
  PaymentLinkMode,
  PaymentMethod,
  PublicInvoicePayment,
  ReminderSettings,
} from './invoice'
export type { BillingMethod, TimeInvoiceFormat } from './time'

export const MCP_CONSENT_VERSION = 2

export type MileageDetail = {
  distanceHundredths: number
  unit: MileageUnit
  rateMills: number
}

export type Expense = {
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
  billable: boolean
  invoiceId: string | null
  mileage: MileageDetail | null
  receiptRef: string
}

export type ExpensePricingInput =
  | { kind: 'amount'; amountCents: number; taxCents?: number }
  | { kind: 'mileage'; mileage: MileageDetail }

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
  activePortalLink: boolean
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
  paymentLinkMode: PaymentLinkMode
  paymentUrl: string
  remindersPaused: boolean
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
  expenseIds: string[]
}

export type PublicLineItem = Omit<InvoiceLineItem, 'id' | 'kind' | 'expenseId'>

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
  design: Omit<InvoiceDesign, 'lineItems'> & { lineItems: PublicLineItem[] }
  paymentUrl?: string
}

export type ConsumedReminderStep = {
  dueDate: string
  step: number
  status: 'sent' | 'unknown'
}

export type EmailDeliveryStatus = 'pending' | 'sent' | 'failed' | 'unknown'
export type EmailDeliveryKind = 'manual_send' | 'overdue_reminder'

export type EmailDelivery = {
  id: string
  documentKind: 'invoice' | 'estimate'
  documentId: string
  kind: EmailDeliveryKind
  recipient: string
  subject: string
  status: EmailDeliveryStatus
  errorMessage?: string
  reminderStep?: number
  createdAt: string
  sentAt?: string
}

export type EmailHealth = {
  configError?: { message: string; at: string }
  quotaDeferUntil?: string
}

export type WorkspaceCapabilities = {
  emailConfigured: boolean
  envEmailFrom: string
  emailHealth: EmailHealth
}

export type PortalCurrencySummary = {
  currency: string
  openBalanceCents: number
  overdueCount: number
  openInvoiceCount: number
  paidInvoiceCount: number
}

export type PublicPortalInvoice = Omit<PublicInvoice, 'today'> & {
  logoIndex?: number
}

export type PublicPortalEstimate = Omit<PublicEstimate, 'today'> & {
  ref: string
  logoIndex?: number
}

export type PublicClientPortal = {
  business: {
    name: string
    details: string
    headerStyle: InvoiceDesign['headerStyle']
    logoIndex?: number
  }
  client: {
    name: string
    currency: string
  }
  today: string
  logos: string[]
  summary: {
    openEstimateCount: number
    invoicesTruncated: boolean
    estimatesTruncated: boolean
    currencies: PortalCurrencySummary[]
  }
  estimates: PublicPortalEstimate[]
  invoices: PublicPortalInvoice[]
}

export type EstimateStatus = 'draft' | 'sent' | 'accepted' | 'changes_requested' | 'declined'
export type EstimateResponseSource = 'client' | 'owner'

export type Estimate = {
  id: string
  revision: number
  clientId: string | null
  client: string
  status: EstimateStatus
  number?: string
  sentAt?: string
  respondedAt?: string
  responderName?: string
  responseSource?: EstimateResponseSource
  responseNote?: string
  convertedInvoiceId: string | null
  activeLink: boolean
  currency: string
  showHours: boolean
  business: string
  details: string
  design: InvoiceDesign
  amountCents: number
}

export type PublicEstimate = Pick<
  Estimate,
  | 'revision'
  | 'client'
  | 'respondedAt'
  | 'responderName'
  | 'responseSource'
  | 'responseNote'
  | 'currency'
  | 'showHours'
  | 'business'
  | 'details'
  | 'amountCents'
> & {
  status: Exclude<EstimateStatus, 'draft'>
  number: string
  sentAt: string
  today: string
  design: Omit<InvoiceDesign, 'lineItems'> & { lineItems: PublicLineItem[] }
}

export type RecurringCadence = 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'yearly'
export type RecurringMode = 'auto_draft' | 'auto_issue'
export type RecurringEndCondition =
  | { type: 'never' }
  | { type: 'after_count'; maxRuns: number }
  | { type: 'on_date'; endDate: string }
export type RecurringPaymentTerms = { type: 'default' } | { type: 'none' } | { type: 'days'; days: number }

export type RecurringTemplate = Omit<InvoiceDesign, 'issueDate' | 'dueDate' | 'customNumber'>

export type RecurringRun = {
  scheduleId: string
  runDate: string
  invoiceId: string | null
  executedAt: string
}

export type RecurringSchedule = {
  id: string
  revision: number
  clientId: string | null
  client: string
  cadence: RecurringCadence
  anchorDay: number | null
  nextRunDate: string
  endCondition: RecurringEndCondition
  mode: RecurringMode
  paymentTerms: RecurringPaymentTerms
  active: boolean
  attemptCount: number
  retryAtMs: number | null
  lastError: string
  currency: string
  showHours: boolean
  businessNameOverride: string | null
  businessOverride: string | null
  detailsOverride: string | null
  billToOverride: string | null
  template: RecurringTemplate
  runCount: number
  lastRunDate?: string
  runs: RecurringRun[]
}

export type Workspace = {
  clients: Client[]
  projects: Project[]
  services: Service[]
  entries: TimeEntry[]
  expenses: Expense[]
  timer: ActiveTimer | null
  invoices: Invoice[]
  estimates: Estimate[]
  recurringSchedules: RecurringSchedule[]
  emailDeliveries: EmailDelivery[]
  billing: BillingProfile
  capabilities: WorkspaceCapabilities
  revision: number
}

type New<T, K extends keyof T> = Pick<T, K> & Partial<Omit<T, K | 'id'>>
type Edit<T extends { id: string }> = Pick<T, 'id'> & Partial<Omit<T, 'id'>>
type ClientInput = Omit<Client, 'activePortalLink'>
type TimeInput = Partial<TimeAssignment> & Pick<TimeEntry, 'date' | 'minutes'>
type ExpenseBaseInput = {
  date: string
  vendor: string
  category: string
  description?: string
  currency?: string
  clientId?: string | null
  projectId?: string | null
  billable?: boolean
  receiptRef?: string
}
export type ExpenseInput = ExpenseBaseInput & ExpensePricingInput
export type ExpenseUpdateInput = Partial<ExpenseBaseInput> & { pricing?: ExpensePricingInput }
type InvoiceFields = Partial<
  Pick<
    Invoice,
    'client' | 'currency' | 'showHours' | 'business' | 'details' | 'paymentLinkMode' | 'paymentUrl'
  >
> & {
  design?: Partial<InvoiceDesign>
}
type EstimateFields = Partial<Pick<Invoice, 'client' | 'currency' | 'showHours' | 'business' | 'details'>> & {
  design?: Partial<InvoiceDesign>
}
export type BillingUpdate = Partial<Omit<BillingProfile, 'reminders'>> & {
  reminders?: Partial<Omit<ReminderSettings, 'activeFrom'>>
}
export type Action =
  | ({ op: 'addClient' } & New<ClientInput, 'name'>)
  | ({ op: 'editClient' } & Edit<ClientInput>)
  | { op: 'clientPortalLink' | 'clientPortalRevoke'; id: string }
  | ({ op: 'addProject' } & New<Project, 'name' | 'clientId'>)
  | ({ op: 'editProject' } & Edit<Project>)
  | ({ op: 'addService' } & New<Service, 'name'>)
  | ({ op: 'editService' } & Edit<Service>)
  | { op: 'updateBilling'; billing: BillingUpdate }
  | { op: 'logTime'; entry: TimeInput }
  | { op: 'updateTime'; id: string; expectedRevision: number; entry: Partial<TimeInput> }
  | { op: 'setTimeMinutes'; id: string; expectedRevision: number; minutes: number | null }
  | { op: 'removeTime'; id: string; expectedRevision: number }
  | { op: 'copyWeek'; from: string; to: string; copyMinutes?: boolean }
  | { op: 'setTimer'; timer: ActiveTimer | null }
  | { op: 'logExpense'; expense: ExpenseInput }
  | { op: 'updateExpense'; id: string; expectedRevision: number; expense: ExpenseUpdateInput }
  | { op: 'removeExpense'; id: string; expectedRevision: number }
  | ({
      op: 'draftInvoice'
      clientId: string | null
      entryIds?: string[]
      expenseIds?: string[]
      expenseRevisions?: Record<string, number>
      format?: TimeInvoiceFormat
      explicitRateCents?: number
    } & InvoiceFields)
  | InvoiceChange
  | EstimateChange
  | RecurringChange

export type EstimateChange =
  | ({ op: 'draftEstimate'; clientId: string | null } & EstimateFields)
  | ({ op: 'editEstimate'; id: string; expectedRevision: number } & EstimateFields)
  | {
      op: 'sendEstimate' | 'reopenEstimate' | 'convertEstimateToInvoice' | 'deleteEstimate'
      id: string
      expectedRevision?: number
    }
  | {
      op: 'recordEstimateResponse'
      id: string
      expectedRevision: number
      status: 'accepted' | 'changes_requested' | 'declined'
      responderName?: string
      responseNote?: string
    }
  | { op: 'estimateLink' | 'estimateRevoke'; id: string }

type RecurringTemplateInput = Partial<
  Pick<
    RecurringSchedule,
    | 'client'
    | 'currency'
    | 'showHours'
    | 'businessNameOverride'
    | 'businessOverride'
    | 'detailsOverride'
    | 'billToOverride'
  >
> & { template?: Partial<RecurringTemplate> }

type RecurringConfig = {
  cadence: RecurringCadence
  nextRunDate: string
  endCondition: RecurringEndCondition
  mode: RecurringMode
  paymentTerms: RecurringPaymentTerms
}

export type RecurringChange =
  | ({ op: 'createRecurring'; clientId: string | null } & Partial<RecurringConfig> & RecurringTemplateInput)
  | ({ op: 'updateRecurring'; id: string; expectedRevision: number } & Partial<RecurringConfig> &
      RecurringTemplateInput)
  | {
      op: 'setRecurringActive'
      id: string
      expectedRevision: number
      active: boolean
      nextRunDate?: string
      missed?: 'skip' | 'run'
    }
  | { op: 'runRecurringNow'; id: string; expectedRevision: number }
  | { op: 'deleteRecurring'; id: string; expectedRevision?: number }

export type InvoiceChange =
  | ({ op: 'editDraft'; id: string; expectedRevision: number; expenseIds?: string[] } & InvoiceFields)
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
  | { op: 'setInvoicePaymentLink'; id: string; paymentLinkMode: PaymentLinkMode; paymentUrl: string }
  | { op: 'setInvoiceRemindersPaused'; id: string; paused: boolean }
  | { op: 'markSent' | 'invoiceLink' | 'invoiceRevoke' | 'duplicateInvoice'; id: string }

export type Outcome = { id: string; token?: string }
export type Command = Action & { requestId: string }
export type Run = (action: Action) => Promise<Outcome>
