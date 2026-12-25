import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { z } from 'zod'
import { buildBusinessReport, REPORT_CATALOG, type BusinessReportKind } from '../lib/analytics'
import { rangePreset } from '../lib/date-ranges'
import { expenseDisplayStatus, expenseLookup, expenseStatus, normalizeCategory } from '../lib/expense'
import {
  buildInitialDesign,
  buildInitialEstimateDesign,
  computeInvoiceTotals,
  estimateDisplayStatus,
  invoiceDisplayStatus,
  invoicePaymentSummary,
  isLineTaxable,
  resolveInvoiceDesign,
} from '../lib/invoice'
import {
  MCP_CONSENT_VERSION,
  type BillingProfile,
  type Command,
  type Estimate,
  type Expense,
  type ExpensePricingInput,
  type Invoice,
  type InvoiceDesign,
  type TimeEntry,
} from '../lib/types'
import { InputError, type Store } from './store'
import { designSchema } from './store-schema'

export { MCP_CONSENT_VERSION } from '../lib/types'

const id = z.string().min(1)
const includeArchived = z.boolean().optional()
const range = { from: z.iso.date().optional(), to: z.iso.date().optional() }
const reportDate = z.union([z.iso.date(), z.literal('')]).optional()
const requestId = z
  .string()
  .optional()
  .describe(
    'Unique ID for this write. Strongly recommended for idempotent retries; reuse only with identical arguments.',
  )
const edit = { id, expectedRevision: z.int().positive(), requestId }
const time = {
  clientId: id.nullable().optional(),
  projectId: id.nullable().optional(),
  serviceId: id.nullable().optional(),
  date: z.iso.date().optional(),
  minutes: z
    .union([z.int().nonnegative(), z.literal('')])
    .nullable()
    .optional(),
  note: z.string().optional(),
  billable: z.boolean().optional(),
  requestId,
}
const mileageSchema = z.strictObject({
  distanceHundredths: z.int().positive(),
  unit: z.enum(['mi', 'km']),
  rateMills: z.int().positive(),
})
const line = designSchema.shape.lineItems.element
  .pick({
    id: true,
    title: true,
    description: true,
    quantity: true,
    unit: true,
    rateCents: true,
    taxable: true,
  })
  .partial({ id: true, description: true, unit: true, taxable: true })
const customization = designSchema
  .pick({
    billTo: true,
    notes: true,
    footer: true,
    title: true,
    subtitle: true,
    customNumber: true,
    poNumber: true,
    issueDate: true,
    dueDate: true,
    showUnit: true,
    template: true,
    font: true,
    accent: true,
    headerStyle: true,
  })
  .extend({
    business: z.string(),
    details: z.string(),
    currency: z.string().regex(/^[A-Z]{3}$/),
    showHours: z.boolean(),
    lineItems: z.array(line).min(1),
    discount: z.strictObject(designSchema.shape.discount.shape).partial(),
    tax: designSchema.shape.tax.partial(),
  })
  .partial()

const reportKindSchema = z.enum(
  REPORT_CATALOG.map((r) => r.id) as [BusinessReportKind, ...BusinessReportKind[]],
)
const invoiceStatusFilterSchema = z.enum([
  'all',
  'draft',
  'issued',
  'sent',
  'partial',
  'overdue',
  'outstanding',
  'paid',
])

function invoiceFields(changes: z.infer<typeof customization>, defaults: InvoiceDesign) {
  const { business, details, currency, showHours, lineItems, discount, tax, ...fields } = changes
  const design: Partial<InvoiceDesign> = { ...fields }
  if (discount) design.discount = { ...defaults.discount, ...discount }
  if (tax) design.tax = { ...defaults.tax, ...tax }
  if (lineItems) {
    design.lineItems = lineItems.map((item, i) => ({
      id: 'line_' + (i + 1),
      description: '',
      unit: '',
      ...item,
    }))
  }
  return { business, details, currency, showHours, design }
}

function formatSenderBlock({ businessName, businessDetails }: BillingProfile) {
  if (businessDetails.split('\n')[0].trim() === businessName.trim()) return businessDetails
  return [businessName, businessDetails].filter(Boolean).join('\n')
}

function withoutLogo<T extends { logoDataUrl: string }>({ logoDataUrl, ...fields }: T) {
  return { ...fields, hasLogo: !!logoDataUrl }
}

function timeStatus(entry: TimeEntry) {
  return entry.invoiceId ? 'billed' : entry.billable ? 'unbilled' : 'non-billable'
}

function inRange(date: string, from?: string, to?: string) {
  return (!from || date >= from) && (!to || date <= to)
}

function serializeExpense(expense: Expense, invoiceStatusMap: Map<string, { status: Invoice['status'] }>) {
  return {
    ...expense,
    status: expenseStatus(expense),
    displayStatus: expenseDisplayStatus(expense, invoiceStatusMap),
  }
}

function draftSummary(invoice: Invoice, today: string, includeExpenses: boolean) {
  return {
    id: invoice.id,
    revision: invoice.revision,
    status: invoice.status,
    displayStatus: invoiceDisplayStatus(invoice, today),
    amountCents: invoice.amountCents,
    currency: invoice.currency,
    dueDate: invoice.design.dueDate,
    client: invoice.client,
    entryIds: invoice.entryIds,
    ...(includeExpenses ? { expenseIds: invoice.expenseIds } : {}),
  }
}

function invoiceSummary(invoice: Invoice, today: string, includeExpenses: boolean) {
  const { entryIds, expenseIds, ...summary } = draftSummary(invoice, today, includeExpenses)
  const { customNumber, issueDate } = resolveInvoiceDesign(invoice)
  return {
    ...summary,
    number: invoice.number ?? null,
    customNumber,
    clientId: invoice.clientId,
    issueDate,
    paidAt: invoice.paidAt ?? null,
    paidTotalCents: invoice.paidTotalCents,
    balanceDueCents: invoice.status === 'issued' ? invoice.balanceDueCents : 0,
    paymentCount: invoice.payments.length,
    sentAt: invoice.sentAt ?? null,
    activeLink: invoice.activeLink,
    entryCount: entryIds.length,
    ...(includeExpenses && expenseIds ? { expenseCount: expenseIds.length } : {}),
  }
}

function estimateSummary(estimate: Estimate, today: string) {
  return {
    id: estimate.id,
    revision: estimate.revision,
    status: estimate.status,
    displayStatus: estimateDisplayStatus(estimate, today),
    number: estimate.number ?? null,
    customNumber: estimate.design.customNumber,
    clientId: estimate.clientId,
    client: estimate.client,
    currency: estimate.currency,
    amountCents: estimate.amountCents,
    issueDate: estimate.design.issueDate,
    validUntil: estimate.design.dueDate,
    sentAt: estimate.sentAt ?? null,
    respondedAt: estimate.respondedAt ?? null,
    responderName: estimate.responderName || null,
    responseSource: estimate.responseSource ?? null,
    convertedInvoiceId: estimate.convertedInvoiceId,
    activeLink: estimate.activeLink,
  }
}

function resolveEstimateDesign(estimate: Estimate) {
  return {
    ...estimate.design,
    billTo: estimate.design.billTo || estimate.client,
  }
}

const result = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] })
const failure = (error: string) => ({ ...result({ error }), isError: true })

type WriteCommand = Extract<
  Command,
  {
    op:
      | 'logTime'
      | 'updateTime'
      | 'draftInvoice'
      | 'editDraft'
      | 'logExpense'
      | 'updateExpense'
      | 'removeExpense'
      | 'draftEstimate'
  }
>

export async function tools(request: Request, store: Store, write: boolean, consentVersion = 1) {
  const server = new McpServer({ name: 'wavebook', version: '2.0.0' })
  const today = store.currentDate()
  const v2 = consentVersion >= MCP_CONSENT_VERSION

  server.registerTool(
    'list_clients',
    {
      description: 'List clients with billing details and rates. Archived clients are hidden by default.',
      inputSchema: { includeArchived },
    },
    ({ includeArchived }) =>
      result({
        clients: store
          .read()
          .clients.filter((c) => includeArchived || !c.archived)
          .map(({ activePortalLink: _activePortalLink, ...client }) => client),
      }),
  )
  server.registerTool(
    'list_projects',
    {
      description:
        'List projects, rates, and optional budgets (budgetValue is in minutes when budgetType is "hours", cents when "amount", and 0 when "none"), optionally for one client.',
      inputSchema: { clientId: id.optional(), includeArchived },
    },
    ({ clientId, includeArchived }) =>
      result({
        projects: store
          .read()
          .projects.filter((p) => (includeArchived || !p.archived) && (!clientId || p.clientId === clientId)),
      }),
  )
  server.registerTool(
    'list_services',
    { description: 'List services, rates and billable defaults.', inputSchema: { includeArchived } },
    ({ includeArchived }) =>
      result({ services: store.read().services.filter((s) => includeArchived || !s.archived) }),
  )
  server.registerTool(
    'list_time',
    {
      description:
        'List time and minute totals. Dates are inclusive. Omit clientId for all clients or pass null for internal time.',
      inputSchema: z.strictObject({
        ...range,
        month: z
          .string()
          .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
          .optional(),
        clientId: time.clientId,
        status: z.enum(['all', 'unbilled', 'billed', 'non-billable']).optional(),
      }),
    },
    ({ from, to, month, clientId, status = 'all' }) => {
      const entries = store
        .read()
        .entries.filter(
          (e) =>
            inRange(e.date, from, to) &&
            (!month || e.date.startsWith(month)) &&
            (clientId === undefined || e.clientId === clientId) &&
            (status === 'all' || timeStatus(e) === status),
        )
      let totalMinutes = 0
      let unbilledMinutes = 0
      for (const e of entries) {
        totalMinutes += e.minutes ?? 0
        if (timeStatus(e) === 'unbilled') unbilledMinutes += e.minutes ?? 0
      }
      return result({ entries, totalMinutes, unbilledMinutes })
    },
  )
  server.registerTool(
    'list_invoices',
    {
      description: 'List invoice summaries by client and display status.',
      inputSchema: {
        clientId: id.optional(),
        status: invoiceStatusFilterSchema.optional(),
      },
    },
    ({ clientId, status = 'all' }) =>
      result({
        invoices: store
          .read()
          .invoices.filter((i) => !clientId || i.clientId === clientId)
          .filter((i) => {
            if (status === 'all') return true
            const paymentState = invoicePaymentSummary(i).state
            if (status === 'partial') return paymentState === 'partial'
            if (status === 'outstanding') return i.status === 'issued' && paymentState !== 'paid'
            return invoiceDisplayStatus(i, today) === status
          })
          .map((i) => invoiceSummary(i, today, v2)),
      }),
  )
  server.registerTool(
    'get_invoice',
    { description: 'Get an invoice with design, totals and claimed entry IDs.', inputSchema: { id } },
    ({ id }) => {
      const invoice = store.read().invoices.find((i) => i.id === id)
      if (!invoice) return failure('Invoice not found.')
      const design = resolveInvoiceDesign(invoice)
      const latestPaymentNote = [...invoice.payments].reverse().find((p) => p.note.trim().length > 0)?.note
      const {
        expenseIds,
        paymentLinkMode: _paymentLinkMode,
        paymentUrl: _paymentUrl,
        remindersPaused: _remindersPaused,
        ...rest
      } = invoice
      const sanitizedDesign = v2
        ? withoutLogo(design)
        : withoutLogo({
            ...design,
            lineItems: design.lineItems.map((item) => {
              const { kind: _kind, expenseId: _expenseId, ...clean } = item
              return isLineTaxable(item) ? clean : { ...clean, taxable: false }
            }),
          })
      return result({
        ...rest,
        ...(v2 ? { expenseIds } : {}),
        balanceDueCents: invoice.status === 'issued' ? invoice.balanceDueCents : 0,
        ...(latestPaymentNote ? { paymentNote: latestPaymentNote } : {}),
        displayStatus: invoiceDisplayStatus(invoice, today),
        design: sanitizedDesign,
        totals: computeInvoiceTotals(design.lineItems, design.discount, design.tax),
      })
    },
  )
  server.registerTool(
    'get_billing_profile',
    { description: 'Get saved billing defaults and logo availability.', inputSchema: {} },
    () => {
      const {
        defaultPaymentUrl: _defaultPaymentUrl,
        emailFrom: _emailFrom,
        emailReplyTo: _emailReplyTo,
        reminders: _reminders,
        ...profile
      } = withoutLogo(store.read().billing)
      if (v2) return result(profile)
      const { defaultMileageUnit: _u, defaultMileageRateMills: _r, ...v1Profile } = profile
      return result(v1Profile)
    },
  )

  if (v2) {
    server.registerTool(
      'list_expenses',
      {
        description:
          'List expenses and mileage with per-currency totals computed over the full filtered set. Omit clientId for all, or pass null for business overhead.',
        inputSchema: z.strictObject({
          ...range,
          month: z
            .string()
            .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
            .optional(),
          clientId: id.nullable().optional(),
          category: z.string().max(100).optional(),
          status: z.enum(['all', 'unbilled', 'billed', 'non-billable']).optional(),
          currency: z
            .string()
            .regex(/^[A-Z]{3}$/)
            .optional(),
          q: z.string().max(200).optional(),
          limit: z.int().min(1).max(500).optional(),
          offset: z.int().min(0).optional(),
        }),
      },
      ({ from, to, month, clientId, category, status = 'all', currency, q, limit = 100, offset = 0 }) => {
        const state = store.read()
        const lookup = expenseLookup(state)
        const invoiceStatusMap = new Map(state.invoices.map((i) => [i.id, { status: i.status }]))
        const catKey = category ? normalizeCategory(category).toLowerCase() : ''
        const query = q?.trim().toLowerCase() ?? ''
        const matched = state.expenses.filter((e) => {
          if (!inRange(e.date, from, to)) return false
          if (month && !e.date.startsWith(month)) return false
          if (clientId !== undefined && e.clientId !== clientId) return false
          if (catKey && normalizeCategory(e.category).toLowerCase() !== catKey) return false
          if (status !== 'all' && expenseStatus(e) !== status) return false
          if (currency && e.currency !== currency) return false
          if (query) {
            const { client, project } = lookup(e)
            const hay = [
              e.vendor,
              e.category,
              e.description,
              e.receiptRef,
              client?.name ?? 'Overhead',
              project?.name ?? '',
            ]
            if (!hay.some((v) => v.toLowerCase().includes(query))) return false
          }
          return true
        })
        const totalsByCurrency: Record<
          string,
          {
            count: number
            totalCents: number
            taxCents: number
            unbilledCents: number
            billedCents: number
          }
        > = {}
        for (const e of matched) {
          const bucket = (totalsByCurrency[e.currency] ??= {
            count: 0,
            totalCents: 0,
            taxCents: 0,
            unbilledCents: 0,
            billedCents: 0,
          })
          bucket.count++
          bucket.totalCents += e.amountCents
          bucket.taxCents += e.taxCents
          const st = expenseStatus(e)
          if (st === 'unbilled') bucket.unbilledCents += e.amountCents
          if (st === 'billed') bucket.billedCents += e.amountCents
        }
        const page = matched.slice(offset, offset + limit).map((e) => serializeExpense(e, invoiceStatusMap))
        const truncated = offset + page.length < matched.length
        return result({
          expenses: page,
          totalCount: matched.length,
          truncated,
          nextOffset: truncated ? offset + page.length : null,
          totalsByCurrency,
        })
      },
    )

    server.registerTool(
      'get_expense',
      { description: 'Get one expense with billing and invoice display status.', inputSchema: { id } },
      ({ id }) => {
        const state = store.read()
        const expense = state.expenses.find((e) => e.id === id)
        if (!expense) return failure('Expense not found.')
        const invoiceStatusMap = new Map(state.invoices.map((i) => [i.id, { status: i.status }]))
        return result(serializeExpense(expense, invoiceStatusMap))
      },
    )

    server.registerTool(
      'list_estimates',
      {
        description:
          'List estimate summaries by client and status. Exposes activeLink boolean only, never share tokens.',
        inputSchema: z.strictObject({
          clientId: id.optional(),
          status: z
            .enum([
              'all',
              'draft',
              'sent',
              'accepted',
              'changes_requested',
              'declined',
              'expired',
              'invoiced',
            ])
            .optional(),
        }),
      },
      ({ clientId, status = 'all' }) =>
        result({
          estimates: store
            .read()
            .estimates.filter((e) => !clientId || e.clientId === clientId)
            .filter((e) => {
              if (status === 'all') return true
              if (status === 'invoiced') return e.convertedInvoiceId !== null
              return estimateDisplayStatus(e, today) === status
            })
            .map((e) => estimateSummary(e, today)),
        }),
    )

    server.registerTool(
      'get_estimate',
      {
        description: 'Get an estimate with design, totals, validUntil date, and response metadata.',
        inputSchema: { id },
      },
      ({ id }) => {
        const estimate = store.read().estimates.find((e) => e.id === id)
        if (!estimate) return failure('Estimate not found.')
        const design = resolveEstimateDesign(estimate)
        return result({
          ...estimateSummary(estimate, today),
          showHours: estimate.showHours,
          business: estimate.business,
          details: estimate.details,
          ...(estimate.responseNote ? { responseNote: estimate.responseNote } : {}),
          design: withoutLogo(design),
          totals: computeInvoiceTotals(design.lineItems, design.discount, design.tax),
        })
      },
    )

    server.registerTool(
      'get_report_summary',
      {
        description:
          'Run a read-only business report (including profit-and-loss and expense-details) and return summary KPIs, totals, and bounded rows. Omit from and to for the default period, or pass "" for open bounds.',
        inputSchema: z.strictObject({
          kind: reportKindSchema,
          from: reportDate,
          to: reportDate,
          clientId: z
            .string()
            .regex(/^[\w-]{1,100}$/)
            .optional(),
          currency: z
            .string()
            .regex(/^[A-Z]{3}$/)
            .optional(),
          status: invoiceStatusFilterSchema.optional(),
          billingStatus: z.enum(['all', 'unbilled', 'billed', 'non-billable']).optional(),
          category: z.string().max(100).optional(),
          compare: z.enum(['prior']).optional(),
          q: z.string().max(200).optional(),
          includeRows: z.boolean().optional(),
          maxRows: z.int().min(1).max(1000).optional(),
        }),
      },
      ({
        kind,
        from,
        to,
        clientId = '',
        currency = '',
        status,
        billingStatus,
        category,
        compare,
        q,
        includeRows = true,
        maxRows = 200,
      }) => {
        const defaults = rangePreset(kind === 'accounts-aging' ? 'allTime' : 'thisYear', today)
        const useDefault = from === undefined && to === undefined
        const report = buildBusinessReport(kind, store.read(), today, {
          from: useDefault ? defaults.start : (from ?? ''),
          to: useDefault ? defaults.end : (to ?? ''),
          clientId,
          currency,
          status,
          billingStatus,
          category,
          compare,
          q,
        })
        const rows = report.rows.slice(0, maxRows).map(({ href: _href, ...r }) => r)
        return result({
          kind: report.kind,
          title: report.title,
          periodLabel: report.periodLabel,
          subtitleNote: report.subtitleNote ?? null,
          footnote: report.footnote ?? null,
          currency: report.currency,
          availableCurrencies: report.availableCurrencies,
          summary: report.summary,
          columns: report.columns,
          totalsRow: report.totalsRow ?? null,
          rowCount: report.rows.length,
          truncated: includeRows ? report.rows.length > maxRows : false,
          ...(includeRows ? { rows } : {}),
        })
      },
    )
  }

  function formatSaved(op: WriteCommand['op'], resultId: string) {
    const state = store.read()
    if (op === 'logTime' || op === 'updateTime') {
      const entry = state.entries.find((e) => e.id === resultId)
      if (!entry) return failure('Time entry not found.')
      const { invoiceId: _invoiceId, ...saved } = entry
      return result(saved)
    }
    if (op === 'logExpense' || op === 'updateExpense') {
      const expense = state.expenses.find((e) => e.id === resultId)
      if (!expense) return failure('Expense not found.')
      const invoiceStatusMap = new Map(state.invoices.map((i) => [i.id, { status: i.status }]))
      return result(serializeExpense(expense, invoiceStatusMap))
    }
    if (op === 'removeExpense') {
      return result({ id: resultId, removed: true })
    }
    if (op === 'draftEstimate') {
      const estimate = state.estimates.find((e) => e.id === resultId)
      if (!estimate) return failure('Estimate not found.')
      return result(estimateSummary(estimate, today))
    }
    const invoice = state.invoices.find((i) => i.id === resultId)
    if (!invoice) return failure('Invoice not found.')
    return result(draftSummary(invoice, today, v2))
  }

  /**
   * Idempotent MCP write wrapper (P3-B1 / S4):
   * Checks `wb_receipts` against a deterministic fingerprint of the validated raw MCP tool name + arguments
   * BEFORE resolving mutable defaults (`today`, billing settings, `existing` rows, or `entryIds` filters).
   */
  async function executeWrite(
    toolName: string,
    op: WriteCommand['op'],
    suppliedRequestId: string | undefined,
    rawArgs: Record<string, unknown>,
    buildCommand: (resolvedRequestId: string) => WriteCommand | { error: string },
  ) {
    try {
      const resolvedRequestId = suppliedRequestId ?? crypto.randomUUID()
      let fingerprintOverride: string | undefined
      if (suppliedRequestId !== undefined) {
        const checked = await store.checkReceipt(suppliedRequestId, { mcpTool: toolName, args: rawArgs })
        if (checked.resultId !== null) return formatSaved(op, checked.resultId)
        fingerprintOverride = checked.fingerprint
      }
      const built = buildCommand(resolvedRequestId)
      if ('error' in built) return failure(built.error)
      const { id: resultId } = await store.run(built, { fingerprintOverride })
      return formatSaved(op, resultId)
    } catch (error) {
      return failure(error instanceof InputError ? error.message : 'Could not save changes.')
    }
  }

  if (write) {
    server.registerTool(
      'log_time',
      {
        description: 'Log time. Defaults to today, blank minutes, and billable only if a client is supplied.',
        inputSchema: z.strictObject(time),
      },
      ({ requestId: rid, ...rawArgs }) =>
        executeWrite('log_time', 'logTime', rid, rawArgs, (resolvedRequestId) => {
          const {
            date = today,
            minutes = null,
            clientId = null,
            billable = clientId !== null,
            ...rest
          } = rawArgs
          return {
            op: 'logTime',
            requestId: resolvedRequestId,
            entry: { ...rest, date, clientId, billable, minutes: minutes === '' ? null : minutes },
          }
        }),
    )
    server.registerTool(
      'update_time',
      {
        description:
          'Patch an unclaimed time entry at its current revision. Set minutes to null or an empty string to clear hours.',
        inputSchema: z.strictObject({ ...time, ...edit }),
      },
      ({ requestId: rid, ...rawArgs }) =>
        executeWrite('update_time', 'updateTime', rid, rawArgs, (resolvedRequestId) => {
          const { id, expectedRevision, minutes, ...entry } = rawArgs
          return {
            op: 'updateTime',
            id,
            expectedRevision,
            requestId: resolvedRequestId,
            entry: minutes === undefined ? entry : { ...entry, minutes: minutes === '' ? null : minutes },
          }
        }),
    )

    const draftInvoiceBase = {
      clientId: id.nullable(),
      entryIds: z.array(id).min(1).optional(),
      ...range,
      projectIds: z.array(id).min(1).optional(),
      format: z.enum(['detailed', 'grouped', 'simple']).optional(),
      explicitRateCents: z.int().positive().optional(),
      ...customization.shape,
      requestId,
    }
    const draftInvoiceSchema = z.strictObject({
      ...draftInvoiceBase,
      expenseIds: z.array(id).min(1).optional(),
    })
    const handleDraftInvoice = ({ requestId: rid, ...rawArgs }: z.infer<typeof draftInvoiceSchema>) =>
      executeWrite('draft_invoice', 'draftInvoice', rid, rawArgs, (resolvedRequestId) => {
        const {
          clientId,
          entryIds: suppliedEntryIds,
          expenseIds,
          from,
          to,
          projectIds,
          format,
          explicitRateCents,
          ...fields
        } = rawArgs
        if (expenseIds && !v2) {
          return { error: 'Reconnect this client in Settings to grant access to expenses.' }
        }
        const filters = Boolean(from || to || projectIds)
        if (fields.lineItems && (suppliedEntryIds || filters || expenseIds || format || explicitRateCents))
          return { error: 'Choose custom line items or unbilled work, not both.' }
        if (suppliedEntryIds && filters) return { error: 'Choose entryIds or time filters, not both.' }
        if (expenseIds && !suppliedEntryIds && !filters && (format || explicitRateCents)) {
          return { error: 'format and explicitRateCents apply only when invoicing time entries.' }
        }
        const { entries, billing, clients } = store.read()
        if (!fields.lineItems && !clientId) return { error: 'A client is required to invoice unbilled work.' }

        // S20 truth table:
        // - lineItems: custom standalone draft (no time/expense claims)
        // - expenseIds only (no entryIds, no time filters): expenses-only draft (never auto-claims time)
        // - entryIds or time filters (with or without expenseIds): selected time (+ optional expenses)
        // - none of lineItems/expenseIds/entryIds/time filters: claim all matching unbilled client time
        let entryIds = suppliedEntryIds
        const needsTimeLookup = !fields.lineItems && !entryIds && (!expenseIds || filters)
        if (needsTimeLookup) {
          entryIds = entries
            .filter(
              (e) =>
                e.clientId === clientId &&
                e.invoiceId === null &&
                e.billable &&
                e.minutes &&
                inRange(e.date, from, to) &&
                (!projectIds || (e.projectId && projectIds.includes(e.projectId))),
            )
            .map((e) => e.id)
          if (!entryIds.length) return { error: 'No matching unbilled time with positive minutes.' }
        }
        const client = clients.find((c) => c.id === clientId) ?? null
        const defaults = buildInitialDesign({ client, billing, today: fields.issueDate || today })
        const changes = invoiceFields(fields, defaults)
        changes.business ??= formatSenderBlock(billing)
        if (fields.issueDate) changes.design.dueDate ??= defaults.dueDate
        return {
          op: 'draftInvoice',
          requestId: resolvedRequestId,
          clientId,
          entryIds,
          expenseIds,
          format,
          explicitRateCents,
          ...changes,
        }
      })
    if (v2) {
      server.registerTool(
        'draft_invoice',
        {
          description:
            'Create a draft only. Supply custom lineItems, or select client time (entryIds or from/to/projectIds), billable expenses (expenseIds), or both. Supplying expenseIds alone does not auto-claim unbilled time.',
          inputSchema: draftInvoiceSchema,
        },
        handleDraftInvoice,
      )
    } else {
      server.registerTool(
        'draft_invoice',
        {
          description:
            'Create a draft only. Supply custom lineItems or select client time by entryIds or inclusive dates and projectIds. Without filters, claims all eligible time for that client.',
          inputSchema: z.strictObject(draftInvoiceBase),
        },
        handleDraftInvoice,
      )
    }

    const editDraftBase = { ...edit, ...customization.shape }
    const editDraftSchema = z.strictObject({
      ...editDraftBase,
      expenseIds: z.array(id).optional(),
    })
    const handleEditDraft = ({ requestId: rid, ...rawArgs }: z.infer<typeof editDraftSchema>) =>
      executeWrite('update_invoice_draft', 'editDraft', rid, rawArgs, (resolvedRequestId) => {
        const { id, expectedRevision, expenseIds, ...fields } = rawArgs
        if (expenseIds !== undefined && !v2) {
          return { error: 'Reconnect this client in Settings to grant access to expenses.' }
        }
        const invoice = store.read().invoices.find((i) => i.id === id)
        if (!invoice) return { error: 'Invoice not found.' }
        if (invoice.status !== 'draft') return { error: 'Only draft invoices can be edited.' }
        const changes = invoiceFields(fields, invoice.design)
        if (fields.lineItems && changes.design.lineItems) {
          const retained = new Set(expenseIds ?? invoice.expenseIds)
          const existingExpenseLines = new Map<string, string>()
          for (const item of invoice.design.lineItems) {
            if (item.kind === 'expense' && item.expenseId) {
              existingExpenseLines.set(item.id, item.expenseId)
            }
          }
          const required = [...existingExpenseLines]
            .filter(([, expId]) => retained.has(expId))
            .map(([lineId]) => lineId)
          if (required.length > 0) {
            const supplied = fields.lineItems.map((l) => l.id).filter((x): x is string => x !== undefined)
            if (required.some((lineId) => supplied.filter((s) => s === lineId).length !== 1)) {
              return {
                error: v2
                  ? 'Keep the id of each claimed expense line, or release the expense with expenseIds.'
                  : 'Keep the id of each expense line, or reconnect this client in Settings to manage expenses.',
              }
            }
          }
          if (existingExpenseLines.size > 0) {
            changes.design.lineItems = changes.design.lineItems.map((built, i) => {
              const suppliedId = fields.lineItems![i]?.id
              const expenseId = suppliedId ? existingExpenseLines.get(suppliedId) : undefined
              return expenseId ? { ...built, kind: 'expense' as const, expenseId } : built
            })
          }
        }
        return {
          op: 'editDraft',
          id,
          expectedRevision,
          requestId: resolvedRequestId,
          ...(expenseIds !== undefined ? { expenseIds } : {}),
          ...changes,
        }
      })
    if (v2) {
      server.registerTool(
        'update_invoice_draft',
        {
          description:
            'Patch a draft at its current revision. Omitted fields are preserved. When supplying lineItems on a draft with claimed expenses, keep the id of each retained expense line or release it with a subset expenseIds array.',
          inputSchema: editDraftSchema,
        },
        handleEditDraft,
      )
    } else {
      server.registerTool(
        'update_invoice_draft',
        {
          description:
            'Patch a draft at its current revision. Omitted fields are preserved. When supplying lineItems, keep the id of any existing expense lines.',
          inputSchema: z.strictObject(editDraftBase),
        },
        handleEditDraft,
      )
    }

    if (v2) {
      server.registerTool(
        'log_expense',
        {
          description:
            'Log a business expense or mileage trip. Supply either amountCents (with optional taxCents) or mileage (distanceHundredths, unit, rateMills with zero tax). Defaults date to today and billable to true when clientId is supplied.',
          inputSchema: z.strictObject({
            date: z.iso.date().optional(),
            vendor: z.string().trim().min(1).max(200),
            category: z.string().trim().min(1).max(100),
            description: z.string().max(1000).optional(),
            amountCents: z.int().positive().optional(),
            taxCents: z.int().nonnegative().optional(),
            mileage: mileageSchema.optional(),
            currency: z
              .string()
              .regex(/^[A-Z]{3}$/)
              .optional(),
            clientId: id.nullable().optional(),
            projectId: id.nullable().optional(),
            billable: z.boolean().optional(),
            receiptRef: z.string().max(500).optional(),
            requestId,
          }),
        },
        ({ requestId: rid, ...rawArgs }) =>
          executeWrite('log_expense', 'logExpense', rid, rawArgs, (resolvedRequestId) => {
            const {
              date = today,
              vendor,
              category,
              description,
              amountCents,
              taxCents,
              mileage,
              currency,
              clientId = null,
              projectId = null,
              billable = clientId !== null,
              receiptRef,
            } = rawArgs
            if (mileage !== undefined && amountCents !== undefined)
              return { error: 'Provide either amountCents or mileage, not both.' }
            if (mileage !== undefined && taxCents !== undefined && taxCents !== 0)
              return { error: 'Mileage expenses cannot include tax.' }
            if (mileage === undefined && amountCents === undefined)
              return { error: 'Provide either amountCents or mileage.' }
            const pricing: ExpensePricingInput = mileage
              ? { kind: 'mileage', mileage }
              : { kind: 'amount', amountCents: amountCents!, taxCents: taxCents ?? 0 }
            return {
              op: 'logExpense',
              requestId: resolvedRequestId,
              expense: {
                date,
                vendor,
                category,
                description,
                currency,
                clientId,
                projectId,
                billable,
                receiptRef,
                ...pricing,
              },
            }
          }),
      )

      server.registerTool(
        'update_expense',
        {
          description:
            'Patch an expense at its current revision. Omitted fields stay unchanged; pass null to clear clientId, projectId, or mileage. On claimed expenses, only date, vendor, category, description, and receiptRef can be edited.',
          inputSchema: z.strictObject({
            ...edit,
            date: z.iso.date().optional(),
            vendor: z.string().trim().min(1).max(200).optional(),
            category: z.string().trim().min(1).max(100).optional(),
            description: z.string().max(1000).optional(),
            amountCents: z.int().positive().optional(),
            taxCents: z.int().nonnegative().optional(),
            mileage: mileageSchema.nullable().optional(),
            currency: z
              .string()
              .regex(/^[A-Z]{3}$/)
              .optional(),
            clientId: id.nullable().optional(),
            projectId: id.nullable().optional(),
            billable: z.boolean().optional(),
            receiptRef: z.string().max(500).optional(),
          }),
        },
        ({ requestId: rid, ...rawArgs }) =>
          executeWrite('update_expense', 'updateExpense', rid, rawArgs, (resolvedRequestId) => {
            const { id, expectedRevision, amountCents, taxCents, mileage, ...rest } = rawArgs
            const existing: Expense | undefined = store.read().expenses.find((e) => e.id === id)
            if (!existing) return { error: 'Expense not found.' }
            let pricing: ExpensePricingInput | undefined
            if (mileage !== undefined && mileage !== null) {
              if (amountCents !== undefined)
                return { error: 'Provide either amountCents or mileage, not both.' }
              if (taxCents !== undefined && taxCents !== 0)
                return { error: 'Mileage expenses cannot include tax.' }
              pricing = { kind: 'mileage', mileage }
            } else if (mileage === null) {
              if (existing.mileage !== null) {
                if (amountCents === undefined) return { error: 'Provide amountCents when clearing mileage.' }
                pricing = { kind: 'amount', amountCents, taxCents: taxCents ?? existing.taxCents }
              } else if (amountCents !== undefined || taxCents !== undefined) {
                pricing = {
                  kind: 'amount',
                  amountCents: amountCents ?? existing.amountCents,
                  taxCents: taxCents ?? existing.taxCents,
                }
              }
            } else if (amountCents !== undefined || taxCents !== undefined) {
              if (existing.mileage !== null)
                return { error: 'Set mileage to null and provide amountCents to convert a mileage expense.' }
              pricing = {
                kind: 'amount',
                amountCents: amountCents ?? existing.amountCents,
                taxCents: taxCents ?? existing.taxCents,
              }
            }
            return {
              op: 'updateExpense',
              id,
              expectedRevision,
              requestId: resolvedRequestId,
              expense: { ...rest, ...(pricing ? { pricing } : {}) },
            }
          }),
      )

      server.registerTool(
        'remove_expense',
        {
          description: 'Delete an unclaimed expense at its current revision.',
          inputSchema: z.strictObject(edit),
        },
        ({ requestId: rid, ...rawArgs }) =>
          executeWrite('remove_expense', 'removeExpense', rid, rawArgs, (resolvedRequestId) => ({
            op: 'removeExpense',
            id: rawArgs.id,
            expectedRevision: rawArgs.expectedRevision,
            requestId: resolvedRequestId,
          })),
      )

      server.registerTool(
        'draft_estimate',
        {
          description:
            'Create a draft estimate only (never sends or creates a public share link). Maps validUntil to the estimate expiry date.',
          inputSchema: z.strictObject({
            clientId: id.nullable(),
            ...customization.omit({ lineItems: true }).shape,
            validUntil: z.iso.date().optional(),
            lineItems: z.array(line).min(1),
            requestId,
          }),
        },
        ({ requestId: rid, ...rawArgs }) =>
          executeWrite('draft_estimate', 'draftEstimate', rid, rawArgs, (resolvedRequestId) => {
            const { clientId, validUntil, dueDate, ...fields } = rawArgs
            if (validUntil && dueDate && validUntil !== dueDate)
              return { error: 'Provide validUntil without a conflicting dueDate.' }
            const resolvedDueDate = validUntil ?? dueDate
            const { billing, clients } = store.read()
            const client = clients.find((c) => c.id === clientId) ?? null
            const defaults = buildInitialEstimateDesign({ client, billing, today: fields.issueDate || today })
            const changes = invoiceFields(
              { ...fields, ...(resolvedDueDate !== undefined ? { dueDate: resolvedDueDate } : {}) },
              defaults,
            )
            changes.business ??= formatSenderBlock(billing)
            if (fields.issueDate) changes.design.dueDate ??= defaults.dueDate
            return {
              op: 'draftEstimate',
              requestId: resolvedRequestId,
              clientId,
              ...changes,
            }
          }),
      )
    }
  }
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  await server.connect(transport)
  return transport.handleRequest(request)
}
