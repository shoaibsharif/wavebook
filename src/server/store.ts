import { project, invoiceTotal } from '../lib/report'
import type {
  Action,
  Client,
  Column,
  Command,
  Entry,
  Invoice,
  Outcome,
  Publication,
  Report,
  WorkInput,
  Workspace,
} from '../lib/types'
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  BUILTIN_COLUMNS,
  InputError,
  MIGRATIONS,
  backupSchema,
  parse,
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
type Manifest = { entryId: string; revision: number; minutes: number }

const MAX_TOKEN = 200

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
const monthBounds = (month: string): [string, string] => {
  const [y, m] = month.split('-').map(Number)
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
  return [`${month}-01`, `${next}-01`]
}

export class Store {
  private sql: StoreStorage['sql']

  constructor(private storage: StoreStorage) {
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

  read(): Workspace {
    const clients: Client[] = this.q<{ id: string; name: string; rate_cents: number; currency: string }>(
      `SELECT id, name, rate_cents, currency FROM wb_clients ORDER BY rowid`,
    ).map((c) => ({
      id: c.id,
      name: c.name,
      rateCents: Number(c.rate_cents),
      currency: c.currency,
      projects: [],
    }))
    const byClient = new Map(clients.map((c) => [c.id, c]))
    for (const p of this.q<{ client_id: string; name: string }>(
      `SELECT client_id, name FROM wb_projects ORDER BY client_id, position`,
    ))
      byClient.get(p.client_id)?.projects.push(p.name)

    const columns: Column[] = this.q<{ id: string; label: string; type: Column['type']; archived: number }>(
      `SELECT id, label, type, archived FROM wb_columns ORDER BY position, rowid`,
    ).map((c) => ({ id: c.id, label: c.label, type: c.type, archived: Boolean(c.archived) }))

    const entries: Entry[] = this.q<{
      id: string
      client_id: string
      date: string
      description: string
      minutes: number
      project: string
      note: string
      revision: number
    }>(
      `SELECT id, client_id, date, description, minutes, project, note, revision FROM wb_entries ORDER BY date, rowid`,
    ).map((e) => ({
      id: e.id,
      clientId: e.client_id,
      date: e.date,
      description: e.description,
      minutes: Number(e.minutes),
      project: e.project,
      prs: [],
      fields: {},
      note: e.note,
      revision: Number(e.revision),
    }))
    const byEntry = new Map(entries.map((e) => [e.id, e]))
    for (const p of this.q<{ entry_id: string; url: string }>(
      `SELECT entry_id, url FROM wb_entry_prs ORDER BY entry_id, position`,
    ))
      byEntry.get(p.entry_id)?.prs.push(p.url)
    for (const f of this.q<{ entry_id: string; column_id: string; value: string }>(
      `SELECT entry_id, column_id, value FROM wb_entry_fields`,
    )) {
      const e = byEntry.get(f.entry_id)
      if (e) e.fields[f.column_id] = f.value
    }

    const active = new Set(
      this.q<{ publication_id: string }>(
        `SELECT DISTINCT publication_id FROM wb_links WHERE revoked_at IS NULL`,
      ).map((r) => r.publication_id),
    )
    const publications: Publication[] = this.q<{
      id: string
      client_id: string
      month: string
      report: string
    }>(`SELECT id, client_id, month, report FROM wb_publications ORDER BY rowid`).map((p) => {
      const saved = this.manifest(p.id)
      return {
        id: p.id,
        clientId: p.client_id,
        report: JSON.parse(p.report) as Report,
        billingMinutes: saved.reduce((sum, entry) => sum + entry.minutes, 0),
        changed: this.changed(p.id, p.client_id, p.month, entries, saved),
        active: active.has(p.id),
      }
    })

    const invoices: Invoice[] = this.q<Row>(
      `SELECT i.*, p.month, p.version, p.report FROM wb_invoices i JOIN wb_publications p ON p.id = i.publication_id ORDER BY i.rowid`,
    ).map((i) => {
      const inv: Invoice = {
        id: String(i.id),
        publicationId: String(i.publication_id),
        client: (JSON.parse(String(i.report)) as Report).client,
        month: String(i.month),
        version: Number(i.version),
        currency: String(i.currency),
        rateCents: Number(i.rate_cents),
        minutes: Number(i.minutes),
        amountCents: Number(i.amount_cents),
        status: i.status as Invoice['status'],
        showHours: Boolean(i.show_hours),
        business: String(i.business),
        details: String(i.details),
      }
      if (i.number != null) inv.number = String(i.number)
      if (i.issued_at != null) inv.issuedAt = String(i.issued_at)
      return inv
    })

    return { clients, entries, columns, publications, invoices, revision: this.meta('revision') }
  }

  private manifest(publicationId: string): Manifest[] {
    return this.q<{ entry_id: string; revision: number; minutes: number }>(
      `SELECT entry_id, revision, minutes FROM wb_manifest WHERE publication_id = ? ORDER BY rowid`,
      publicationId,
    ).map((m) => ({ entryId: m.entry_id, revision: Number(m.revision), minutes: Number(m.minutes) }))
  }

  /** True when the live entries for the publication's client and month differ from its saved manifest. */
  private changed(
    publicationId: string,
    clientId: string,
    month: string,
    entries: Entry[],
    saved = this.manifest(publicationId),
  ): boolean {
    const [from, to] = monthBounds(month)
    const live = new Map(
      entries
        .filter((e) => e.clientId === clientId && e.date >= from && e.date < to)
        .map((e) => [e.id, e.revision]),
    )
    return saved.length !== live.size || saved.some((m) => live.get(m.entryId) !== m.revision)
  }

  async publicReport(token: string): Promise<Report | null> {
    if (
      typeof token !== 'string' ||
      token.length < 16 ||
      token.length > MAX_TOKEN ||
      !/^[A-Za-z0-9_-]+$/.test(token)
    )
      return null
    const digest = await sha256(token)
    const row = this.one<{ report: string }>(
      `SELECT p.report FROM wb_links l JOIN wb_publications p ON p.id = l.publication_id WHERE l.digest = ? AND l.revoked_at IS NULL`,
      digest,
    )
    return row ? (JSON.parse(row.report) as Report) : null
  }

  async run(command: Command): Promise<Outcome> {
    const { requestId, action } = parseCommand(command)
    const minted = action.op === 'publish' || action.op === 'link' ? await mintToken() : undefined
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

  private apply(a: Action, minted?: Minted): Outcome {
    switch (a.op) {
      case 'addClient': {
        const id = newId()
        this.q(
          `INSERT INTO wb_clients (id, name, rate_cents, currency) VALUES (?, ?, ?, ?)`,
          id,
          a.name,
          a.rateCents,
          a.currency,
        )
        this.writeProjects(id, a.projects)
        return { id }
      }
      case 'editClient': {
        this.client(a.id)
        const inUse = this.q<{ project: string }>(
          `SELECT DISTINCT project FROM wb_entries WHERE client_id = ? AND project <> ''`,
          a.id,
        )
        const missing = inUse.find((p) => !a.projects.includes(p.project))
        if (missing) throw new InputError(`Project "${missing.project}" still has work entries`)
        this.q(
          `UPDATE wb_clients SET name = ?, rate_cents = ?, currency = ? WHERE id = ?`,
          a.name,
          a.rateCents,
          a.currency,
          a.id,
        )
        this.q(`DELETE FROM wb_projects WHERE client_id = ?`, a.id)
        this.writeProjects(a.id, a.projects)
        return { id: a.id }
      }
      case 'log': {
        const id = newId()
        const e = this.normalizeEntry(a.entry)
        this.q(
          `INSERT INTO wb_entries (id, client_id, date, description, minutes, project, note, revision) VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
          id,
          e.clientId,
          e.date,
          e.description,
          e.minutes,
          e.project,
          e.note,
        )
        this.writeEntryChildren(id, e)
        return { id }
      }
      case 'update': {
        const cur = this.entryRevision(a.id, a.expectedRevision)
        const e = this.normalizeEntry(a.entry, a.id)
        this.q(
          `UPDATE wb_entries SET client_id = ?, date = ?, description = ?, minutes = ?, project = ?, note = ?, revision = ? WHERE id = ?`,
          e.clientId,
          e.date,
          e.description,
          e.minutes,
          e.project,
          e.note,
          cur + 1,
          a.id,
        )
        this.q(`DELETE FROM wb_entry_prs WHERE entry_id = ?`, a.id)
        this.q(`DELETE FROM wb_entry_fields WHERE entry_id = ?`, a.id)
        this.writeEntryChildren(a.id, e)
        return { id: a.id }
      }
      case 'remove': {
        this.entryRevision(a.id, a.expectedRevision)
        const claim = this.one<{ invoice_id: string }>(
          `SELECT invoice_id FROM wb_claims WHERE entry_id = ?`,
          a.id,
        )
        if (claim) throw new InputError(`Entry is billed by invoice ${claim.invoice_id}`)
        this.q(`DELETE FROM wb_entries WHERE id = ?`, a.id)
        return { id: a.id }
      }
      case 'addColumn': {
        const id = `col_${newId().replace(/-/g, '').slice(0, 16)}`
        const pos = Number(this.one<{ n: number }>(`SELECT COUNT(*) AS n FROM wb_columns`)?.n ?? 0)
        this.q(
          `INSERT INTO wb_columns (id, label, type, archived, position) VALUES (?, ?, ?, 0, ?)`,
          id,
          a.label,
          a.type,
          pos,
        )
        return { id }
      }
      case 'editColumn': {
        const ids = this.q<{ id: string }>(`SELECT id FROM wb_columns ORDER BY position, rowid`).map(
          (c) => c.id,
        )
        if (!ids.includes(a.id)) throw new InputError('Column not found')
        const order = ids.filter((x) => x !== a.id)
        order.splice(Math.min(a.position, order.length), 0, a.id)
        order.forEach((cid, i) => this.q(`UPDATE wb_columns SET position = ? WHERE id = ?`, i, cid))
        this.q(
          `UPDATE wb_columns SET label = ?, archived = ? WHERE id = ?`,
          a.label,
          a.archived ? 1 : 0,
          a.id,
        )
        return { id: a.id }
      }
      case 'saveVersion':
      case 'publish': {
        this.client(a.clientId)
        if (a.expectedRevision !== this.meta('revision'))
          throw new InputError('The work log changed since this preview. Refresh it before saving.')
        const state = this.read()
        const userCols = new Map(state.columns.map((c) => [c.id, c]))
        for (const cid of a.columnIds) {
          if ((BUILTIN_COLUMNS as readonly string[]).includes(cid)) continue
          const col = userCols.get(cid)
          if (!col) throw new InputError(`Unknown column ${cid}`)
          if (col.archived) throw new InputError(`Column "${col.label}" is archived`)
        }
        const [from, to] = monthBounds(a.month)
        const rows = state.entries.filter((e) => e.clientId === a.clientId && e.date >= from && e.date < to)
        if (rows.length === 0) throw new InputError('There is no work to save for this client and month')
        const version =
          Number(
            this.one<{ v: number | null }>(
              `SELECT MAX(version) AS v FROM wb_publications WHERE client_id = ? AND month = ?`,
              a.clientId,
              a.month,
            )?.v ?? 0,
          ) + 1
        const publishedAt = new Date().toISOString()
        const report = project(state, a.clientId, a.month, a.columnIds, version, publishedAt)
        const id = newId()
        this.q(
          `INSERT INTO wb_publications (id, client_id, month, version, published_at, column_ids, report) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          id,
          a.clientId,
          a.month,
          version,
          publishedAt,
          JSON.stringify(a.columnIds),
          JSON.stringify(report),
        )
        for (const e of rows)
          this.q(
            `INSERT INTO wb_manifest (publication_id, entry_id, revision, minutes) VALUES (?, ?, ?, ?)`,
            id,
            e.id,
            e.revision,
            e.minutes,
          )
        if (a.op === 'saveVersion') return { id }
        this.insertLink(id, minted!)
        return { id, token: minted!.token }
      }
      case 'link': {
        this.publication(a.id)
        this.q(
          `UPDATE wb_links SET revoked_at = ? WHERE publication_id = ? AND revoked_at IS NULL`,
          new Date().toISOString(),
          a.id,
        )
        this.insertLink(a.id, minted!)
        return { id: a.id, token: minted!.token }
      }
      case 'revoke': {
        this.publication(a.id)
        this.q(
          `UPDATE wb_links SET revoked_at = ? WHERE publication_id = ? AND revoked_at IS NULL`,
          new Date().toISOString(),
          a.id,
        )
        return { id: a.id }
      }
      case 'draft': {
        const pub = this.publication(a.publicationId)
        const existing = this.one<{ id: string }>(
          `SELECT id FROM wb_invoices WHERE publication_id = ? AND status = 'draft'`,
          pub.id,
        )
        if (existing) return { id: existing.id }
        const entries = this.read().entries
        if (!a.acceptChanges && this.changed(pub.id, pub.client_id, pub.month, entries))
          throw new InputError(
            'The work log changed since this version was saved. Accept the saved version or save a correction.',
          )
        const manifest = this.manifest(pub.id)
        const live = new Set(entries.map((e) => e.id))
        const gone = manifest.find((m) => !live.has(m.entryId))
        if (gone)
          throw new InputError('An entry in this version was deleted. Save a correction before invoicing.')
        for (const m of manifest) {
          const claim = this.one<{ invoice_id: string }>(
            `SELECT invoice_id FROM wb_claims WHERE entry_id = ?`,
            m.entryId,
          )
          if (claim) throw new InputError(`This version overlaps invoice ${claim.invoice_id}`)
        }
        const client = this.client(pub.client_id)
        const minutes = manifest.reduce((s, m) => s + m.minutes, 0)
        const amount = invoiceTotal(minutes, a.rateCents)
        if (!Number.isSafeInteger(amount)) throw new InputError('Invoice amount is too large')
        const id = newId()
        this.q(
          `INSERT INTO wb_invoices (id, publication_id, status, currency, rate_cents, minutes, amount_cents, show_hours, business, details) VALUES (?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?)`,
          id,
          pub.id,
          client.currency,
          a.rateCents,
          minutes,
          amount,
          a.showHours ? 1 : 0,
          a.business,
          a.details,
        )
        for (const m of manifest)
          this.q(`INSERT INTO wb_claims (entry_id, invoice_id) VALUES (?, ?)`, m.entryId, id)
        return { id }
      }
      case 'discard': {
        if (this.invoiceStatus(a.id) !== 'draft')
          throw new InputError('Only a draft invoice can be discarded')
        this.q(`DELETE FROM wb_claims WHERE invoice_id = ?`, a.id)
        this.q(`DELETE FROM wb_invoices WHERE id = ?`, a.id)
        return { id: a.id }
      }
      case 'issue': {
        if (this.invoiceStatus(a.id) !== 'draft') throw new InputError('Invoice is already issued')
        const seq = this.meta('invoiceSeq') + 1
        this.setMeta('invoiceSeq', seq)
        this.q(
          `UPDATE wb_invoices SET status = 'issued', number = ?, issued_at = ? WHERE id = ?`,
          `INV-${String(seq).padStart(4, '0')}`,
          new Date().toISOString(),
          a.id,
        )
        return { id: a.id }
      }
    }
  }

  private client(id: string): Client {
    const c = this.one<{ id: string; name: string; rate_cents: number; currency: string }>(
      `SELECT * FROM wb_clients WHERE id = ?`,
      id,
    )
    if (!c) throw new InputError('Client not found')
    const projects = this.q<{ name: string }>(
      `SELECT name FROM wb_projects WHERE client_id = ? ORDER BY position`,
      id,
    ).map((p) => p.name)
    return { id: c.id, name: c.name, rateCents: Number(c.rate_cents), currency: c.currency, projects }
  }

  private publication(id: string) {
    const p = this.one<{ id: string; client_id: string; month: string }>(
      `SELECT id, client_id, month FROM wb_publications WHERE id = ?`,
      id,
    )
    if (!p) throw new InputError('Saved version not found')
    return p
  }

  private invoiceStatus(id: string): string {
    const i = this.one<{ status: string }>(`SELECT status FROM wb_invoices WHERE id = ?`, id)
    if (!i) throw new InputError('Invoice not found')
    return i.status
  }

  private entryRevision(id: string, expected: number): number {
    const e = this.one<{ revision: number }>(`SELECT revision FROM wb_entries WHERE id = ?`, id)
    if (!e) throw new InputError('Entry not found')
    if (Number(e.revision) !== expected)
      throw new InputError(`Entry changed (current revision ${e.revision}). Reload and try again.`)
    return Number(e.revision)
  }

  private writeProjects(clientId: string, projects: string[]) {
    projects.forEach((name, i) =>
      this.q(`INSERT INTO wb_projects (client_id, name, position) VALUES (?, ?, ?)`, clientId, name, i),
    )
  }

  private insertLink(publicationId: string, minted: Minted) {
    this.q(
      `INSERT INTO wb_links (id, publication_id, digest, created_at) VALUES (?, ?, ?, ?)`,
      newId(),
      publicationId,
      minted.digest,
      new Date().toISOString(),
    )
  }

  private normalizeEntry(input: WorkInput, entryId?: string): Required<WorkInput> {
    const client = this.client(input.clientId)
    const proj = input.project ?? ''
    if (proj && !client.projects.includes(proj))
      throw new InputError(`Project "${proj}" does not belong to ${client.name}`)
    const fields: Record<string, string> = {}
    if (entryId) {
      const archived = this.q<{ column_id: string; value: string }>(
        'SELECT f.column_id, f.value FROM wb_entry_fields f JOIN wb_columns c ON c.id=f.column_id WHERE f.entry_id=? AND c.archived=1',
        entryId,
      )
      for (const f of archived) fields[f.column_id] = f.value
    }
    for (const [cid, raw] of Object.entries(input.fields ?? {})) {
      if (fields[cid] === raw) continue
      const col = this.one<{ type: string; archived: number; label: string }>(
        `SELECT type, archived, label FROM wb_columns WHERE id = ?`,
        cid,
      )
      if (!col) throw new InputError(`Unknown column ${cid}`)
      if (col.archived) throw new InputError(`Column "${col.label}" is archived`)
      if (raw === '') continue
      if (col.type === 'number' && !/^-?\d+(\.\d+)?$/.test(raw))
        throw new InputError(`Column "${col.label}" needs a number`)
      if (col.type === 'url') {
        let ok = false
        try {
          ok = new URL(raw).protocol === 'https:'
        } catch {}
        if (!ok) throw new InputError(`Column "${col.label}" needs an https URL`)
      }
      fields[cid] = raw
    }
    return {
      clientId: input.clientId,
      date: input.date,
      description: input.description,
      minutes: input.minutes,
      project: proj,
      prs: input.prs ?? [],
      fields,
      note: input.note ?? '',
    }
  }

  private writeEntryChildren(id: string, e: Required<WorkInput>) {
    e.prs.forEach((url, i) =>
      this.q(`INSERT INTO wb_entry_prs (entry_id, position, url) VALUES (?, ?, ?)`, id, i, url),
    )
    for (const [cid, value] of Object.entries(e.fields))
      this.q(`INSERT INTO wb_entry_fields (entry_id, column_id, value) VALUES (?, ?, ?)`, id, cid, value)
  }

  /** Portable business data. Excludes share-link digests, request receipts and any credentials. */
  backup(): Backup {
    const s = this.read()
    const pubs = this.q<{
      id: string
      client_id: string
      month: string
      version: number
      published_at: string
      column_ids: string
      report: string
    }>(`SELECT * FROM wb_publications ORDER BY rowid`)
    const invoices = this.q<Row>(`SELECT * FROM wb_invoices ORDER BY rowid`)
    return {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      revision: s.revision,
      invoiceSeq: this.meta('invoiceSeq'),
      clients: s.clients,
      columns: s.columns,
      entries: s.entries.map(
        ({ id, revision, clientId, date, description, minutes, project: p, prs, fields, note }) => ({
          id,
          revision,
          clientId,
          date,
          description,
          minutes,
          project: p,
          prs,
          fields,
          note,
        }),
      ),
      publications: pubs.map((p) => ({
        id: p.id,
        clientId: p.client_id,
        month: p.month,
        version: Number(p.version),
        publishedAt: p.published_at,
        columnIds: JSON.parse(p.column_ids),
        report: JSON.parse(p.report),
        manifest: this.manifest(p.id),
      })),
      invoices: invoices.map((i) => ({
        id: String(i.id),
        publicationId: String(i.publication_id),
        status: i.status as 'draft' | 'issued',
        number: i.number == null ? null : String(i.number),
        issuedAt: i.issued_at == null ? null : String(i.issued_at),
        currency: String(i.currency),
        rateCents: Number(i.rate_cents),
        minutes: Number(i.minutes),
        amountCents: Number(i.amount_cents),
        showHours: Boolean(i.show_hours),
        business: String(i.business),
        details: String(i.details),
        claims: this.q<{ entry_id: string }>(
          `SELECT entry_id FROM wb_claims WHERE invoice_id = ? ORDER BY rowid`,
          String(i.id),
        ).map((c) => c.entry_id),
      })),
    }
  }

  restore(data: unknown): void {
    const b = parse(backupSchema, data, 'backup')
    verifyBackup(b)
    this.storage.transactionSync(() => {
      for (const t of [
        'wb_clients',
        'wb_columns',
        'wb_entries',
        'wb_publications',
        'wb_invoices',
        'wb_links',
        'wb_receipts',
      ]) {
        if (this.one(`SELECT 1 AS x FROM ${t} LIMIT 1`))
          throw new InputError('Restore requires an empty workspace')
      }
      for (const c of b.clients) {
        this.q(
          `INSERT INTO wb_clients (id, name, rate_cents, currency) VALUES (?, ?, ?, ?)`,
          c.id,
          c.name,
          c.rateCents,
          c.currency,
        )
        this.writeProjects(c.id, c.projects)
      }
      b.columns.forEach((c, i) =>
        this.q(
          `INSERT INTO wb_columns (id, label, type, archived, position) VALUES (?, ?, ?, ?, ?)`,
          c.id,
          c.label,
          c.type,
          c.archived ? 1 : 0,
          i,
        ),
      )
      for (const e of b.entries) {
        this.q(
          `INSERT INTO wb_entries (id, client_id, date, description, minutes, project, note, revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          e.id,
          e.clientId,
          e.date,
          e.description,
          e.minutes,
          e.project,
          e.note,
          e.revision,
        )
        this.writeEntryChildren(e.id, e)
      }
      for (const p of b.publications) {
        this.q(
          `INSERT INTO wb_publications (id, client_id, month, version, published_at, column_ids, report) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          p.id,
          p.clientId,
          p.month,
          p.version,
          p.publishedAt,
          JSON.stringify(p.columnIds),
          JSON.stringify(p.report),
        )
        for (const m of p.manifest)
          this.q(
            `INSERT INTO wb_manifest (publication_id, entry_id, revision, minutes) VALUES (?, ?, ?, ?)`,
            p.id,
            m.entryId,
            m.revision,
            m.minutes,
          )
      }
      for (const i of b.invoices) {
        this.q(
          `INSERT INTO wb_invoices (id, publication_id, status, number, issued_at, currency, rate_cents, minutes, amount_cents, show_hours, business, details) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          i.id,
          i.publicationId,
          i.status,
          i.number,
          i.issuedAt,
          i.currency,
          i.rateCents,
          i.minutes,
          i.amountCents,
          i.showHours ? 1 : 0,
          i.business,
          i.details,
        )
        for (const c of i.claims)
          this.q(`INSERT INTO wb_claims (entry_id, invoice_id) VALUES (?, ?)`, c, i.id)
      }
      this.setMeta('revision', b.revision)
      this.setMeta('invoiceSeq', b.invoiceSeq)
    })
  }
}

/** Referential checks the schema can't express. Throws InputError before anything is written. */
function verifyBackup(b: Backup) {
  const fail = (msg: string): never => {
    throw new InputError(`Invalid backup: ${msg}`)
  }
  const dupes = (xs: string[], what: string) => {
    if (new Set(xs).size !== xs.length) fail(`duplicate ${what}`)
  }
  dupes(
    b.clients.map((c) => c.id),
    'client id',
  )
  dupes(
    b.columns.map((c) => c.id),
    'column id',
  )
  dupes(
    b.entries.map((e) => e.id),
    'entry id',
  )
  dupes(
    b.publications.map((p) => p.id),
    'publication id',
  )
  dupes(
    b.invoices.map((i) => i.id),
    'invoice id',
  )
  dupes(
    b.publications.map((p) => `${p.clientId}/${p.month}/${p.version}`),
    'publication version',
  )
  const clients = new Map(b.clients.map((c) => [c.id, c]))
  const columns = new Set(b.columns.map((c) => c.id))
  for (const c of b.columns)
    if ((BUILTIN_COLUMNS as readonly string[]).includes(c.id)) fail(`column id ${c.id} is reserved`)
  const entries = new Set(b.entries.map((e) => e.id))
  for (const e of b.entries) {
    const c = clients.get(e.clientId) ?? fail(`entry ${e.id} has unknown client`)
    if (e.project && !c.projects.includes(e.project)) fail(`entry ${e.id} has unknown project`)
    for (const cid of Object.keys(e.fields))
      if (!columns.has(cid)) fail(`entry ${e.id} has unknown column ${cid}`)
  }
  const pubs = new Map(b.publications.map((p) => [p.id, p]))
  for (const p of b.publications) {
    if (!clients.has(p.clientId)) fail(`publication ${p.id} has unknown client`)
    if (p.report.month !== p.month || p.report.version !== p.version)
      fail(`publication ${p.id} report does not match its version`)
    const { columns: fields, rows } = p.report
    if (
      !fields.length ||
      !p.manifest.length ||
      p.manifest.length !== rows.length ||
      fields.length !== p.columnIds.length ||
      fields.some((field, index) => field.id !== p.columnIds[index]) ||
      rows.some((row) => row.length !== fields.length)
    )
      fail('inconsistent report columns or rows')
    dupes(p.columnIds, 'report column')
    if (
      p.columnIds.includes('minutes')
        ? p.report.minutes !== p.manifest.reduce((s, m) => s + m.minutes, 0)
        : p.report.minutes !== undefined
    )
      fail('invalid report hours')
    if (!p.columnIds.includes('prs') && p.report.prCount !== undefined) fail('unexpected pull request count')
    dupes(
      p.manifest.map((m) => m.entryId),
      `manifest entry in ${p.id}`,
    )
  }
  const drafts = new Set<string>()
  const claimed = new Set<string>()
  const numbers = new Set<string>()
  for (const i of b.invoices) {
    const p = pubs.get(i.publicationId) ?? fail(`invoice ${i.id} has unknown publication`)
    if (i.status === 'draft') {
      if (drafts.has(i.publicationId)) fail(`more than one draft for publication ${i.publicationId}`)
      drafts.add(i.publicationId)
      if (i.number != null || i.issuedAt != null) fail(`draft invoice ${i.id} has a number`)
    } else {
      if (!i.number || !i.issuedAt) fail(`issued invoice ${i.id} is missing its number`)
      if (numbers.has(i.number!)) fail(`duplicate invoice number ${i.number}`)
      numbers.add(i.number!)
    }
    const manifest = new Set(p.manifest.map((m) => m.entryId))
    for (const c of i.claims) {
      if (!manifest.has(c)) fail(`invoice ${i.id} claims an entry outside its version`)
      if (!entries.has(c)) fail(`invoice ${i.id} claims a missing entry`)
      if (claimed.has(c)) fail(`entry ${c} is billed twice`)
      claimed.add(c)
    }
    if (i.claims.length !== manifest.size) fail('invoice has missing claims')
    if (
      i.minutes !== p.manifest.reduce((s, m) => s + m.minutes, 0) ||
      i.amountCents !== invoiceTotal(i.minutes, i.rateCents)
    )
      fail('incorrect invoice totals')
    if (i.number && (!/^INV-\d+$/.test(i.number) || Number(i.number.slice(4)) > b.invoiceSeq))
      fail('invalid invoice number')
  }
}
