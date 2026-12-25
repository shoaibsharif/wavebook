import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { z } from 'zod'
import {
  buildInitialDesign,
  computeInvoiceTotals,
  invoiceDisplayStatus,
  invoicePaymentSummary,
  resolveInvoiceDesign,
} from '../lib/invoice'
import type { BillingProfile, Command, Invoice, InvoiceDesign, TimeEntry } from '../lib/types'
import { InputError, type Store } from './store'
import { designSchema } from './store-schema'

const id = z.string().min(1)
const includeArchived = z.boolean().optional()
const range = { from: z.iso.date().optional(), to: z.iso.date().optional() }
const requestId = z
  .string()
  .optional()
  .describe('Unique ID for this write. Reuse only for identical retries.')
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
const line = designSchema.shape.lineItems.element
  .pick({ id: true, title: true, description: true, quantity: true, unit: true, rateCents: true })
  .partial({ id: true, description: true, unit: true })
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

function draftSummary(invoice: Invoice, today: string) {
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
  }
}

function invoiceSummary(invoice: Invoice, today: string) {
  const { entryIds, ...summary } = draftSummary(invoice, today)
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
  }
}

const result = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] })
const failure = (error: string) => ({ ...result({ error }), isError: true })

export async function tools(request: Request, store: Store, write: boolean) {
  const server = new McpServer({ name: 'wavebook', version: '1.0.0' })
  const today = store.currentDate()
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
          .map((i) => invoiceSummary(i, today)),
      }),
  )
  server.registerTool(
    'get_invoice',
    { description: 'Get an invoice with design, totals and claimed time entry IDs.', inputSchema: { id } },
    ({ id }) => {
      const invoice = store.read().invoices.find((i) => i.id === id)
      if (!invoice) return failure('Invoice not found.')
      const design = resolveInvoiceDesign(invoice)
      const latestPaymentNote = [...invoice.payments].reverse().find((p) => p.note.trim().length > 0)?.note
      return result({
        ...invoice,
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

  async function save(
    command: Extract<Command, { op: 'logTime' | 'updateTime' | 'draftInvoice' | 'editDraft' }>,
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
      const invoice = state.invoices.find((i) => i.id === id)
      if (!invoice) return failure('Invoice not found.')
      return result(draftSummary(invoice, today))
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
    server.registerTool(
      'draft_invoice',
      {
        description:
          'Create a draft only. Supply custom lineItems or select client time by entryIds or inclusive dates and projectIds. Without filters, claims all eligible time for that client.',
        inputSchema: z.strictObject({
          clientId: id.nullable(),
          entryIds: z.array(id).min(1).optional(),
          ...range,
          projectIds: z.array(id).min(1).optional(),
          format: z.enum(['detailed', 'grouped', 'simple']).optional(),
          explicitRateCents: z.int().positive().optional(),
          ...customization.shape,
          requestId,
        }),
      },
      ({
        clientId,
        entryIds,
        from,
        to,
        projectIds,
        format,
        explicitRateCents,
        requestId = crypto.randomUUID(),
        ...fields
      }) => {
        const filters = from || to || projectIds
        if (fields.lineItems && (entryIds || filters || format || explicitRateCents))
          return failure('Choose custom line items or time entries, not both.')
        if (entryIds && filters) return failure('Choose entryIds or time filters, not both.')
        const { entries, billing, clients } = store.read()
        if (!fields.lineItems && !clientId) return failure('A client is required to invoice time.')
        if (!fields.lineItems && !entryIds) {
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
          format,
          explicitRateCents,
          ...changes,
        })
      },
    )
    server.registerTool(
      'update_invoice_draft',
      {
        description:
          'Patch a draft at its current revision. Omitted fields are preserved. Supplying lineItems replaces all lines.',
        inputSchema: z.strictObject({ ...edit, ...customization.shape }),
      },
      ({ id, expectedRevision, requestId = crypto.randomUUID(), ...fields }) => {
        const invoice = store.read().invoices.find((i) => i.id === id)
        if (!invoice) return failure('Invoice not found.')
        if (invoice.status !== 'draft') return failure('Only draft invoices can be edited.')
        return save({
          op: 'editDraft',
          id,
          expectedRevision,
          requestId,
          ...invoiceFields(fields, invoice.design),
        })
      },
    )
  }
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  await server.connect(transport)
  return transport.handleRequest(request)
}
