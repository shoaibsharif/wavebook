import { z } from 'zod'
import type { Action } from '../lib/types'

/** Built-in report column IDs. User column IDs can never take these. */
export const BUILTIN_COLUMNS = ['description', 'prs', 'minutes', 'date', 'project'] as const

/** Safe, user-facing validation or conflict error. Its message may be shown to the caller. */
export class InputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InputError'
  }
}

export function validDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!m) return false
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const t = new Date(Date.UTC(y, mo - 1, d))
  return (
    t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d && y >= 1970 && y <= 9999
  )
}

function isHttps(value: string): boolean {
  try {
    const u = new URL(value)
    return u.protocol === 'https:' && u.hostname.length > 0 && !u.username && !u.password
  } catch {
    return false
  }
}

const unique = (xs: string[]) => new Set(xs).size === xs.length

export const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/, 'must be a valid id')
const text = (max: number) => z.string().trim().min(1, 'is required').max(max)
export const dateSchema = z.string().refine(validDate, 'must be a real date as YYYY-MM-DD')
export const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'must be a month as YYYY-MM')
const httpsSchema = z.string().trim().max(2000).refine(isHttps, 'must be an https URL')
const currencySchema = z.string().regex(/^[A-Z]{3}$/, 'must be a 3-letter ISO currency code')
const centsSchema = z.number().int().min(0).max(1_000_000_000)
export const revisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const projectsSchema = z.array(text(100)).max(100).refine(unique, 'project names must be unique')
const columnType = z.enum(['text', 'number', 'url'])
export const requestIdSchema = z.string().regex(/^[A-Za-z0-9_.:-]{1,200}$/, 'must be a valid request id')

export const workInputSchema = z.strictObject({
  clientId: idSchema,
  date: dateSchema,
  description: text(2000),
  minutes: z.number().int().min(1).max(100_000),
  project: z.string().trim().max(100).optional(),
  prs: z.array(httpsSchema).max(50).optional(),
  fields: z.record(idSchema, z.string().trim().max(2000)).optional(),
  note: z.string().max(5000).optional(),
})

const clientBody = {
  name: text(200),
  rateCents: centsSchema,
  currency: currencySchema,
  projects: projectsSchema,
}

export const actionSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('addClient'), ...clientBody }),
  z.strictObject({ op: z.literal('editClient'), id: idSchema, ...clientBody }),
  z.strictObject({ op: z.literal('log'), entry: workInputSchema }),
  z.strictObject({
    op: z.literal('update'),
    id: idSchema,
    expectedRevision: revisionSchema,
    entry: workInputSchema,
  }),
  z.strictObject({ op: z.literal('remove'), id: idSchema, expectedRevision: revisionSchema }),
  z.strictObject({ op: z.literal('addColumn'), label: text(100), type: columnType }),
  z.strictObject({
    op: z.literal('editColumn'),
    id: idSchema,
    label: text(100),
    archived: z.boolean(),
    position: z.number().int().min(0).max(10_000),
  }),
  z.strictObject({
    op: z.enum(['saveVersion', 'publish']),
    clientId: idSchema,
    month: monthSchema,
    columnIds: z.array(idSchema).min(1).max(200).refine(unique, 'column ids must be unique'),
    expectedRevision: revisionSchema,
  }),
  z.strictObject({ op: z.literal('link'), id: idSchema }),
  z.strictObject({ op: z.literal('revoke'), id: idSchema }),
  z.strictObject({
    op: z.literal('draft'),
    publicationId: idSchema,
    rateCents: centsSchema,
    showHours: z.boolean(),
    business: text(500),
    details: z.string().trim().max(5000),
    acceptChanges: z.boolean(),
  }),
  z.strictObject({ op: z.literal('discard'), id: idSchema }),
  z.strictObject({ op: z.literal('issue'), id: idSchema }),
])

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
    action: parse(actionSchema, rest, 'command') as Action,
  }
}

// ---- Backup archive ----

const reportSchema = z.strictObject({
  client: z.string().max(200),
  month: monthSchema,
  version: z.number().int().min(1),
  publishedAt: z.string().max(40),
  columns: z.array(
    z.strictObject({
      id: idSchema,
      label: z.string().max(100),
      type: z.enum(['text', 'number', 'url', 'prs', 'hours']),
    }),
  ),
  rows: z.array(z.array(z.union([z.string(), z.array(z.string())]))),
  minutes: z.number().int().min(0).optional(),
  prCount: z.number().int().min(0).optional(),
})

export const BACKUP_FORMAT = 'wavebook.backup'
export const BACKUP_VERSION = 1

export const backupSchema = z.strictObject({
  format: z.literal(BACKUP_FORMAT),
  version: z.literal(BACKUP_VERSION),
  revision: revisionSchema,
  invoiceSeq: z.number().int().min(0),
  clients: z.array(z.strictObject({ id: idSchema, ...clientBody })),
  columns: z.array(
    z.strictObject({ id: idSchema, label: text(100), type: columnType, archived: z.boolean() }),
  ),
  entries: z.array(
    z.strictObject({
      id: idSchema,
      revision: z.number().int().min(1),
      clientId: idSchema,
      date: dateSchema,
      description: text(2000),
      minutes: z.number().int().min(1).max(100_000),
      project: z.string().max(100),
      prs: z.array(httpsSchema).max(50),
      fields: z.record(idSchema, z.string().max(2000)),
      note: z.string().max(5000),
    }),
  ),
  publications: z.array(
    z.strictObject({
      id: idSchema,
      clientId: idSchema,
      month: monthSchema,
      version: z.number().int().min(1),
      publishedAt: z.string().max(40),
      columnIds: z.array(idSchema),
      report: reportSchema,
      manifest: z.array(
        z.strictObject({
          entryId: idSchema,
          revision: z.number().int().min(1),
          minutes: z.number().int().min(1),
        }),
      ),
    }),
  ),
  invoices: z.array(
    z.strictObject({
      id: idSchema,
      publicationId: idSchema,
      status: z.enum(['draft', 'issued']),
      number: z.string().max(50).nullable(),
      issuedAt: z.string().max(40).nullable(),
      currency: currencySchema,
      rateCents: centsSchema,
      minutes: z.number().int().min(0),
      amountCents: z.number().int().min(0),
      showHours: z.boolean(),
      business: z.string().max(500),
      details: z.string().max(5000),
      claims: z.array(idSchema),
    }),
  ),
})
export type Backup = z.infer<typeof backupSchema>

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
