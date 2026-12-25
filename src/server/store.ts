import { addDaysIso, daysBetweenIso } from '../lib/date-ranges'
import {
  buildDuplicateDesign,
  buildInitialDesign,
  computeInvoiceTotals,
  DEFAULT_BILLING,
  invoicePaymentSummary,
} from '../lib/invoice'
import { buildTimeInvoiceLines } from '../lib/time'
import type {
  Action,
  ActiveTimer,
  BillingProfile,
  Client,
  Command,
  Invoice,
  InvoiceDesign,
  InvoiceChange,
  InvoicePayment,
  Outcome,
  Project,
  PublicInvoice,
  Service,
  TimeEntry,
  Workspace,
} from '../lib/types'
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  InputError,
  MIGRATIONS,
  designSchema,
  parse,
  parseBackup,
  parseCommand,
  stableStringify,
  type Backup,
} from './store-schema'

export { InputError } from './store-schema'

type SqlValue = string | number | null | ArrayBuffer
type Row = Record<string, SqlValue>

/** The narrow slice of DurableObjectStorage the store uses. `ctx.storage` satisfies it. */
export interface StoreStorage {
  sql: { exec<T extends Row = Row>(query: string, ...params: (string | number | null)[]): { toArray(): T[] } }
  transactionSync<T>(fn: () => T): T
}

type Minted = { token: string; digest: string }
async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function mintToken(): Promise<Minted> {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const token = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
  return { token, digest: await sha256(token) }
}

const newId = () => crypto.randomUUID()

function checkedAmount(design: InvoiceDesign) {
  const { subtotalCents, totalCents } = computeInvoiceTotals(design.lineItems, design.discount, design.tax)
  if (!Number.isSafeInteger(subtotalCents) || !Number.isSafeInteger(totalCents))
    throw new InputError('Invoice amount is too large')
  return totalCents
}

function required<T>(value: T | undefined, kind: string): T {
  if (!value) throw new InputError(kind + ' not found')
  return value
}

function checkRevision(row: { revision: number }, expected?: number) {
  if (expected !== undefined && row.revision !== expected)
    throw new InputError(`Revision changed (current revision ${row.revision}). Reload and try again.`)
}

function unclaimed(entry: TimeEntry) {
  if (entry.invoiceId) throw new InputError(`Entry is billed by invoice ${entry.invoiceId}`)
}

function checkProjectBudget(project: Pick<Project, 'billingMethod' | 'budgetType' | 'budgetValue'>) {
  if (project.billingMethod === 'flat_rate' && project.budgetType === 'amount')
    throw new InputError('Amount budgets are not supported on flat-rate projects')
  if (project.budgetType === 'none') {
    if (project.budgetValue !== 0)
      throw new InputError('Budget value must be zero when no budget is configured')
    return
  }
  if (project.budgetValue <= 0) throw new InputError('Budget value must be greater than zero')
  if (project.budgetType === 'hours' && project.budgetValue > 6_000_000)
    throw new InputError('Hours budget is too large')
}

type StoredInvoice = Backup['invoices'][number]
type InvoiceRow = Omit<StoredInvoice, 'design' | 'entryIds' | 'payments' | 'showHours'> & {
  design: string
  showHours: number
  activeLink: number
}
const invoiceQuery = `SELECT i.id, i.revision, i.client_id AS clientId, i.client_name AS client, i.status, i.number,
  i.issued_at AS issuedAt, i.sent_at AS sentAt,
  i.currency, i.show_hours AS showHours, i.business, i.details, i.design, i.amount_cents AS amountCents,
  EXISTS(SELECT 1 FROM wb_invoice_links l WHERE l.invoice_id=i.id AND l.revoked_at IS NULL) AS activeLink
  FROM wb_invoices i`

function toInvoice(row: InvoiceRow, entryIds: string[], payments: InvoicePayment[]): Invoice {
  const { number, issuedAt, sentAt, ...rest } = row
  const summary = invoicePaymentSummary({ amountCents: row.amountCents, payments })
  return {
    ...rest,
    design: JSON.parse(row.design),
    entryIds,
    payments,
    paidTotalCents: summary.paidTotalCents,
    balanceDueCents: summary.balanceDueCents,
    activeLink: !!row.activeLink,
    showHours: !!row.showHours,
    ...(number && { number }),
    ...(issuedAt && { issuedAt }),
    ...(sentAt && { sentAt }),
    ...(summary.paidAt && { paidAt: summary.paidAt }),
  }
}

export class Store {
  private sql: StoreStorage['sql']

  constructor(
    private storage: StoreStorage,
    private timeZone = 'UTC',
  ) {
    this.sql = storage.sql
    this.migrate()
  }

  private q<T extends Row = Row>(query: string, ...params: (string | number | null)[]): T[] {
    return this.sql.exec<T>(query, ...params).toArray()
  }

  private one<T extends Row = Row>(query: string, ...params: (string | number | null)[]): T | undefined {
    return this.q<T>(query, ...params)[0]
  }

  private migrate() {
    this.storage.transactionSync(() => {
      this.q(`CREATE TABLE IF NOT EXISTS wb_schema (version INTEGER NOT NULL)`)
      let row = this.one<{ version: number }>(`SELECT version FROM wb_schema`)
      if (!row) {
        this.q(`INSERT INTO wb_schema (version) VALUES (0)`)
        row = { version: 0 }
      }
      if (row.version > MIGRATIONS.length) throw new Error('Storage schema is newer than this release')
      for (let v = row.version; v < MIGRATIONS.length; v++) {
        for (const stmt of MIGRATIONS[v]) this.q(stmt)
        this.q(`UPDATE wb_schema SET version = ?`, v + 1)
      }
    })
  }

  private meta(key: string): number {
    return Number(this.one<{ value: number }>(`SELECT value FROM wb_meta WHERE key = ?`, key)?.value ?? 0)
  }

  private setMeta(key: string, value: number) {
    this.q(
      `INSERT INTO wb_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      key,
      value,
    )
  }

  get revision() {
    return this.meta('revision')
  }

  currentDate(now = new Date().toISOString()) {
    return this.today(now)
  }

  receiptResultId(requestId: string, op: Action['op']): string | null {
    const row = this.one<{ result_id: string }>(
      'SELECT result_id FROM wb_receipts WHERE request_id=? AND op=?',
      requestId,
      op,
    )
    return row ? row.result_id : null
  }

  private today(now: string) {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: this.timeZone }).format(new Date(now))
  }

  private setting<T>(key: string, fallback: T): T {
    const row = this.one<{ value: string }>('SELECT value FROM wb_settings WHERE key=?', key)
    return row ? JSON.parse(row.value) : fallback
  }

  private setSetting(key: string, value: BillingProfile | ActiveTimer | null) {
    this.q(
      'INSERT INTO wb_settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
      key,
      JSON.stringify(value),
    )
  }

  private billing(): BillingProfile {
    return this.setting('billing', { ...DEFAULT_BILLING })
  }

  private clients(id?: string): Client[] {
    return this.q<Omit<Client, 'archived'> & { archived: number }>(
      `SELECT id,name,email,billing_address AS billingAddress,rate_cents AS rateCents,currency,
       payment_terms_days AS paymentTermsDays,archived FROM wb_clients ${id ? 'WHERE id=?' : 'ORDER BY rowid'}`,
      ...(id ? [id] : []),
    ).map((c) => ({ ...c, archived: !!c.archived }))
  }

  private projects(id?: string): Project[] {
    return this.q<Omit<Project, 'archived'> & { archived: number }>(
      `SELECT id,client_id AS clientId,name,billing_method AS billingMethod,rate_cents AS rateCents,
       budget_type AS budgetType,budget_value AS budgetValue,archived
       FROM wb_projects ${id ? 'WHERE id=?' : 'ORDER BY rowid'}`,
      ...(id ? [id] : []),
    ).map((p) => ({ ...p, archived: !!p.archived }))
  }

  private payments(invoiceId?: string): InvoicePayment[] {
    return this.q<InvoicePayment>(
      `SELECT id, invoice_id AS invoiceId, amount_cents AS amountCents, paid_at AS paidAt, method, note
       FROM wb_invoice_payments ${invoiceId ? 'WHERE invoice_id=?' : ''} ORDER BY paid_at, rowid`,
      ...(invoiceId ? [invoiceId] : []),
    )
  }

  private services(id?: string): Service[] {
    return this.q<Omit<Service, 'archived' | 'billable'> & { archived: number; billable: number }>(
      `SELECT id,name,rate_cents AS rateCents,billable,archived FROM wb_services ${id ? 'WHERE id=?' : 'ORDER BY rowid'}`,
      ...(id ? [id] : []),
    ).map((s) => ({ ...s, archived: !!s.archived, billable: !!s.billable }))
  }

  private entries(where = '', ...args: string[]): TimeEntry[] {
    return this.q<Omit<TimeEntry, 'billable'> & { billable: number }>(
      `SELECT e.id,e.revision,e.client_id AS clientId,e.project_id AS projectId,e.service_id AS serviceId,
       e.date,e.minutes,e.note,e.billable,c.invoice_id AS invoiceId
       FROM wb_time_entries e LEFT JOIN wb_claims c ON c.entry_id=e.id
       ${where} ORDER BY e.date,e.rowid`,
      ...args,
    ).map((e) => ({
      id: e.id,
      revision: e.revision,
      date: e.date,
      minutes: e.minutes,
      note: e.note,
      billable: !!e.billable,
      clientId: e.clientId,
      projectId: e.projectId,
      serviceId: e.serviceId,
      invoiceId: e.invoiceId,
    }))
  }

  read(): Workspace {
    const claims = new Map<string, string[]>()
    for (const { invoice, entry } of this.q<{ invoice: string; entry: string }>(
      'SELECT invoice_id AS invoice,entry_id AS entry FROM wb_claims ORDER BY rowid',
    )) {
      const ids = claims.get(invoice) ?? []
      ids.push(entry)
      claims.set(invoice, ids)
    }
    const payments = new Map<string, InvoicePayment[]>()
    for (const payment of this.payments()) {
      const list = payments.get(payment.invoiceId) ?? []
      list.push(payment)
      payments.set(payment.invoiceId, list)
    }
    return {
      clients: this.clients(),
      projects: this.projects(),
      services: this.services(),
      entries: this.entries(),
      invoices: this.q<InvoiceRow>(invoiceQuery + ' ORDER BY i.rowid').map((row) =>
        toInvoice(row, claims.get(row.id) ?? [], payments.get(row.id) ?? []),
      ),
      billing: this.billing(),
      timer: this.setting('timer', null),
      revision: this.revision,
    }
  }

  async publicInvoice(token: string): Promise<PublicInvoice | null> {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null
    const row = this.one<InvoiceRow>(
      invoiceQuery +
        ` JOIN wb_invoice_links link ON link.invoice_id=i.id
      WHERE i.status='issued' AND link.digest=? AND link.revoked_at IS NULL`,
      await sha256(token),
    )
    if (!row) return null
    const invoice = toInvoice(row, [], this.payments(row.id))
    // The public contract excludes editor line IDs, payment IDs, and private owner payment notes.
    return {
      client: invoice.client,
      status: 'issued',
      number: invoice.number!,
      issuedAt: invoice.issuedAt!,
      ...(invoice.paidAt && { paidAt: invoice.paidAt }),
      currency: invoice.currency,
      showHours: invoice.showHours,
      business: invoice.business,
      details: invoice.details,
      design: {
        ...invoice.design,
        lineItems: invoice.design.lineItems.map(({ id: _id, ...line }) => line),
      },
      amountCents: invoice.amountCents,
      paidTotalCents: invoice.paidTotalCents,
      balanceDueCents: invoice.balanceDueCents,
      payments: invoice.payments.map(({ amountCents, paidAt, method }) => ({
        amountCents,
        paidAt,
        method,
      })),
      today: this.today(new Date().toISOString()),
    }
  }

  async run(command: Command): Promise<Outcome> {
    const { requestId, action } = parseCommand(command)
    const minted = action.op === 'invoiceLink' ? await mintToken() : undefined
    const fingerprint = await sha256(stableStringify(action))
    return this.storage.transactionSync(() => {
      const receipt = this.one<{ op: string; fingerprint: string; result_id: string }>(
        `SELECT op, fingerprint, result_id FROM wb_receipts WHERE request_id = ?`,
        requestId,
      )
      if (receipt) {
        if (receipt.fingerprint !== fingerprint)
          throw new InputError('Request ID was already used for a different request')
        return { id: receipt.result_id } // never replay a link secret
      }
      const outcome = this.apply(action, minted)
      this.q(
        `INSERT INTO wb_receipts (request_id, op, fingerprint, result_id) VALUES (?, ?, ?, ?)`,
        requestId,
        action.op,
        fingerprint,
        outcome.id,
      )
      this.setMeta('revision', this.meta('revision') + 1)
      return outcome
    })
  }

  private saveClient(c: Client) {
    this.q(
      `INSERT INTO wb_clients (id,name,email,billing_address,rate_cents,currency,payment_terms_days,archived)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,email=excluded.email,
      billing_address=excluded.billing_address,rate_cents=excluded.rate_cents,currency=excluded.currency,
      payment_terms_days=excluded.payment_terms_days,archived=excluded.archived`,
      c.id,
      c.name,
      c.email,
      c.billingAddress,
      c.rateCents,
      c.currency,
      c.paymentTermsDays,
      +c.archived,
    )
  }

  private saveProject(p: Project) {
    this.q(
      `INSERT INTO wb_projects (id,client_id,name,billing_method,rate_cents,budget_type,budget_value,archived)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET client_id=excluded.client_id,name=excluded.name,
      billing_method=excluded.billing_method,rate_cents=excluded.rate_cents,budget_type=excluded.budget_type,
      budget_value=excluded.budget_value,archived=excluded.archived`,
      p.id,
      p.clientId,
      p.name,
      p.billingMethod,
      p.rateCents,
      p.budgetType,
      p.budgetValue,
      +p.archived,
    )
  }

  private saveService(s: Service) {
    this.q(
      `INSERT INTO wb_services (id,name,rate_cents,billable,archived)
      VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,rate_cents=excluded.rate_cents,
      billable=excluded.billable,archived=excluded.archived`,
      s.id,
      s.name,
      s.rateCents,
      +s.billable,
      +s.archived,
    )
  }

  private saveEntry(e: TimeEntry) {
    this.q(
      `INSERT INTO wb_time_entries (id,client_id,project_id,service_id,date,minutes,note,billable,revision)
      VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET client_id=excluded.client_id,
      project_id=excluded.project_id,service_id=excluded.service_id,date=excluded.date,minutes=excluded.minutes,
      note=excluded.note,billable=excluded.billable,revision=excluded.revision`,
      e.id,
      e.clientId,
      e.projectId,
      e.serviceId,
      e.date,
      e.minutes,
      e.note,
      +e.billable,
      e.revision,
    )
  }

  private insertInvoice(i: StoredInvoice) {
    this.q(
      `INSERT INTO wb_invoices (id,client_id,client_name,status,number,issued_at,sent_at,
      currency,show_hours,business,details,design,amount_cents,revision) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      i.id,
      i.clientId,
      i.client,
      i.status,
      i.number ?? null,
      i.issuedAt ?? null,
      i.sentAt ?? null,
      i.currency,
      +i.showHours,
      i.business,
      i.details,
      JSON.stringify(i.design),
      i.amountCents,
      i.revision,
    )
    for (const entry of i.entryIds)
      this.q('INSERT INTO wb_claims (entry_id,invoice_id) VALUES (?,?)', entry, i.id)
    for (const payment of i.payments)
      this.q(
        'INSERT INTO wb_invoice_payments (id,invoice_id,amount_cents,paid_at,method,note) VALUES (?,?,?,?,?,?)',
        payment.id,
        payment.invoiceId,
        payment.amountCents,
        payment.paidAt,
        payment.method,
        payment.note,
      )
  }

  private checkAssignment({ clientId, projectId, serviceId }: TimeEntry | ActiveTimer) {
    if (clientId) required(this.clients(clientId)[0], 'Client')
    if (projectId && required(this.projects(projectId)[0], 'Project').clientId !== clientId)
      throw new InputError('Project does not belong to this client')
    if (serviceId) return required(this.services(serviceId)[0], 'Service')
  }

  private apply(a: Action, minted?: Minted): Outcome {
    switch (a.op) {
      case 'addClient':
      case 'editClient': {
        const c: Client =
          a.op === 'addClient'
            ? {
                id: newId(),
                email: '',
                billingAddress: '',
                paymentTermsDays: null,
                currency: this.billing().defaultCurrency,
                rateCents: 0,
                archived: false,
                ...a,
              }
            : { ...required(this.clients(a.id)[0], 'Client'), ...a }
        this.saveClient(c)
        return { id: c.id }
      }
      case 'addProject':
      case 'editProject': {
        const current = a.op === 'editProject' ? required(this.projects(a.id)[0], 'Project') : undefined
        const p: Project =
          a.op === 'addProject'
            ? {
                id: newId(),
                billingMethod: 'client_rate',
                rateCents: 0,
                budgetType: 'none',
                budgetValue: 0,
                archived: false,
                ...a,
              }
            : { ...current!, ...a }
        if (
          current &&
          a.budgetType !== undefined &&
          a.budgetType !== 'none' &&
          a.budgetType !== current.budgetType &&
          a.budgetValue === undefined
        )
          throw new InputError('Provide a budget value when changing the budget type')
        if (p.budgetType === 'none' && a.budgetValue === undefined) p.budgetValue = 0
        checkProjectBudget(p)
        required(this.clients(p.clientId)[0], 'Client')
        if (
          current &&
          current.clientId !== p.clientId &&
          (this.one('SELECT 1 FROM wb_time_entries WHERE project_id=? LIMIT 1', p.id) ||
            this.setting<ActiveTimer | null>('timer', null)?.projectId === p.id)
        )
          throw new InputError('Cannot move a project with tracked time to another client')
        if (
          this.one(
            'SELECT 1 FROM wb_projects WHERE client_id=? AND name=? AND id<>?',
            p.clientId,
            p.name,
            p.id,
          )
        )
          throw new InputError('Project name already exists for this client')
        this.saveProject(p)
        return { id: p.id }
      }
      case 'addService':
      case 'editService': {
        const s: Service =
          a.op === 'addService'
            ? { id: newId(), rateCents: 0, billable: true, archived: false, ...a }
            : { ...required(this.services(a.id)[0], 'Service'), ...a }
        this.saveService(s)
        return { id: s.id }
      }
      case 'updateBilling':
        this.setSetting('billing', { ...this.billing(), ...a.billing })
        return { id: 'billing' }
      case 'setTimer':
        if (a.timer) this.checkAssignment(a.timer)
        this.setSetting('timer', a.timer)
        return { id: 'timer' }
      case 'logTime': {
        const e: TimeEntry = {
          id: newId(),
          revision: 1,
          invoiceId: null,
          clientId: null,
          projectId: null,
          serviceId: null,
          note: '',
          billable: true,
          ...a.entry,
        }
        const service = this.checkAssignment(e)
        e.billable = a.entry.billable ?? service?.billable ?? true
        this.saveEntry(e)
        return { id: e.id }
      }
      case 'updateTime':
      case 'setTimeMinutes':
      case 'removeTime': {
        const e = required(this.entries('WHERE e.id=?', a.id)[0], 'Entry')
        checkRevision(e, a.expectedRevision)
        unclaimed(e)
        if (a.op === 'removeTime') this.q('DELETE FROM wb_time_entries WHERE id=?', a.id)
        else {
          const updated = {
            ...e,
            ...(a.op === 'updateTime' ? a.entry : { minutes: a.minutes }),
            revision: e.revision + 1,
          }
          this.checkAssignment(updated)
          this.saveEntry(updated)
        }
        return { id: a.id }
      }
      case 'copyWeek': {
        const offset = daysBetweenIso(a.from, a.to)
        if (!offset || offset % 7)
          throw new InputError('Choose a different week starting on the same weekday')
        const end = addDaysIso(a.from, 6)
        const entries = this.entries('WHERE e.date BETWEEN ? AND ?', a.from, end)
        for (const entry of entries) {
          const date = addDaysIso(entry.date, offset)
          this.saveEntry({
            ...entry,
            id: newId(),
            date,
            revision: 1,
            invoiceId: null,
            minutes: a.copyMinutes ? entry.minutes : null,
          })
        }
        return { id: a.to }
      }
      case 'draftInvoice':
        return this.draft(a)
      default:
        return this.changeInvoice(a, minted)
    }
  }

  private draft(a: Extract<Action, { op: 'draftInvoice' }>): Outcome {
    const billing = this.billing()
    const client = a.clientId ? required(this.clients(a.clientId)[0], 'Client') : null
    const entryIds = a.entryIds ?? []
    const initial = buildInitialDesign({ client, billing, today: this.today(new Date().toISOString()) })
    if (entryIds.length) {
      const selected = this.entries(
        'WHERE e.id IN (SELECT value FROM json_each(?))',
        JSON.stringify(entryIds),
      )
      const byId = new Map(selected.map((e) => [e.id, e]))
      const entries = entryIds.map((id) => {
        const entry = required(byId.get(id), 'Entry')
        unclaimed(entry)
        if (entry.clientId !== a.clientId) throw new InputError('Entry belongs to another client')
        if (!entry.minutes || !entry.billable)
          throw new InputError('Only billable entries with positive minutes can be invoiced')
        return entry
      })
      if (!a.design?.lineItems) {
        // Claims are the only persisted source of entry IDs, independent of later line edits.
        initial.lineItems = buildTimeInvoiceLines(a.format ?? 'grouped', entries, {
          clients: client ? [client] : [],
          projects: this.projects(),
          services: this.services(),
          billing,
          explicitRateCents: a.explicitRateCents,
        }).map(({ entryIds: _entryIds, ...line }) => line)
      }
    }
    const design = parse(designSchema, { ...initial, ...a.design }, 'invoice design')
    const id = newId()
    this.insertInvoice({
      id,
      revision: 1,
      clientId: a.clientId,
      client: a.client ?? client?.name ?? design.billTo.split('\n')[0].slice(0, 200),
      status: 'draft',
      currency: a.currency ?? client?.currency ?? billing.defaultCurrency,
      showHours: a.showHours ?? true,
      business: a.business ?? billing.businessDetails,
      details: a.details ?? billing.defaultDetails,
      design,
      amountCents: checkedAmount(design),
      entryIds,
      payments: [],
    })
    return { id }
  }

  private invoiceNumber(custom: string) {
    const used = (number: string) => this.one('SELECT 1 FROM wb_invoices WHERE number=?', number)
    const chosen = custom.trim()
    if (chosen) {
      if (used(chosen)) throw new InputError('Invoice number already in use')
      return chosen
    }
    const { invoicePrefix } = this.billing()
    let seq = this.meta('invoiceSeq')
    let number: string
    do {
      seq++
      if (!Number.isSafeInteger(seq)) throw new InputError('Invoice sequence exhausted')
      number = invoicePrefix + String(seq).padStart(4, '0')
    } while (used(number))
    this.setMeta('invoiceSeq', seq)
    return number
  }

  private changeInvoice(a: InvoiceChange, minted?: Minted): Outcome {
    const now = new Date().toISOString()
    if (a.op === 'deletePayment') {
      const payment = required(
        this.one<InvoicePayment>(
          `SELECT id, invoice_id AS invoiceId, amount_cents AS amountCents, paid_at AS paidAt, method, note
           FROM wb_invoice_payments WHERE id=?`,
          a.id,
        ),
        'Payment',
      )
      if (a.invoiceId && payment.invoiceId !== a.invoiceId)
        throw new InputError('Payment does not belong to this invoice')
      this.q('DELETE FROM wb_invoice_payments WHERE id=?', payment.id)
      this.q('UPDATE wb_invoices SET revision=revision+1 WHERE id=?', payment.invoiceId)
      return { id: payment.id }
    }
    const id = a.op === 'recordPayment' ? a.invoiceId : a.id
    const invoice = toInvoice(
      required(this.one<InvoiceRow>(invoiceQuery + ' WHERE i.id=?', id), 'Invoice'),
      [],
      this.payments(id),
    )
    if (a.op === 'discardInvoice') {
      checkRevision(invoice, a.expectedRevision)
      // ON DELETE CASCADE releases claimed time, removes share links, and deletes payments in this transaction.
      this.q('DELETE FROM wb_invoices WHERE id=?', id)
      return { id }
    }
    if (a.op === 'duplicateInvoice') {
      const billing = this.billing()
      const client = invoice.clientId ? (this.clients(invoice.clientId)[0] ?? null) : null
      const design = parse(
        designSchema,
        buildDuplicateDesign(invoice.design, { client, billing, today: this.today(now), newLineId: newId }),
        'invoice design',
      )
      const copyId = newId()
      this.insertInvoice({
        id: copyId,
        revision: 1,
        clientId: invoice.clientId,
        client: invoice.client,
        status: 'draft',
        currency: invoice.currency,
        showHours: invoice.showHours,
        business: invoice.business,
        details: invoice.details,
        design,
        amountCents: checkedAmount(design),
        entryIds: [],
        payments: [],
      })
      return { id: copyId }
    }
    if (a.op === 'editDraft') {
      if (invoice.status !== 'draft' && (invoice.sentAt || invoice.payments.length > 0))
        throw new InputError('Sent or paid invoices cannot be edited')
      checkRevision(invoice, a.expectedRevision)
      const design = parse(designSchema, { ...invoice.design, ...a.design }, 'invoice design')
      let number = invoice.number ?? null
      if (invoice.status === 'issued') {
        design.issueDate ||= invoice.issuedAt?.slice(0, 10) || this.today(now)
        const requested = design.customNumber.trim()
        if (requested && requested !== invoice.number) {
          if (this.one('SELECT 1 FROM wb_invoices WHERE number=? AND id<>?', requested, id))
            throw new InputError('Invoice number already in use')
          number = requested
        }
      }
      this.q(
        `UPDATE wb_invoices SET client_name=?,number=?,currency=?,show_hours=?,business=?,details=?,design=?,amount_cents=?,revision=revision+1 WHERE id=?`,
        a.client ?? invoice.client,
        number,
        a.currency ?? invoice.currency,
        +(a.showHours ?? invoice.showHours),
        a.business ?? invoice.business,
        a.details ?? invoice.details,
        JSON.stringify(design),
        checkedAmount(design),
        id,
      )
      return { id }
    }
    if (a.op === 'issueInvoice') {
      if (invoice.status !== 'draft') throw new InputError('Only a draft invoice can be issued')
      checkRevision(invoice, a.expectedRevision)
      const { design } = invoice
      design.issueDate ||= this.today(now)
      this.q(
        `UPDATE wb_invoices SET status='issued',number=?,issued_at=?,design=?,revision=revision+1 WHERE id=?`,
        this.invoiceNumber(design.customNumber),
        now,
        JSON.stringify(design),
        id,
      )
      return { id }
    }
    if (invoice.status !== 'issued') throw new InputError('An issued invoice is required')
    switch (a.op) {
      case 'recordPayment': {
        checkRevision(invoice, a.expectedRevision)
        const summary = invoicePaymentSummary(invoice)
        if (summary.state === 'paid') throw new InputError('Invoice is already paid in full')
        const amountCents = a.amountCents ?? summary.balanceDueCents
        if (invoice.amountCents === 0) {
          if (amountCents !== 0) throw new InputError('Payment amount cannot exceed the remaining balance')
        } else {
          if (amountCents <= 0) throw new InputError('Payment amount must be greater than zero')
          if (amountCents > summary.balanceDueCents)
            throw new InputError('Payment amount cannot exceed the remaining balance')
        }
        const paymentId = newId()
        this.q(
          'INSERT INTO wb_invoice_payments (id,invoice_id,amount_cents,paid_at,method,note) VALUES (?,?,?,?,?,?)',
          paymentId,
          id,
          amountCents,
          a.paidAt ?? this.today(now),
          a.method ?? '',
          a.note ?? '',
        )
        this.q('UPDATE wb_invoices SET revision=revision+1 WHERE id=?', id)
        return { id: paymentId }
      }
      case 'invoiceRevoke':
      case 'invoiceLink':
        this.q('UPDATE wb_invoice_links SET revoked_at=? WHERE invoice_id=? AND revoked_at IS NULL', now, id)
        if (a.op === 'invoiceLink')
          this.q(
            'INSERT INTO wb_invoice_links (id,invoice_id,digest,created_at) VALUES (?,?,?,?)',
            newId(),
            id,
            minted!.digest,
            now,
          )
        this.q(
          'UPDATE wb_invoices SET sent_at=coalesce(sent_at,?),revision=revision+1 WHERE id=?',
          a.op === 'invoiceLink' ? now : null,
          id,
        )
        if (a.op === 'invoiceLink') return { id, token: minted!.token }
        break
      case 'markSent':
        this.q('UPDATE wb_invoices SET sent_at=coalesce(sent_at,?),revision=revision+1 WHERE id=?', now, id)
        break
    }
    return { id }
  }

  backup(): Backup {
    const state = this.read()
    return {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      invoiceSeq: this.meta('invoiceSeq'),
      ...state,
      invoices: state.invoices.map(
        ({
          activeLink: _activeLink,
          paidAt: _paidAt,
          paidTotalCents: _paidTotalCents,
          balanceDueCents: _balanceDueCents,
          ...invoice
        }) => invoice,
      ),
    }
  }

  restore(data: unknown) {
    const backup = parseBackup(data)
    verifyBackup(backup)
    this.storage.transactionSync(() => {
      for (const table of [
        'wb_clients',
        'wb_projects',
        'wb_services',
        'wb_time_entries',
        'wb_invoices',
        'wb_invoice_payments',
        'wb_settings',
        'wb_receipts',
        'wb_meta',
      ]) {
        if (this.one(`SELECT 1 FROM ${table} LIMIT 1`))
          throw new InputError('Restore requires an empty workspace')
      }
      for (const c of backup.clients) this.saveClient(c)
      for (const p of backup.projects) this.saveProject(p)
      for (const s of backup.services) this.saveService(s)
      for (const e of backup.entries) this.saveEntry(e)
      for (const i of backup.invoices) this.insertInvoice(i)
      this.setSetting('billing', backup.billing)
      this.setSetting('timer', backup.timer)
      this.setMeta('invoiceSeq', backup.invoiceSeq)
      this.setMeta('revision', backup.revision)
    })
  }
}

function verifyBackup(b: Backup) {
  function fail(reason: string): never {
    throw new InputError('Invalid backup: ' + reason)
  }
  function unique(values: string[], kind: string) {
    if (new Set(values).size !== values.length) fail('duplicate ' + kind)
  }
  for (const rows of [b.clients, b.projects, b.services, b.entries, b.invoices])
    unique(
      rows.map((r) => r.id),
      'id',
    )
  unique(
    b.invoices.flatMap((i) => i.payments.map((p) => p.id)),
    'payment id',
  )
  unique(
    b.projects.map((p) => p.clientId + '/' + p.name),
    'project name',
  )
  const clients = new Set(b.clients.map((c) => c.id))
  const services = new Set(b.services.map((s) => s.id))
  const projects = new Map(b.projects.map((p) => [p.id, p.clientId]))
  const entries = new Map(b.entries.map((e) => [e.id, e]))
  for (const project of b.projects) {
    if (!clients.has(project.clientId)) fail('unknown project client')
    checkProjectBudget(project)
  }
  for (const item of [...b.entries, b.timer]) {
    if (!item) continue
    if (item.clientId && !clients.has(item.clientId)) fail('unknown client')
    if (item.projectId && projects.get(item.projectId) !== item.clientId)
      fail('unknown or mismatched project')
    if (item.serviceId && !services.has(item.serviceId)) fail('unknown service')
  }
  const numbers = new Set<string>()
  const claims = new Map<string, string>()
  for (const i of b.invoices) {
    if (i.clientId && !clients.has(i.clientId)) fail('unknown invoice client')
    if (i.status === 'draft') {
      if (i.number || i.issuedAt || i.sentAt || i.payments.length > 0) fail('unexpected draft status fields')
    } else {
      if (!i.number || !i.issuedAt) fail('missing invoice number or issue date')
      if (numbers.has(i.number)) fail('duplicate invoice number')
      numbers.add(i.number)
    }
    if (checkedAmount(i.design) !== i.amountCents) fail('incorrect invoice amount')
    let paidSum = 0
    for (const payment of i.payments) {
      if (payment.invoiceId !== i.id) fail('mismatched payment invoice')
      if (i.amountCents === 0) {
        if (payment.amountCents !== 0 || i.payments.length > 1) fail('invalid payment amount')
      } else if (payment.amountCents <= 0) {
        fail('invalid payment amount')
      }
      paidSum += payment.amountCents
    }
    if (paidSum > i.amountCents) fail('payments exceed invoice amount')
    for (const id of i.entryIds) {
      if (claims.has(id)) fail('duplicate claim')
      const e = entries.get(id)
      if (!e || e.clientId !== i.clientId || !e.billable || !e.minutes) fail('invalid claimed entry')
      claims.set(id, i.id)
    }
  }
  for (const e of b.entries)
    if ((claims.get(e.id) ?? null) !== e.invoiceId) fail('inconsistent invoice claim')
}
