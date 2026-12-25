import { z } from 'zod'
import {
  hasForbiddenHeaderChars,
  isValidBareEmail,
  MAX_EMAIL_BODY_LENGTH,
  MAX_EMAIL_SUBJECT_LENGTH,
  normalizeEmailBody,
} from '../lib/email'
import {
  MAX_EXPENSE_AMOUNT_CENTS,
  MAX_MILEAGE_DISTANCE_HUNDREDTHS,
  MAX_MILEAGE_RATE_MILLS,
} from '../lib/expense'
import { DEFAULT_BILLING, DEFAULT_REMINDERS, isValidLogoDataUrl, parsePaymentUrl } from '../lib/invoice'
import type { Action } from '../lib/types'

export const MAX_INVOICE_LINE_ITEMS = 500

/** Safe, user-facing validation or conflict error. Its message may be shown to the caller. */
export class InputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InputError'
  }
}

export function sanitizeSingleLine(value: string) {
  return value
    .replace(/(?![\u200C\u200D])(?:\p{Cf}|[\u115F\u1160\u3164\uFFA0])/gu, '')
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/ +/g, ' ')
    .trim()
}

export function sanitizeMultiline(value: string) {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/\p{Cc}/gu, (ch) => (ch === '\n' || ch === '\t' ? ch : ''))
    .trim()
}

const unique = (xs: string[]) => new Set(xs).size === xs.length
const id = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/, 'must be a valid id')
export const requestIdSchema = z.string().regex(/^[A-Za-z0-9_.:-]{1,200}$/, 'must be a valid request id')
const date = z.iso.date()
const recurringDate = date.refine(
  (d) => d >= '2000-01-01' && d <= '2100-12-31',
  'must be between 2000-01-01 and 2100-12-31',
)
const timestamp = z.iso.datetime({ offset: true })
const currency = z.string().regex(/^[A-Z]{3}$/, 'must be a 3-letter ISO currency code')
const integer = z.int().nonnegative()
const revision = z.int().positive()
const rateCents = integer.max(1_000_000_000)
const terms = integer.max(3650)
const percent = z.number().min(0).max(100)
const text = z.string().max(10_000)
const label = z.string().max(200)
const name = z.string().trim().min(1).max(200)
const archived = z.boolean()
const billable = z.boolean()
const minutes = integer.max(100_000).nullable()
const client = z.strictObject({
  name,
  email: z.union([z.literal(''), z.email().max(320)]),
  billingAddress: text,
  rateCents,
  currency,
  paymentTermsDays: terms.nullable(),
  archived,
})
const budgetType = z.enum(['none', 'hours', 'amount'])
const budgetValue = integer.max(100_000_000_000)
const legacyProject = z.strictObject({
  clientId: id,
  name,
  billingMethod: z.enum(['client_rate', 'project_rate', 'service_rate', 'flat_rate']),
  rateCents,
  archived,
})
const project = legacyProject.extend({ budgetType, budgetValue })
const paymentMethod = z.enum(['', 'bank_transfer', 'card', 'check', 'cash', 'other'])
const invoicePayment = z.strictObject({
  id,
  invoiceId: id,
  amountCents: integer,
  paidAt: date,
  method: paymentMethod,
  note: text,
})
const service = z.strictObject({ name, rateCents, billable, archived })
const assignment = {
  clientId: id.nullable(),
  projectId: id.nullable(),
  serviceId: id.nullable(),
  note: text,
  billable,
}
const entry = z.strictObject({ ...assignment, date, minutes })
const timer = z
  .strictObject({
    ...assignment,
    startedAt: timestamp.nullable(),
    accumulatedSeconds: integer,
    running: z.boolean(),
  })
  .refine((t) => !t.running || t.startedAt !== null, 'a running timer needs a start time')
  .nullable()

const logoDataUrl = z
  .string()
  .refine((value) => value === '' || isValidLogoDataUrl(value), 'invalid PNG or JPEG logo')
const headerStyle = z.enum(['plain', 'name', 'logo'])
const template = z.enum(['plain', 'modern', 'classic'])
const font = z.enum(['sans', 'serif', 'mono'])
const accent = z.string().regex(/^#[0-9a-f]{6}$/i)
const legacyBilling = z.strictObject({
  businessName: label,
  businessDetails: text,
  logoDataUrl,
  headerStyle,
  invoicePrefix: z.string().trim().max(50),
  defaultPaymentTermsDays: terms,
  defaultHourlyRateCents: rateCents,
  defaultCurrency: currency,
  weekStart: z.union([z.literal(0), z.literal(1)]),
  defaultDetails: text,
  defaultNotes: text,
  defaultFooter: text,
  defaultTemplate: template,
  defaultFont: font,
  defaultAccent: accent,
  defaultTaxLabel: label,
  defaultTaxRate: percent,
  defaultTaxNumber: label,
})
const billingV5 = legacyBilling.extend({
  estimatePrefix: z.string().trim().max(50),
  defaultEstimateValidDays: terms,
})
const paymentLinkMode = z.enum(['inherit', 'none', 'custom'])
const paymentUrlOptional = z.string().transform((value, ctx) => {
  const normalized = parsePaymentUrl(value)
  if (normalized === null) {
    ctx.addIssue({
      code: 'custom',
      message: 'must be a valid https:// URL without credentials or control characters (max 2048 chars)',
    })
    return z.NEVER
  }
  return normalized
})
const bareEmailOptional = z.string().transform((value, ctx) => {
  const trimmed = value.trim()
  if (!trimmed) return ''
  if (!isValidBareEmail(trimmed) || !z.email().safeParse(trimmed).success) {
    ctx.addIssue({ code: 'custom', message: 'must be a valid email address without control characters' })
    return z.NEVER
  }
  return trimmed
})
const bareEmailRequired = z.string().transform((value, ctx) => {
  const trimmed = value.trim()
  if (!trimmed || !isValidBareEmail(trimmed) || !z.email().safeParse(trimmed).success) {
    ctx.addIssue({ code: 'custom', message: 'must be a valid email address without control characters' })
    return z.NEVER
  }
  return trimmed
})
const reminderDays = z
  .array(z.int().min(1).max(90))
  .min(1, 'at least one reminder day is required')
  .max(3, 'at most 3 reminder steps are allowed')
  .refine(
    (days) => days.every((d, i) => i === 0 || d > days[i - 1]),
    'reminder days must be strictly increasing integers between 1 and 90',
  )
const reminderSendHour = z.int().min(0).max(23)
const reminderUpdateSchema = z.strictObject({
  enabled: z.boolean().optional(),
  daysAfterDue: reminderDays.optional(),
  sendHourLocal: reminderSendHour.optional(),
})
const reminderStoredSchema = z.strictObject({
  enabled: z.boolean(),
  activeFrom: z.union([date, z.literal('')]),
  daysAfterDue: reminderDays,
  sendHourLocal: reminderSendHour,
})
const consumedReminderStep = z.strictObject({
  dueDate: date,
  step: z.int().min(1).max(90),
  status: z.enum(['sent', 'unknown']),
})

const mileageUnit = z.enum(['mi', 'km'])
const mileageDistanceHundredths = z.int().min(1).max(MAX_MILEAGE_DISTANCE_HUNDREDTHS)
const mileageRateMills = z.int().min(1).max(MAX_MILEAGE_RATE_MILLS)
const mileageDetail = z.strictObject({
  distanceHundredths: mileageDistanceHundredths,
  unit: mileageUnit,
  rateMills: mileageRateMills,
})
const billingV6 = billingV5.extend({
  defaultMileageUnit: mileageUnit,
  defaultMileageRateMills: mileageRateMills.nullable(),
})
const billing = billingV6.extend({
  defaultPaymentUrl: paymentUrlOptional,
  emailFrom: bareEmailOptional,
  emailReplyTo: bareEmailOptional,
  reminders: reminderStoredSchema,
})
const billingUpdate = billingV6
  .extend({
    defaultPaymentUrl: paymentUrlOptional,
    emailFrom: bareEmailOptional,
    emailReplyTo: bareEmailOptional,
    reminders: reminderUpdateSchema,
  })
  .partial()

const lineItem = z.strictObject({
  id,
  title: text,
  description: z.string().max(500_000),
  quantity: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER),
  unit: label,
  rateCents: integer,
  minutes: integer.optional(),
  amountOverrideCents: integer.optional(),
  taxable: z.boolean().optional(),
  kind: z.literal('expense').optional(),
  expenseId: id.optional(),
})
const estimateLineItem = lineItem.omit({ kind: true, expenseId: true })
const discount = z
  .strictObject({
    type: z.enum(['none', 'percent', 'fixed']),
    value: z.number().nonnegative(),
    label,
  })
  .refine((d) => (d.type === 'fixed' ? Number.isSafeInteger(d.value) : d.value <= 100), 'invalid discount')
const invoiceDate = z.union([date, z.literal('')])
const designLineItemsStored = z
  .array(lineItem)
  .min(1, 'at least one line item is required')
  .refine((lines) => unique(lines.map((l) => l.id)), 'duplicate line id')
const designLineItemsWrite = z
  .array(lineItem)
  .min(1, 'at least one line item is required')
  .max(MAX_INVOICE_LINE_ITEMS, `at most ${MAX_INVOICE_LINE_ITEMS} line items are allowed`)
  .refine((lines) => unique(lines.map((l) => l.id)), 'duplicate line id')
const estimateLineItemsStored = z
  .array(estimateLineItem)
  .min(1, 'at least one line item is required')
  .refine((lines) => unique(lines.map((l) => l.id)), 'duplicate line id')
const estimateLineItemsWrite = z
  .array(estimateLineItem)
  .min(1, 'at least one line item is required')
  .max(MAX_INVOICE_LINE_ITEMS, `at most ${MAX_INVOICE_LINE_ITEMS} line items are allowed`)
  .refine((lines) => unique(lines.map((l) => l.id)), 'duplicate line id')

export const storedDesignSchema = z.strictObject({
  template,
  font,
  accent,
  headerStyle,
  logoDataUrl,
  title: label,
  subtitle: text,
  businessName: label,
  fromLabel: label,
  billToLabel: label,
  billTo: z.string().max(12_000),
  customNumber: z.string().trim().max(100),
  poNumber: label,
  issueDate: invoiceDate,
  dueDate: invoiceDate,
  showUnit: z.boolean(),
  columnLabels: z.strictObject({ description: label, quantity: label, rate: label, amount: label }),
  lineItems: designLineItemsStored,
  discount,
  tax: z.strictObject({ rate: percent, label, taxNumber: label }),
  detailsLabel: label,
  notesLabel: label,
  notes: text,
  totalLabel: label,
  footer: text,
})
export const designSchema = storedDesignSchema.extend({
  lineItems: designLineItemsWrite,
})
export const storedEstimateDesignSchema = storedDesignSchema.extend({
  lineItems: estimateLineItemsStored,
})
export const estimateDesignSchema = storedDesignSchema.extend({
  lineItems: estimateLineItemsWrite,
})
export const storedRecurringTemplateSchema = storedDesignSchema
  .omit({
    issueDate: true,
    dueDate: true,
    customNumber: true,
  })
  .extend({
    lineItems: estimateLineItemsStored,
  })
export const recurringTemplateSchema = storedRecurringTemplateSchema.extend({
  lineItems: estimateLineItemsWrite,
})
const invoiceFields = z.strictObject({
  client: label,
  currency,
  showHours: z.boolean(),
  business: text,
  details: text,
})
// Generated lines carry editor metadata. Only the command's entryIds establish claims.
const inputLine = lineItem
  .extend({ entryIds: z.array(id).optional() })
  .transform(({ entryIds: _ids, ...line }) => line)
const estimateInputLine = estimateLineItem
  .extend({ entryIds: z.array(id).optional() })
  .transform(({ entryIds: _ids, ...line }) => line)
const recurringInputLine = estimateInputLine
const invoiceInput = {
  ...invoiceFields.partial().shape,
  paymentLinkMode: paymentLinkMode.optional(),
  paymentUrl: paymentUrlOptional.optional(),
  design: storedDesignSchema
    .extend({ lineItems: z.array(inputLine) })
    .partial()
    .optional(),
}
const estimateInput = {
  ...invoiceFields.partial().shape,
  design: storedEstimateDesignSchema
    .extend({ lineItems: z.array(estimateInputLine) })
    .partial()
    .optional(),
}

const expenseAmountCents = z.int().min(1).max(MAX_EXPENSE_AMOUNT_CENTS)
const expenseTaxCents = z.int().min(0).max(MAX_EXPENSE_AMOUNT_CENTS)
const expenseVendor = z.string().trim().min(1).max(200)
const expenseCategory = z.string().trim().min(1).max(100)
const receiptRef = z.string().max(1000)
const expenseBaseFields = {
  date,
  vendor: expenseVendor,
  category: expenseCategory,
  description: text.optional(),
  currency: currency.optional(),
  clientId: id.nullable().optional(),
  projectId: id.nullable().optional(),
  billable: billable.optional(),
  receiptRef: receiptRef.optional(),
}
const expensePricingInput = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('amount'),
    amountCents: expenseAmountCents,
    taxCents: expenseTaxCents.optional(),
  }),
  z.strictObject({
    kind: z.literal('mileage'),
    mileage: mileageDetail,
  }),
])
const logExpenseInput = z.discriminatedUnion('kind', [
  z.strictObject({
    ...expenseBaseFields,
    kind: z.literal('amount'),
    amountCents: expenseAmountCents,
    taxCents: expenseTaxCents.optional(),
  }),
  z.strictObject({
    ...expenseBaseFields,
    kind: z.literal('mileage'),
    mileage: mileageDetail,
  }),
])
const updateExpenseInput = z.strictObject({
  date: date.optional(),
  vendor: expenseVendor.optional(),
  category: expenseCategory.optional(),
  description: text.optional(),
  currency: currency.optional(),
  clientId: id.nullable().optional(),
  projectId: id.nullable().optional(),
  billable: billable.optional(),
  receiptRef: receiptRef.optional(),
  pricing: expensePricingInput.optional(),
})

const estimateStatus = z.enum(['draft', 'sent', 'accepted', 'changes_requested', 'declined'])
const estimateResponseSource = z.enum(['client', 'owner'])
const recurringCadence = z.enum(['weekly', 'biweekly', 'monthly', 'quarterly', 'yearly'])
const recurringMode = z.enum(['auto_draft', 'auto_issue'])
const recurringEndCondition = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('never') }),
  z.strictObject({ type: z.literal('after_count'), maxRuns: z.int().min(1).max(10_000) }),
  z.strictObject({ type: z.literal('on_date'), endDate: recurringDate }),
])
const recurringPaymentTerms = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('default') }),
  z.strictObject({ type: z.literal('none') }),
  z.strictObject({ type: z.literal('days'), days: terms }),
])
const recurringConfigInput = {
  cadence: recurringCadence.optional(),
  nextRunDate: recurringDate.optional(),
  endCondition: recurringEndCondition.optional(),
  mode: recurringMode.optional(),
  paymentTerms: recurringPaymentTerms.optional(),
}
const recurringTemplateInput = {
  client: label.optional(),
  currency: currency.optional(),
  showHours: z.boolean().optional(),
  businessNameOverride: label.nullable().optional(),
  businessOverride: text.nullable().optional(),
  detailsOverride: text.nullable().optional(),
  billToOverride: z.string().max(12_000).nullable().optional(),
  template: recurringTemplateSchema
    .extend({ lineItems: z.array(recurringInputLine) })
    .partial()
    .optional(),
}

export const publicEstimateRespondSchema = z
  .strictObject({
    revision,
    action: z.enum(['accept', 'request_changes', 'decline']),
    signerName: z.string().max(200).optional(),
    note: z.string().max(2000).optional(),
  })
  .transform((input) => ({
    ...input,
    signerName: sanitizeSingleLine(input.signerName ?? ''),
    note: sanitizeMultiline(input.note ?? ''),
  }))
  .superRefine((input, ctx) => {
    if (input.action === 'accept' && (!input.signerName || !/[\p{L}\p{N}]/u.test(input.signerName))) {
      ctx.addIssue({
        code: 'custom',
        path: ['signerName'],
        message: 'Please enter your name to accept this estimate.',
      })
    }
    if (input.action === 'request_changes' && !input.note) {
      ctx.addIssue({
        code: 'custom',
        path: ['note'],
        message: 'Please describe the changes you are requesting.',
      })
    }
  })

export const portalEstimateRespondSchema = z
  .strictObject({
    ref: z.string().regex(/^[0-9a-f]{24}$/, 'must be a valid estimate reference'),
    revision,
    action: z.enum(['accept', 'request_changes', 'decline']),
    signerName: z.string().max(200).optional(),
    note: z.string().max(2000).optional(),
  })
  .transform((input) => ({
    ...input,
    signerName: sanitizeSingleLine(input.signerName ?? ''),
    note: sanitizeMultiline(input.note ?? ''),
  }))
  .superRefine((input, ctx) => {
    if (input.action === 'accept' && (!input.signerName || !/[\p{L}\p{N}]/u.test(input.signerName))) {
      ctx.addIssue({
        code: 'custom',
        path: ['signerName'],
        message: 'Please enter your name to accept this estimate.',
      })
    }
    if (input.action === 'request_changes' && !input.note) {
      ctx.addIssue({
        code: 'custom',
        path: ['note'],
        message: 'Please describe the changes you are requesting.',
      })
    }
  })

export const manualEmailSendSchema = z.strictObject({
  requestId: requestIdSchema,
  documentKind: z.enum(['invoice', 'estimate']),
  documentId: id,
  to: bareEmailRequired,
  subject: z.string().transform((value, ctx) => {
    if (hasForbiddenHeaderChars(value)) {
      ctx.addIssue({ code: 'custom', message: 'subject contains disallowed control characters' })
      return z.NEVER
    }
    const trimmed = value.trim()
    if (!trimmed || trimmed.length > MAX_EMAIL_SUBJECT_LENGTH) {
      ctx.addIssue({
        code: 'custom',
        message: `subject must be between 1 and ${MAX_EMAIL_SUBJECT_LENGTH} characters`,
      })
      return z.NEVER
    }
    return trimmed
  }),
  text: z.string().transform((value, ctx) => {
    if (value.includes('\0')) {
      ctx.addIssue({ code: 'custom', message: 'message contains disallowed null byte' })
      return z.NEVER
    }
    const clean = normalizeEmailBody(value)
    if (!clean || clean.length > MAX_EMAIL_BODY_LENGTH) {
      ctx.addIssue({
        code: 'custom',
        message: `message must be between 1 and ${MAX_EMAIL_BODY_LENGTH} characters`,
      })
      return z.NEVER
    }
    return clean
  }),
})

const expectedRevision = revision
const actionSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('addClient'), ...client.partial().shape, name }),
  z.strictObject({ op: z.literal('editClient'), id, ...client.partial().shape }),
  z.strictObject({ op: z.enum(['clientPortalLink', 'clientPortalRevoke']), id }),
  z.strictObject({ op: z.literal('addProject'), ...project.partial().shape, clientId: id, name }),
  z.strictObject({ op: z.literal('editProject'), id, ...project.partial().shape }),
  z.strictObject({ op: z.literal('addService'), ...service.partial().shape, name }),
  z.strictObject({ op: z.literal('editService'), id, ...service.partial().shape }),
  z.strictObject({ op: z.literal('updateBilling'), billing: billingUpdate }),
  z.strictObject({ op: z.literal('logTime'), entry: entry.partial().extend({ date, minutes }) }),
  z.strictObject({ op: z.literal('updateTime'), id, expectedRevision, entry: entry.partial() }),
  z.strictObject({ op: z.literal('setTimeMinutes'), id, expectedRevision, minutes }),
  z.strictObject({ op: z.literal('removeTime'), id, expectedRevision }),
  z.strictObject({ op: z.literal('copyWeek'), from: date, to: date, copyMinutes: z.boolean().optional() }),
  z.strictObject({ op: z.literal('setTimer'), timer }),
  z.strictObject({ op: z.literal('logExpense'), expense: logExpenseInput }),
  z.strictObject({ op: z.literal('updateExpense'), id, expectedRevision, expense: updateExpenseInput }),
  z.strictObject({ op: z.literal('removeExpense'), id, expectedRevision }),
  z.strictObject({
    op: z.literal('draftInvoice'),
    clientId: id.nullable(),
    entryIds: z.array(id).refine(unique, 'duplicate entry').optional(),
    expenseIds: z.array(id).refine(unique, 'duplicate expense').optional(),
    expenseRevisions: z.record(id, revision).optional(),
    format: z.enum(['detailed', 'grouped', 'simple']).optional(),
    explicitRateCents: rateCents.optional(),
    ...invoiceInput,
  }),
  z.strictObject({
    op: z.literal('editDraft'),
    id,
    expectedRevision,
    expenseIds: z.array(id).refine(unique, 'duplicate expense').optional(),
    ...invoiceInput,
  }),
  z.strictObject({
    op: z.enum(['discardInvoice', 'issueInvoice']),
    id,
    expectedRevision: revision.optional(),
  }),
  z.strictObject({
    op: z.literal('recordPayment'),
    invoiceId: id,
    expectedRevision: revision.optional(),
    amountCents: integer.optional(),
    paidAt: date.optional(),
    method: paymentMethod.optional(),
    note: text.optional(),
  }),
  z.strictObject({ op: z.literal('deletePayment'), id, invoiceId: id.optional() }),
  z.strictObject({
    op: z.literal('setInvoicePaymentLink'),
    id,
    paymentLinkMode,
    paymentUrl: paymentUrlOptional,
  }),
  z.strictObject({ op: z.literal('setInvoiceRemindersPaused'), id, paused: z.boolean() }),
  z.strictObject({ op: z.enum(['markSent', 'invoiceLink', 'invoiceRevoke', 'duplicateInvoice']), id }),
  z.strictObject({ op: z.literal('draftEstimate'), clientId: id.nullable(), ...estimateInput }),
  z.strictObject({ op: z.literal('editEstimate'), id, expectedRevision, ...estimateInput }),
  z.strictObject({
    op: z.enum(['sendEstimate', 'reopenEstimate', 'convertEstimateToInvoice', 'deleteEstimate']),
    id,
    expectedRevision: revision.optional(),
  }),
  z.strictObject({
    op: z.literal('recordEstimateResponse'),
    id,
    expectedRevision,
    status: z.enum(['accepted', 'changes_requested', 'declined']),
    responderName: z.string().max(200).optional(),
    responseNote: z.string().max(2000).optional(),
  }),
  z.strictObject({ op: z.enum(['estimateLink', 'estimateRevoke']), id }),
  z.strictObject({
    op: z.literal('createRecurring'),
    clientId: id.nullable(),
    ...recurringConfigInput,
    ...recurringTemplateInput,
  }),
  z.strictObject({
    op: z.literal('updateRecurring'),
    id,
    expectedRevision,
    ...recurringConfigInput,
    ...recurringTemplateInput,
  }),
  z.strictObject({
    op: z.literal('setRecurringActive'),
    id,
    expectedRevision,
    active: z.boolean(),
    nextRunDate: recurringDate.optional(),
    missed: z.enum(['skip', 'run']).optional(),
  }),
  z.strictObject({ op: z.literal('runRecurringNow'), id, expectedRevision }),
  z.strictObject({ op: z.literal('deleteRecurring'), id, expectedRevision: revision.optional() }),
])

export const BACKUP_FORMAT = 'wavebook.backup'
export const BACKUP_VERSION = 7
const backupExpense = z.strictObject({
  id,
  revision,
  date,
  vendor: expenseVendor,
  category: expenseCategory,
  description: text,
  amountCents: expenseAmountCents,
  taxCents: expenseTaxCents,
  currency,
  clientId: id.nullable(),
  projectId: id.nullable(),
  billable,
  invoiceId: id.nullable(),
  mileage: mileageDetail.nullable(),
  receiptRef,
})
const backupInvoiceBase = invoiceFields.extend({
  id,
  revision,
  clientId: id.nullable(),
  status: z.enum(['draft', 'issued']),
  number: z.string().trim().min(1).max(100).optional(),
  issuedAt: timestamp.optional(),
  sentAt: timestamp.optional(),
  design: storedDesignSchema,
  amountCents: integer,
  entryIds: z.array(id),
})
const backupEstimate = invoiceFields.extend({
  id,
  revision,
  clientId: id.nullable(),
  status: estimateStatus,
  number: z.string().trim().min(1).max(100).optional(),
  sentAt: timestamp.optional(),
  respondedAt: timestamp.optional(),
  responderName: z.string().max(200).optional(),
  responseSource: estimateResponseSource.optional(),
  responseNote: z.string().max(2000).optional(),
  convertedInvoiceId: id.nullable(),
  design: storedEstimateDesignSchema,
  amountCents: integer,
})
const backupRecurringSchedule = z.strictObject({
  id,
  revision,
  clientId: id.nullable(),
  client: label,
  cadence: recurringCadence,
  anchorDay: z.int().min(1).max(31).nullable(),
  nextRunDate: recurringDate,
  endCondition: recurringEndCondition,
  mode: recurringMode,
  paymentTerms: recurringPaymentTerms,
  active: z.boolean(),
  currency,
  showHours: z.boolean(),
  businessNameOverride: label.nullable(),
  businessOverride: text.nullable(),
  detailsOverride: text.nullable(),
  billToOverride: z.string().max(12_000).nullable(),
  template: storedRecurringTemplateSchema,
})
const backupRecurringRun = z.strictObject({
  scheduleId: id,
  runDate: date,
  invoiceId: id.nullable(),
  executedAt: timestamp,
})
export const backupSchema = z.strictObject({
  format: z.literal(BACKUP_FORMAT),
  version: z.literal(BACKUP_VERSION),
  revision: integer,
  invoiceSeq: integer,
  estimateSeq: integer,
  clients: z.array(client.extend({ id })),
  projects: z.array(project.extend({ id })),
  services: z.array(service.extend({ id })),
  entries: z.array(entry.extend({ id, revision, invoiceId: id.nullable() })),
  expenses: z.array(backupExpense),
  timer,
  billing,
  invoices: z.array(
    backupInvoiceBase.extend({
      paymentLinkMode,
      paymentUrl: paymentUrlOptional,
      remindersPaused: z.boolean(),
      consumedReminders: z.array(consumedReminderStep),
      expenseIds: z.array(id),
      payments: z.array(invoicePayment),
    }),
  ),
  estimates: z.array(backupEstimate),
  recurringSchedules: z.array(backupRecurringSchedule),
  recurringRuns: z.array(backupRecurringRun),
})
const backupV6Schema = z.strictObject({
  format: z.literal(BACKUP_FORMAT),
  version: z.literal(6),
  revision: integer,
  invoiceSeq: integer,
  estimateSeq: integer,
  clients: z.array(client.extend({ id })),
  projects: z.array(project.extend({ id })),
  services: z.array(service.extend({ id })),
  entries: z.array(entry.extend({ id, revision, invoiceId: id.nullable() })),
  expenses: z.array(backupExpense),
  timer,
  billing: billingV6,
  invoices: z.array(backupInvoiceBase.extend({ expenseIds: z.array(id), payments: z.array(invoicePayment) })),
  estimates: z.array(backupEstimate),
  recurringSchedules: z.array(backupRecurringSchedule),
  recurringRuns: z.array(backupRecurringRun),
})
const backupV5Schema = z.strictObject({
  format: z.literal(BACKUP_FORMAT),
  version: z.literal(5),
  revision: integer,
  invoiceSeq: integer,
  estimateSeq: integer,
  clients: z.array(client.extend({ id })),
  projects: z.array(project.extend({ id })),
  services: z.array(service.extend({ id })),
  entries: z.array(entry.extend({ id, revision, invoiceId: id.nullable() })),
  timer,
  billing: billingV5,
  invoices: z.array(backupInvoiceBase.extend({ payments: z.array(invoicePayment) })),
  estimates: z.array(backupEstimate),
  recurringSchedules: z.array(backupRecurringSchedule),
  recurringRuns: z.array(backupRecurringRun),
})
const backupV4Schema = z.strictObject({
  format: z.literal(BACKUP_FORMAT),
  version: z.literal(4),
  revision: integer,
  invoiceSeq: integer,
  clients: z.array(client.extend({ id })),
  projects: z.array(project.extend({ id })),
  services: z.array(service.extend({ id })),
  entries: z.array(entry.extend({ id, revision, invoiceId: id.nullable() })),
  timer,
  billing: legacyBilling,
  invoices: z.array(backupInvoiceBase.extend({ payments: z.array(invoicePayment) })),
})
const backupV3Schema = z.strictObject({
  format: z.literal(BACKUP_FORMAT),
  version: z.literal(3),
  revision: integer,
  invoiceSeq: integer,
  clients: z.array(client.extend({ id })),
  projects: z.array(legacyProject.extend({ id })),
  services: z.array(service.extend({ id })),
  entries: z.array(entry.extend({ id, revision, invoiceId: id.nullable() })),
  timer,
  billing: legacyBilling,
  invoices: z.array(
    backupInvoiceBase.extend({
      paidAt: z.union([date, timestamp]).optional(),
      paymentNote: text.optional(),
    }),
  ),
})
export const backupInputSchema = z.discriminatedUnion('version', [
  backupSchema,
  backupV6Schema,
  backupV5Schema,
  backupV4Schema,
  backupV3Schema,
])
export type Backup = z.infer<typeof backupSchema>
type BackupV6 = z.infer<typeof backupV6Schema>
type BackupV5 = z.infer<typeof backupV5Schema>
type BackupV4 = z.infer<typeof backupV4Schema>
type BackupV3 = z.infer<typeof backupV3Schema>

function upgradeV3ToV4(raw: BackupV3): BackupV4 {
  return {
    ...raw,
    version: 4,
    projects: raw.projects.map((p) => ({ ...p, budgetType: 'none', budgetValue: 0 })),
    invoices: raw.invoices.map(({ paidAt, paymentNote, ...inv }, index) => {
      if (inv.status === 'draft' && (paidAt || paymentNote))
        throw new InputError('Invalid backup: unexpected draft status fields')
      return {
        ...inv,
        payments:
          inv.status === 'issued' && paidAt
            ? [
                {
                  id: `pm_${index + 1}_${inv.id.slice(0, 80)}`,
                  invoiceId: inv.id,
                  amountCents: inv.amountCents,
                  paidAt: paidAt.slice(0, 10),
                  method: '',
                  note: paymentNote ?? '',
                },
              ]
            : [],
      }
    }),
  }
}

function upgradeV4ToV5(raw: BackupV4): BackupV5 {
  return {
    ...raw,
    version: 5,
    estimateSeq: 0,
    billing: {
      ...raw.billing,
      estimatePrefix: DEFAULT_BILLING.estimatePrefix,
      defaultEstimateValidDays: DEFAULT_BILLING.defaultEstimateValidDays,
    },
    estimates: [],
    recurringSchedules: [],
    recurringRuns: [],
  }
}

function upgradeV5ToV6(raw: BackupV5): BackupV6 {
  return {
    ...raw,
    version: 6,
    expenses: [],
    billing: {
      ...raw.billing,
      defaultMileageUnit: DEFAULT_BILLING.defaultMileageUnit,
      defaultMileageRateMills: DEFAULT_BILLING.defaultMileageRateMills,
    },
    invoices: raw.invoices.map((inv) => ({ ...inv, expenseIds: [] })),
  }
}

function upgradeV6ToV7(raw: BackupV6): Backup {
  return {
    ...raw,
    version: 7,
    billing: {
      ...raw.billing,
      defaultPaymentUrl: DEFAULT_BILLING.defaultPaymentUrl,
      emailFrom: DEFAULT_BILLING.emailFrom,
      emailReplyTo: DEFAULT_BILLING.emailReplyTo,
      reminders: { ...DEFAULT_REMINDERS, daysAfterDue: [...DEFAULT_REMINDERS.daysAfterDue] },
    },
    invoices: raw.invoices.map((inv) => ({
      ...inv,
      paymentLinkMode: 'inherit',
      paymentUrl: '',
      remindersPaused: false,
      consumedReminders: [],
    })),
  }
}

export function parseBackup(value: unknown): Backup {
  const raw = parse(backupInputSchema, value, 'backup')
  if (raw.version === 3) return upgradeV6ToV7(upgradeV5ToV6(upgradeV4ToV5(upgradeV3ToV4(raw))))
  if (raw.version === 4) return upgradeV6ToV7(upgradeV5ToV6(upgradeV4ToV5(raw)))
  if (raw.version === 5) return upgradeV6ToV7(upgradeV5ToV6(raw))
  if (raw.version === 6) return upgradeV6ToV7(raw)
  return raw
}
export function parse<T>(schema: z.ZodType<T>, value: unknown, label: string): T {
  const r = schema.safeParse(value)
  if (r.success) return r.data
  const issue = r.error.issues[0]
  const path = issue?.path.length ? `${issue.path.join('.')}: ` : ''
  throw new InputError(`Invalid ${label}: ${path}${issue?.message ?? 'is invalid'}`)
}

export function parseCommand(value: unknown): { requestId: string; action: Action } {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new InputError('Invalid command: expected an object')
  const { requestId, ...rest } = value as Record<string, unknown>
  return {
    requestId: parse(requestIdSchema, requestId, 'requestId'),
    action: parse(actionSchema, rest, 'command'),
  }
}

// ---- Migrations ----

export const MIGRATIONS: string[][] = [
  [
    `CREATE TABLE wb_meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL)`,
    `CREATE TABLE wb_clients (id TEXT PRIMARY KEY, name TEXT NOT NULL, rate_cents INTEGER NOT NULL, currency TEXT NOT NULL)`,
    `CREATE TABLE wb_projects (client_id TEXT NOT NULL REFERENCES wb_clients(id) ON DELETE CASCADE, name TEXT NOT NULL, position INTEGER NOT NULL, PRIMARY KEY (client_id, name))`,
    `CREATE TABLE wb_columns (id TEXT PRIMARY KEY, label TEXT NOT NULL, type TEXT NOT NULL CHECK (type IN ('text','number','url')), archived INTEGER NOT NULL DEFAULT 0, position INTEGER NOT NULL)`,
    `CREATE TABLE wb_entries (id TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES wb_clients(id), date TEXT NOT NULL, description TEXT NOT NULL, minutes INTEGER NOT NULL CHECK (minutes > 0), project TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', revision INTEGER NOT NULL)`,
    `CREATE INDEX wb_entries_client_date ON wb_entries (client_id, date)`,
    `CREATE TABLE wb_entry_prs (entry_id TEXT NOT NULL REFERENCES wb_entries(id) ON DELETE CASCADE, position INTEGER NOT NULL, url TEXT NOT NULL, PRIMARY KEY (entry_id, position))`,
    `CREATE TABLE wb_entry_fields (entry_id TEXT NOT NULL REFERENCES wb_entries(id) ON DELETE CASCADE, column_id TEXT NOT NULL REFERENCES wb_columns(id), value TEXT NOT NULL, PRIMARY KEY (entry_id, column_id))`,
    `CREATE TABLE wb_publications (id TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES wb_clients(id), month TEXT NOT NULL, version INTEGER NOT NULL, published_at TEXT NOT NULL, column_ids TEXT NOT NULL, report TEXT NOT NULL, UNIQUE (client_id, month, version))`,
    `CREATE TABLE wb_manifest (publication_id TEXT NOT NULL REFERENCES wb_publications(id), entry_id TEXT NOT NULL, revision INTEGER NOT NULL, minutes INTEGER NOT NULL, PRIMARY KEY (publication_id, entry_id))`,
    `CREATE TABLE wb_links (id TEXT PRIMARY KEY, publication_id TEXT NOT NULL REFERENCES wb_publications(id), digest TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, revoked_at TEXT)`,
    `CREATE TABLE wb_invoices (id TEXT PRIMARY KEY, publication_id TEXT NOT NULL REFERENCES wb_publications(id), status TEXT NOT NULL CHECK (status IN ('draft','issued')), number TEXT UNIQUE, issued_at TEXT, currency TEXT NOT NULL, rate_cents INTEGER NOT NULL, minutes INTEGER NOT NULL, amount_cents INTEGER NOT NULL, show_hours INTEGER NOT NULL, business TEXT NOT NULL, details TEXT NOT NULL)`,
    `CREATE UNIQUE INDEX wb_invoices_one_draft ON wb_invoices (publication_id) WHERE status = 'draft'`,
    `CREATE TABLE wb_claims (entry_id TEXT PRIMARY KEY REFERENCES wb_entries(id), invoice_id TEXT NOT NULL REFERENCES wb_invoices(id) ON DELETE CASCADE)`,
    `CREATE TABLE wb_receipts (request_id TEXT PRIMARY KEY, op TEXT NOT NULL, fingerprint TEXT NOT NULL, result_id TEXT NOT NULL)`,
  ],
  [
    `CREATE TABLE wb_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
    `CREATE TABLE wb_services (id TEXT PRIMARY KEY, name TEXT NOT NULL, rate_cents INTEGER NOT NULL DEFAULT 0, billable INTEGER NOT NULL DEFAULT 1, archived INTEGER NOT NULL DEFAULT 0)`,
    `ALTER TABLE wb_clients ADD COLUMN email TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE wb_clients ADD COLUMN billing_address TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE wb_clients ADD COLUMN payment_terms_days INTEGER`,
    `ALTER TABLE wb_clients ADD COLUMN archived INTEGER NOT NULL DEFAULT 0`,
    `CREATE TABLE wb_projects_v2 (
      id TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES wb_clients(id) ON DELETE CASCADE, name TEXT NOT NULL,
      billing_method TEXT NOT NULL DEFAULT 'client_rate' CHECK (billing_method IN ('client_rate','project_rate','service_rate','flat_rate')),
      rate_cents INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0, UNIQUE (client_id, name))`,
    `INSERT INTO wb_projects_v2 (id, client_id, name) SELECT 'proj_' || rowid, client_id, name FROM wb_projects ORDER BY client_id, position`,
    `DROP TABLE wb_projects`,
    `ALTER TABLE wb_projects_v2 RENAME TO wb_projects`,
    // Detach claims before either parent is replaced. Foreign keys stay enabled throughout.
    `CREATE TABLE wb_claims_tmp AS SELECT entry_id, invoice_id FROM wb_claims ORDER BY rowid`,
    `DROP TABLE wb_claims`,
    `DROP TABLE wb_links`,
    `DROP TABLE wb_manifest`,
    `DROP TABLE wb_entry_prs`,
    `DROP TABLE wb_entry_fields`,
    `DROP TABLE wb_columns`,
    `CREATE TABLE wb_time_entries (
      id TEXT PRIMARY KEY, client_id TEXT REFERENCES wb_clients(id), project_id TEXT REFERENCES wb_projects(id),
      service_id TEXT REFERENCES wb_services(id), date TEXT NOT NULL, minutes INTEGER CHECK (minutes >= 0),
      note TEXT NOT NULL DEFAULT '', billable INTEGER NOT NULL DEFAULT 1, revision INTEGER NOT NULL DEFAULT 1)`,
    `CREATE INDEX wb_time_date ON wb_time_entries (date)`,
    `CREATE INDEX wb_time_client_date ON wb_time_entries (client_id, date)`,
    `INSERT INTO wb_time_entries (id, client_id, project_id, date, minutes, note, revision)
      SELECT e.id, e.client_id, p.id, e.date, e.minutes,
        e.description || CASE WHEN trim(e.note) = '' THEN '' ELSE char(10) || e.note END, e.revision
      FROM wb_entries e LEFT JOIN wb_projects p ON p.client_id=e.client_id AND p.name=e.project ORDER BY e.rowid`,
    `DROP TABLE wb_entries`,
    `CREATE TABLE wb_invoices_v2 (
      id TEXT PRIMARY KEY, client_id TEXT REFERENCES wb_clients(id), client_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('draft','issued')), number TEXT UNIQUE, issued_at TEXT, sent_at TEXT,
      paid_at TEXT, payment_note TEXT NOT NULL DEFAULT '', currency TEXT NOT NULL, show_hours INTEGER NOT NULL DEFAULT 1,
      business TEXT NOT NULL DEFAULT '', details TEXT NOT NULL DEFAULT '', design TEXT NOT NULL,
      amount_cents INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1)`,
    `INSERT INTO wb_invoices_v2 (id,client_id,client_name,status,number,issued_at,currency,show_hours,business,details,design,amount_cents)
      SELECT i.id, c.id, coalesce(json_extract(p.report,'$.client'),c.name), i.status, i.number, i.issued_at, i.currency, i.show_hours, i.business, i.details,
        json_object('template','plain','font','sans','accent','#1e293b','headerStyle','plain','logoDataUrl','',
          'title','Invoice','subtitle','','businessName','','fromLabel','From','billToLabel','Bill to',
          'billTo',coalesce(json_extract(p.report,'$.client'),c.name),'customNumber','','poNumber','',
          'issueDate',coalesce(substr(i.issued_at,1,10),''),'dueDate','','showUnit',json('true'),
          'columnLabels',json_object('description','Description','quantity','Quantity','rate','Rate','amount','Amount'),
          'lineItems',json_array(json_object('id','line_1','title','Time Tracking Services','description',p.month,
            'quantity',i.minutes/60.0,'minutes',i.minutes,'unit','hrs','rateCents',i.rate_cents,'amountOverrideCents',i.amount_cents)),
          'discount',json_object('type','none','value',0,'label','Discount'),
          'tax',json_object('rate',0,'label','Tax','taxNumber',''),
          'detailsLabel','Payment details','notesLabel','Notes','notes','','totalLabel','Total','footer',''), i.amount_cents
      FROM wb_invoices i JOIN wb_publications p ON p.id=i.publication_id JOIN wb_clients c ON c.id=p.client_id ORDER BY i.rowid`,
    `DROP TABLE wb_invoices`,
    `ALTER TABLE wb_invoices_v2 RENAME TO wb_invoices`,
    `DROP TABLE wb_publications`,
    `CREATE TABLE wb_claims (entry_id TEXT PRIMARY KEY REFERENCES wb_time_entries(id), invoice_id TEXT NOT NULL REFERENCES wb_invoices(id) ON DELETE CASCADE)`,
    `INSERT INTO wb_claims SELECT entry_id, invoice_id FROM wb_claims_tmp ORDER BY rowid`,
    `DROP TABLE wb_claims_tmp`,
    `CREATE TABLE wb_invoice_links (id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL REFERENCES wb_invoices(id) ON DELETE CASCADE, digest TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, revoked_at TEXT)`,
    `CREATE UNIQUE INDEX wb_invoice_active_link ON wb_invoice_links (invoice_id) WHERE revoked_at IS NULL`,
  ],
  [
    `CREATE TABLE wb_invoice_payments (
      id TEXT PRIMARY KEY,
      invoice_id TEXT NOT NULL REFERENCES wb_invoices(id) ON DELETE CASCADE,
      amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
      paid_at TEXT NOT NULL,
      method TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '')`,
    `CREATE INDEX wb_invoice_payments_invoice ON wb_invoice_payments (invoice_id, paid_at)`,
    `INSERT INTO wb_invoice_payments (id, invoice_id, amount_cents, paid_at, method, note)
      SELECT 'pm_' || rowid || '_' || substr(id, 1, 80), id, amount_cents, substr(paid_at, 1, 10), '', COALESCE(payment_note, '')
      FROM wb_invoices
      WHERE status = 'issued' AND paid_at IS NOT NULL AND paid_at <> ''
      ORDER BY rowid`,
    `ALTER TABLE wb_invoices DROP COLUMN paid_at`,
    `ALTER TABLE wb_invoices DROP COLUMN payment_note`,
    `ALTER TABLE wb_projects ADD COLUMN budget_type TEXT NOT NULL DEFAULT 'none'`,
    `ALTER TABLE wb_projects ADD COLUMN budget_value INTEGER NOT NULL DEFAULT 0 CHECK (budget_value >= 0)`,
  ],
  [
    `CREATE TABLE wb_estimates (
      id TEXT PRIMARY KEY,
      client_id TEXT REFERENCES wb_clients(id),
      client_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('draft','sent','accepted','changes_requested','declined')),
      number TEXT UNIQUE,
      sent_at TEXT,
      responded_at TEXT,
      responder_name TEXT NOT NULL DEFAULT '',
      response_source TEXT CHECK (response_source IS NULL OR response_source IN ('client','owner')),
      response_note TEXT NOT NULL DEFAULT '',
      converted_invoice_id TEXT UNIQUE REFERENCES wb_invoices(id) ON DELETE SET NULL,
      currency TEXT NOT NULL,
      show_hours INTEGER NOT NULL DEFAULT 1,
      business TEXT NOT NULL DEFAULT '',
      details TEXT NOT NULL DEFAULT '',
      design TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1)`,
    `CREATE TABLE wb_estimate_links (
      id TEXT PRIMARY KEY,
      estimate_id TEXT NOT NULL REFERENCES wb_estimates(id) ON DELETE CASCADE,
      digest TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      revoked_at TEXT)`,
    `CREATE UNIQUE INDEX wb_estimate_active_link ON wb_estimate_links (estimate_id) WHERE revoked_at IS NULL`,
    `CREATE TABLE wb_recurring_schedules (
      id TEXT PRIMARY KEY,
      client_id TEXT REFERENCES wb_clients(id),
      client_name TEXT NOT NULL DEFAULT '',
      cadence TEXT NOT NULL CHECK (cadence IN ('weekly','biweekly','monthly','quarterly','yearly')),
      anchor_day INTEGER CHECK (anchor_day IS NULL OR anchor_day BETWEEN 1 AND 31),
      next_run_date TEXT NOT NULL,
      end_type TEXT NOT NULL CHECK (end_type IN ('never','after_count','on_date')),
      end_max_runs INTEGER CHECK (end_max_runs IS NULL OR end_max_runs >= 1),
      end_date TEXT,
      mode TEXT NOT NULL CHECK (mode IN ('auto_draft','auto_issue')),
      payment_terms_mode TEXT NOT NULL DEFAULT 'default' CHECK (payment_terms_mode IN ('default','days','none')),
      payment_terms_days INTEGER CHECK (payment_terms_days IS NULL OR payment_terms_days BETWEEN 0 AND 3650),
      active INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0, 1)),
      attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
      retry_at_ms INTEGER,
      last_error TEXT NOT NULL DEFAULT '',
      currency TEXT NOT NULL,
      show_hours INTEGER NOT NULL DEFAULT 1,
      business_name_override TEXT,
      business_override TEXT,
      details_override TEXT,
      bill_to_override TEXT,
      template TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1)`,
    `CREATE INDEX wb_recurring_active_next ON wb_recurring_schedules (active, next_run_date)`,
    `CREATE TABLE wb_recurring_runs (
      schedule_id TEXT NOT NULL REFERENCES wb_recurring_schedules(id) ON DELETE CASCADE,
      run_date TEXT NOT NULL,
      invoice_id TEXT REFERENCES wb_invoices(id) ON DELETE SET NULL,
      executed_at TEXT NOT NULL,
      PRIMARY KEY (schedule_id, run_date))`,
    `CREATE INDEX wb_recurring_runs_invoice ON wb_recurring_runs (invoice_id)`,
  ],
  [
    `CREATE TABLE wb_expenses (
      id TEXT PRIMARY KEY,
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
      date TEXT NOT NULL,
      vendor TEXT NOT NULL CHECK (length(trim(vendor)) > 0),
      category TEXT NOT NULL CHECK (length(trim(category)) > 0),
      description TEXT NOT NULL DEFAULT '',
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      tax_cents INTEGER NOT NULL DEFAULT 0 CHECK (tax_cents >= 0 AND tax_cents <= amount_cents),
      currency TEXT NOT NULL CHECK (length(currency) = 3),
      client_id TEXT REFERENCES wb_clients(id),
      project_id TEXT REFERENCES wb_projects(id),
      billable INTEGER NOT NULL DEFAULT 0 CHECK (billable IN (0, 1)),
      mileage_distance_hundredths INTEGER,
      mileage_unit TEXT,
      mileage_rate_mills INTEGER,
      receipt_ref TEXT NOT NULL DEFAULT '',
      CHECK (billable = 0 OR client_id IS NOT NULL),
      CHECK (project_id IS NULL OR client_id IS NOT NULL),
      CHECK (
        (mileage_distance_hundredths IS NULL AND mileage_unit IS NULL AND mileage_rate_mills IS NULL)
        OR (
          mileage_distance_hundredths IS NOT NULL AND mileage_distance_hundredths > 0
          AND mileage_unit IS NOT NULL AND mileage_unit IN ('mi', 'km')
          AND mileage_rate_mills IS NOT NULL AND mileage_rate_mills > 0
          AND tax_cents = 0
        )
      )
    )`,
    `CREATE INDEX wb_expenses_date ON wb_expenses (date)`,
    `CREATE INDEX wb_expenses_client_date ON wb_expenses (client_id, date)`,
    `CREATE INDEX wb_expenses_category_date ON wb_expenses (category, date)`,
    `CREATE TABLE wb_expense_claims (
      expense_id TEXT PRIMARY KEY REFERENCES wb_expenses(id),
      invoice_id TEXT NOT NULL REFERENCES wb_invoices(id) ON DELETE CASCADE
    )`,
    `CREATE INDEX wb_expense_claims_invoice ON wb_expense_claims (invoice_id)`,
    `CREATE TABLE wb_mcp_consents (
      client_id TEXT PRIMARY KEY,
      consent_version INTEGER NOT NULL CHECK (consent_version >= 1),
      consented_at TEXT NOT NULL
    )`,
  ],
  [
    `CREATE TABLE wb_client_links (
      id TEXT PRIMARY KEY,
      client_id TEXT NOT NULL REFERENCES wb_clients(id) ON DELETE CASCADE,
      digest TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      revoked_at TEXT
    )`,
    `CREATE UNIQUE INDEX wb_client_active_link ON wb_client_links (client_id) WHERE revoked_at IS NULL`,
    `ALTER TABLE wb_invoices ADD COLUMN payment_link_mode TEXT NOT NULL DEFAULT 'inherit' CHECK (payment_link_mode IN ('inherit','none','custom'))`,
    `ALTER TABLE wb_invoices ADD COLUMN payment_url TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE wb_invoices ADD COLUMN reminders_paused INTEGER NOT NULL DEFAULT 0 CHECK (reminders_paused IN (0, 1))`,
    `CREATE TABLE wb_email_deliveries (
      id TEXT PRIMARY KEY,
      request_id TEXT UNIQUE,
      document_kind TEXT NOT NULL CHECK (document_kind IN ('invoice','estimate')),
      document_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('manual_send','overdue_reminder')),
      recipient TEXT NOT NULL,
      subject TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending','sent','failed','unknown')),
      payload_sha256 TEXT NOT NULL DEFAULT '',
      claim_id TEXT,
      first_attempt_at TEXT,
      claimed_at TEXT,
      provider_id TEXT NOT NULL DEFAULT '',
      error_message TEXT NOT NULL DEFAULT '',
      reminder_step INTEGER CHECK (reminder_step IS NULL OR reminder_step BETWEEN 1 AND 90),
      created_at TEXT NOT NULL,
      sent_at TEXT
    )`,
    `CREATE INDEX wb_email_deliveries_doc ON wb_email_deliveries (document_kind, document_id, created_at DESC)`,
    `CREATE INDEX wb_email_deliveries_daily ON wb_email_deliveries (kind, status, created_at)`,
    `CREATE TABLE wb_invoice_reminders (
      id TEXT PRIMARY KEY,
      invoice_id TEXT NOT NULL REFERENCES wb_invoices(id) ON DELETE CASCADE,
      due_date TEXT NOT NULL,
      reminder_step INTEGER NOT NULL CHECK (reminder_step BETWEEN 1 AND 90),
      status TEXT NOT NULL CHECK (status IN ('pending','sent','failed','unknown','cancelled')),
      attempt_count INTEGER NOT NULL DEFAULT 1 CHECK (attempt_count >= 0),
      had_ambiguous_attempt INTEGER NOT NULL DEFAULT 0 CHECK (had_ambiguous_attempt IN (0, 1)),
      recipient TEXT NOT NULL DEFAULT '',
      expected_balance_cents INTEGER NOT NULL DEFAULT 0 CHECK (expected_balance_cents >= 0),
      idempotency_key TEXT NOT NULL DEFAULT '',
      payload_json TEXT NOT NULL DEFAULT '',
      claim_id TEXT,
      first_attempt_at TEXT NOT NULL,
      claimed_at TEXT NOT NULL,
      next_attempt_at TEXT,
      sent_at TEXT,
      provider_id TEXT NOT NULL DEFAULT '',
      last_error TEXT NOT NULL DEFAULT '',
      UNIQUE (invoice_id, due_date, reminder_step)
    )`,
    `CREATE INDEX wb_invoice_reminders_pending ON wb_invoice_reminders (status, next_attempt_at)`,
  ],
]
/** Deterministic JSON with sorted keys, used as the request fingerprint. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    return `{${Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}
