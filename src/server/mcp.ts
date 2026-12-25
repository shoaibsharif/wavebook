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
  resolveInvoiceDesign,
} from '../lib/invoice'
import type {
  BillingProfile,
  Command,
  Estimate,
  Expense,
  ExpensePricingInput,
  Invoice,
  InvoiceDesign,
  TimeEntry,
} from '../lib/types'
import { InputError, type Store } from './store'
import { designSchema } from './store-schema'

export const MCP_CONSENT_VERSION = 2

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

export async function tools(
  request: Request,
  store: Store,
  write: boolean,
  consentVersion = MCP_CONSENT_VERSION,
) {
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
      result({ clients: store.read().clients.filter((c) => includeArchived || !c.archived) }),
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
        status: z
          .enum(['all', 'draft', 'issued', 'sent', 'partial', 'overdue', 'outstanding', 'paid'])
          .optional(),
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
      const { expenseIds, ...rest } = invoice
      return result({
        ...rest,
        ...(v2 ? { expenseIds } : {}),
        balanceDueCents: invoice.status === 'issued' ? invoice.balanceDueCents : 0,
        ...(latestPaymentNote ? { paymentNote: latestPaymentNote } : {}),
        displayStatus: invoiceDisplayStatus(invoice, today),
        design: withoutLogo(design),
        totals: computeInvoiceTotals(design.lineItems, design.discount, design.tax),
      })
    },
  )
  server.registerTool(
    'get_billing_profile',
    { description: 'Get saved billing defaults and logo availability.', inputSchema: {} },
    () => result(withoutLogo(store.read().billing)),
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
        const page = matched.slice(offset, offset + limit)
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
        return result({
          ...expense,
          status: expenseStatus(expense),
          displayStatus: expenseDisplayStatus(expense, invoiceStatusMap),
        })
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
          ...estimate,
          displayStatus: estimateDisplayStatus(estimate, today),
          validUntil: design.dueDate,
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
          status: z.string().max(40).optional(),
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

  async function save(
    command: Extract<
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
    >,
  ) {
    try {
      const { id } = await store.run(command)
      const state = store.read()
      if (command.op === 'logTime' || command.op === 'updateTime') {
        const entry = state.entries.find((e) => e.id === id)
        if (!entry) return failure('Time entry not found.')
        const { invoiceId: _invoiceId, ...saved } = entry
        return result(saved)
      }
      if (command.op === 'logExpense' || command.op === 'updateExpense') {
        const expense = state.expenses.find((e) => e.id === id)
        if (!expense) return failure('Expense not found.')
        return result(expense)
      }
      if (command.op === 'removeExpense') {
        return result({ id, removed: true })
      }
      if (command.op === 'draftEstimate') {
        const estimate = state.estimates.find((e) => e.id === id)
        if (!estimate) return failure('Estimate not found.')
        return result(estimateSummary(estimate, today))
      }
      const invoice = state.invoices.find((i) => i.id === id)
      if (!invoice) return failure('Invoice not found.')
      return result(draftSummary(invoice, today, v2))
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
      ({
        requestId = crypto.randomUUID(),
        date = today,
        minutes = null,
        clientId = null,
        billable = clientId !== null,
        ...rest
      }) =>
        save({
          op: 'logTime',
          requestId,
          entry: { ...rest, date, clientId, billable, minutes: minutes === '' ? null : minutes },
        }),
    )
    server.registerTool(
      'update_time',
      {
        description:
          'Patch an unclaimed time entry at its current revision. Set minutes to null or an empty string to clear hours.',
        inputSchema: z.strictObject({ ...time, ...edit }),
      },
      ({ id, expectedRevision, requestId = crypto.randomUUID(), minutes, ...entry }) =>
        save({
          op: 'updateTime',
          id,
          expectedRevision,
          requestId,
          entry: minutes === undefined ? entry : { ...entry, minutes: minutes === '' ? null : minutes },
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
    const handleDraftInvoice = ({
      clientId,
      entryIds,
      expenseIds,
      from,
      to,
      projectIds,
      format,
      explicitRateCents,
      requestId = crypto.randomUUID(),
      ...fields
    }: z.infer<typeof draftInvoiceSchema>) => {
      if (expenseIds && !v2) {
        return failure('Reconnect this client in Settings to grant access to expenses.')
      }
      const filters = Boolean(from || to || projectIds)
      if (fields.lineItems && (entryIds || filters || expenseIds || format || explicitRateCents))
        return failure('Choose custom line items or unbilled work, not both.')
      if (entryIds && filters) return failure('Choose entryIds or time filters, not both.')
      const { entries, billing, clients } = store.read()
      if (!fields.lineItems && !clientId) return failure('A client is required to invoice unbilled work.')

      // S20 truth table:
      // - lineItems: custom standalone draft (no time/expense claims)
      // - expenseIds only (no entryIds, no time filters): expenses-only draft (never auto-claims time)
      // - entryIds or time filters (with or without expenseIds): selected time (+ optional expenses)
      // - none of lineItems/expenseIds/entryIds/time filters: claim all matching unbilled client time
      const needsTimeLookup = !fields.lineItems && !entryIds && (!expenseIds || filters)
      if (needsTimeLookup) {
        // On a retry the original entries are already claimed. Replay that selection through Store.run.
        const priorId = store.receiptResultId(requestId, 'draftInvoice')
        entryIds = entries
          .filter(
            (e) =>
              e.clientId === clientId &&
              e.invoiceId === priorId &&
              e.billable &&
              e.minutes &&
              inRange(e.date, from, to) &&
              (!projectIds || (e.projectId && projectIds.includes(e.projectId))),
          )
          .map((e) => e.id)
        if (!entryIds.length) return failure('No matching unbilled time with positive minutes.')
      }
      const client = clients.find((c) => c.id === clientId) ?? null
      const defaults = buildInitialDesign({ client, billing, today: fields.issueDate || today })
      const changes = invoiceFields(fields, defaults)
      changes.business ??= formatSenderBlock(billing)
      if (fields.issueDate) changes.design.dueDate ??= defaults.dueDate
      return save({
        op: 'draftInvoice',
        requestId,
        clientId,
        entryIds,
        expenseIds,
        format,
        explicitRateCents,
        ...changes,
      })
    }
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
    const handleEditDraft = ({
      id,
      expectedRevision,
      requestId = crypto.randomUUID(),
      expenseIds,
      ...fields
    }: z.infer<typeof editDraftSchema>) => {
      if (expenseIds !== undefined && !v2) {
        return failure('Reconnect this client in Settings to grant access to expenses.')
      }
      const invoice = store.read().invoices.find((i) => i.id === id)
      if (!invoice) return failure('Invoice not found.')
      if (invoice.status !== 'draft') return failure('Only draft invoices can be edited.')
      return save({
        op: 'editDraft',
        id,
        expectedRevision,
        requestId,
        ...(expenseIds !== undefined ? { expenseIds } : {}),
        ...invoiceFields(fields, invoice.design),
      })
    }
    if (v2) {
      server.registerTool(
        'update_invoice_draft',
        {
          description:
            'Patch a draft at its current revision. Omitted fields are preserved. Supplying lineItems replaces all lines. Supplying a subset of expenseIds releases omitted expense claims.',
          inputSchema: editDraftSchema,
        },
        handleEditDraft,
      )
    } else {
      server.registerTool(
        'update_invoice_draft',
        {
          description:
            'Patch a draft at its current revision. Omitted fields are preserved. Supplying lineItems replaces all lines.',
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
        ({
          requestId = crypto.randomUUID(),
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
        }) => {
          if (mileage !== undefined && amountCents !== undefined)
            return failure('Provide either amountCents or mileage, not both.')
          if (mileage !== undefined && taxCents !== undefined && taxCents !== 0)
            return failure('Mileage expenses cannot include tax.')
          if (mileage === undefined && amountCents === undefined)
            return failure('Provide either amountCents or mileage.')
          const pricing: ExpensePricingInput = mileage
            ? { kind: 'mileage', mileage }
            : { kind: 'amount', amountCents: amountCents!, taxCents: taxCents ?? 0 }
          return save({
            op: 'logExpense',
            requestId,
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
          })
        },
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
        ({
          id,
          expectedRevision,
          requestId = crypto.randomUUID(),
          amountCents,
          taxCents,
          mileage,
          ...rest
        }) => {
          const existing: Expense | undefined = store.read().expenses.find((e) => e.id === id)
          if (!existing) return failure('Expense not found.')
          let pricing: ExpensePricingInput | undefined
          if (mileage !== undefined && mileage !== null) {
            if (amountCents !== undefined) return failure('Provide either amountCents or mileage, not both.')
            if (taxCents !== undefined && taxCents !== 0)
              return failure('Mileage expenses cannot include tax.')
            pricing = { kind: 'mileage', mileage }
          } else if (mileage === null) {
            if (amountCents === undefined) return failure('Provide amountCents when clearing mileage.')
            pricing = { kind: 'amount', amountCents, taxCents: taxCents ?? 0 }
          } else if (amountCents !== undefined || taxCents !== undefined) {
            if (existing.mileage !== null)
              return failure('Set mileage to null and provide amountCents to convert a mileage expense.')
            pricing = {
              kind: 'amount',
              amountCents: amountCents ?? existing.amountCents,
              taxCents: taxCents ?? existing.taxCents,
            }
          }
          return save({
            op: 'updateExpense',
            id,
            expectedRevision,
            requestId,
            expense: { ...rest, ...(pricing ? { pricing } : {}) },
          })
        },
      )

      server.registerTool(
        'remove_expense',
        {
          description: 'Delete an unclaimed expense at its current revision.',
          inputSchema: z.strictObject(edit),
        },
        ({ id, expectedRevision, requestId = crypto.randomUUID() }) =>
          save({ op: 'removeExpense', id, expectedRevision, requestId }),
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
        ({ clientId, validUntil, dueDate, requestId = crypto.randomUUID(), ...fields }) => {
          if (validUntil && dueDate && validUntil !== dueDate)
            return failure('Provide validUntil without a conflicting dueDate.')
          const resolvedDueDate = validUntil ?? dueDate
          const { billing, clients } = store.read()
          const client = clients.find((c) => c.id === clientId) ?? null
          const defaults = buildInitialEstimateDesign({ client, billing, today: fields.issueDate || today })
          const changes = invoiceFields({ ...fields, dueDate: resolvedDueDate }, defaults)
          changes.business ??= formatSenderBlock(billing)
          if (fields.issueDate) changes.design.dueDate ??= defaults.dueDate
          return save({
            op: 'draftEstimate',
            requestId,
            clientId,
            ...changes,
          })
        },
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
