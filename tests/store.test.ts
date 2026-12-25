import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Store, InputError, sha256, type StoreStorage } from '../src/server/store'
import type { Action, Outcome } from '../src/lib/types'
import { MIGRATIONS, type Backup } from '../src/server/store-schema'
import { line } from './fixtures'
import { parsePaymentUrl } from '../src/lib/invoice'
import { buildTimeInvoiceLines } from '../src/lib/time'

function assertNoTableContains(db: DatabaseSync, needle: string) {
  const tables = db
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`)
    .all() as { name: string }[]
  assert(tables.length > 0)
  for (const { name } of tables) {
    const dump = JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all())
    assert(!dump.includes(needle), `table ${name} leaked secret string`)
  }
}

/** node:sqlite adapter matching the slice of DurableObjectStorage the store uses. */
function memoryStorage(db = new DatabaseSync(':memory:')): StoreStorage & { db: DatabaseSync } {
  let depth = 0
  return {
    db,
    sql: {
      exec: (query, ...params) => {
        if (params.length > 100) throw new Error('too many SQL variables')
        return { toArray: () => db.prepare(query).all(...params) as never[] }
      },
    },
    transactionSync(fn) {
      if (depth > 0) return fn()
      db.exec('BEGIN')
      depth++
      try {
        const out = fn()
        db.exec('COMMIT')
        return out
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      } finally {
        depth--
      }
    },
  }
}

let n = 0
const rid = () => `req-${++n}`

async function setup() {
  const storage = memoryStorage()
  const store = new Store(storage)
  const run = (a: Action, requestId = rid()): Promise<Outcome> => store.run({ ...a, requestId })
  const { id: clientId } = await run({ op: 'addClient', name: 'Office', rateCents: 10000 })
  const { id: projectId } = await run({
    op: 'addProject',
    clientId,
    name: 'Identity',
    billingMethod: 'service_rate',
  })
  const { id: serviceId } = await run({ op: 'addService', name: 'Design', rateCents: 12000 })
  const entry = { clientId, projectId, serviceId, date: '2026-12-01', minutes: 45, note: 'Concepts' }
  const log = async (minutes: number | null = 45) =>
    (await run({ op: 'logTime', entry: { ...entry, minutes } })).id
  const standalone = async (customNumber = '') =>
    (await run({ op: 'draftInvoice', clientId, design: { customNumber, lineItems: [line] } })).id
  return { storage, store, run, clientId, projectId, serviceId, entry, log, standalone }
}

const rejects = (promise: Promise<unknown>, match: RegExp) =>
  assert.rejects(promise, (e: unknown) => e instanceof InputError && match.test(e.message))

test('upgrades populated v1 with foreign keys enabled, retaining claims, snapshots, IDs and exact amounts', async () => {
  const storage = memoryStorage()
  const { db } = storage
  db.exec(
    'PRAGMA foreign_keys=ON; CREATE TABLE wb_schema (version INTEGER NOT NULL); INSERT INTO wb_schema VALUES(1)',
  )
  for (const stmt of MIGRATIONS[0]) db.exec(stmt)
  db.exec(`
    INSERT INTO wb_meta VALUES('revision',17),('invoiceSeq',9);
    INSERT INTO wb_clients VALUES ('c','Current name',7000,'EUR'), ('other','Other',1,'USD');
    INSERT INTO wb_projects VALUES ('c','Web',0),('other','Web',0);
    INSERT INTO wb_entries VALUES ('e','c','2026-01-10','Design',90,'Web','Handoff',4), ('f','c','2026-01-11','Meeting',1,'','',2);
    INSERT INTO wb_columns VALUES ('col','Task','text',0,0);
    INSERT INTO wb_entry_fields VALUES ('e','col','Storyboard');
    INSERT INTO wb_entry_prs VALUES ('e',0,'https://example.org/1');
    INSERT INTO wb_publications VALUES ('p','c','2026-01',1,'2026-02-01T00:00:00Z','[]','{"client":"Original name"}');
    INSERT INTO wb_manifest VALUES ('p','e',3,81);
    INSERT INTO wb_links VALUES ('l','p','old','2026-02-01T00:00:00Z',NULL);
    INSERT INTO wb_invoices VALUES ('i','p','issued','INV-0009','2026-02-01T00:00:00Z','EUR',7777,81,10499,0,'Agency','Wire');
    INSERT INTO wb_claims VALUES ('e','i');
    INSERT INTO wb_receipts VALUES ('old','log','hash','e');
  `)
  const store = new Store(storage)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  assert.equal(db.prepare('SELECT version FROM wb_schema').get()?.version, 6)
  const state = store.read()
  assert.equal(state.revision, 17)
  assert.equal(state.services.length, 0)
  assert.equal(state.clients[0].email, '')
  assert.equal(state.clients[0].paymentTermsDays, null)
  assert.equal(state.projects[0].billingMethod, 'client_rate')
  assert.equal(state.projects[0].budgetType, 'none')
  assert.equal(state.projects[0].budgetValue, 0)
  assert.deepEqual(state.entries[0], {
    id: 'e',
    date: '2026-01-10',
    clientId: 'c',
    projectId: 'proj_1',
    serviceId: null,
    note: 'Design\nHandoff',
    revision: 4,
    billable: true,
    minutes: 90,
    invoiceId: 'i',
  })
  assert.equal(state.entries[1].note, 'Meeting')
  assert.equal(state.entries[1].projectId, null)
  const [invoice] = state.invoices
  assert.deepEqual(invoice.entryIds, ['e'])
  assert.equal(invoice.client, 'Original name')
  assert.equal(invoice.design.billTo, 'Original name')
  assert.equal(invoice.showHours, false)
  assert.equal(invoice.number, 'INV-0009')
  assert.equal(invoice.amountCents, 10499)
  assert.equal(invoice.paidTotalCents, 0)
  assert.equal(invoice.balanceDueCents, 10499)
  assert.deepEqual(invoice.payments, [])
  assert.equal(invoice.design.lineItems.length, 1)
  assert.equal(invoice.design.lineItems[0].minutes, 81)
  assert.equal(invoice.design.lineItems[0].amountOverrideCents, 10499)
  assert.equal(invoice.activeLink, false)
  assert.equal(store.backup().invoiceSeq, 9)
  assert.deepEqual(new Store(storage).read(), state)
  const restored = new Store(memoryStorage())
  restored.restore(store.backup())
  assert.deepEqual(restored.read(), state)
  await rejects(
    store.run({ op: 'removeTime', id: 'e', expectedRevision: 4, requestId: rid() }),
    /billed by invoice i/,
  )
  for (const table of [
    'wb_claims_tmp',
    'wb_entries',
    'wb_links',
    'wb_publications',
    'wb_manifest',
    'wb_entry_fields',
    'wb_entry_prs',
    'wb_columns',
  ]) {
    assert.equal(db.prepare('SELECT name FROM sqlite_master WHERE name=?').get(table), undefined)
  }
})

test('upgrades v2 paid invoices (including $0 paid, draft stray fields, and NULL payment_note) into payments ledger', () => {
  const storage = memoryStorage()
  const { db } = storage
  db.exec(
    'PRAGMA foreign_keys=ON; CREATE TABLE wb_schema (version INTEGER NOT NULL); INSERT INTO wb_schema VALUES(2)',
  )
  for (const stmt of MIGRATIONS[0]) db.exec(stmt)
  for (const stmt of MIGRATIONS[1]) db.exec(stmt)
  const makeDesign = (rateCents = 10000) =>
    JSON.stringify({
      template: 'plain',
      font: 'sans',
      accent: '#1e293b',
      headerStyle: 'plain',
      logoDataUrl: '',
      title: 'Invoice',
      subtitle: '',
      businessName: '',
      fromLabel: 'From',
      billToLabel: 'Bill to',
      billTo: 'Studio',
      customNumber: '',
      poNumber: '',
      issueDate: '2026-01-10',
      dueDate: '2026-01-24',
      showUnit: true,
      columnLabels: { description: 'Description', quantity: 'Quantity', rate: 'Rate', amount: 'Amount' },
      lineItems: [{ ...line, rateCents }],
      discount: { type: 'none', value: 0, label: 'Discount' },
      tax: { rate: 0, label: 'Tax', taxNumber: '' },
      detailsLabel: 'Payment details',
      notesLabel: 'Notes',
      notes: '',
      totalLabel: 'Total',
      footer: '',
    })
  const insert = db.prepare(
    `INSERT INTO wb_invoices (id,client_id,client_name,status,number,issued_at,sent_at,paid_at,payment_note,currency,show_hours,business,details,design,amount_cents,revision)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  )
  insert.run(
    'inv-legacy-paid',
    null,
    'Studio',
    'issued',
    'INV-0001',
    '2026-01-10T00:00:00Z',
    '2026-01-10T01:00:00Z',
    '2026-01-20T14:30:00Z',
    'Legacy wire',
    'USD',
    1,
    '',
    '',
    makeDesign(10000),
    15000,
    3,
  )
  insert.run(
    'inv-legacy-open',
    null,
    'Studio',
    'issued',
    'INV-0002',
    '2026-01-11T00:00:00Z',
    null,
    null,
    '',
    'USD',
    1,
    '',
    '',
    makeDesign(10000),
    15000,
    1,
  )
  insert.run(
    'inv-legacy-zero-paid',
    null,
    'Studio',
    'issued',
    'INV-0003',
    '2026-01-12T00:00:00Z',
    null,
    '2026-01-21',
    'Complimentary',
    'USD',
    1,
    '',
    '',
    makeDesign(0),
    0,
    2,
  )
  insert.run(
    'inv-legacy-draft-stray',
    null,
    'Studio',
    'draft',
    null,
    null,
    null,
    '2026-01-22',
    'Stray draft note',
    'USD',
    1,
    '',
    '',
    makeDesign(10000),
    15000,
    1,
  )
  const store = new Store(storage)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  assert.equal(db.prepare('SELECT version FROM wb_schema').get()?.version, 6)
  const state = store.read()
  const [paidInv, openInv, zeroPaidInv, draftInv] = state.invoices
  assert.equal(paidInv.paidAt, '2026-01-20')
  assert.equal(paidInv.paidTotalCents, 15000)
  assert.equal(paidInv.balanceDueCents, 0)
  assert.equal(paidInv.payments.length, 1)
  assert.equal(paidInv.payments[0].amountCents, 15000)
  assert.equal(paidInv.payments[0].paidAt, '2026-01-20')
  assert.equal(paidInv.payments[0].method, '')
  assert.equal(paidInv.payments[0].note, 'Legacy wire')
  assert.equal(openInv.paidAt, undefined)
  assert.equal(openInv.paidTotalCents, 0)
  assert.equal(openInv.balanceDueCents, 15000)
  assert.deepEqual(openInv.payments, [])
  assert.equal(zeroPaidInv.paidAt, '2026-01-21')
  assert.equal(zeroPaidInv.paidTotalCents, 0)
  assert.equal(zeroPaidInv.balanceDueCents, 0)
  assert.equal(zeroPaidInv.payments.length, 1)
  assert.equal(zeroPaidInv.payments[0].amountCents, 0)
  assert.equal(zeroPaidInv.payments[0].note, 'Complimentary')
  assert.equal(draftInv.paidAt, undefined)
  assert.deepEqual(draftInv.payments, [])
  // Re-opening the store does not duplicate migrated rows and backup/restore round-trips cleanly.
  assert.deepEqual(new Store(storage).read(), state)
  const restored = new Store(memoryStorage())
  restored.restore(store.backup())
  assert.deepEqual(restored.read(), state)

  // Verify COALESCE(payment_note, '') handles a nullable payment_note column without failing NOT NULL.
  const nullable = memoryStorage()
  nullable.db.exec(`
    CREATE TABLE wb_schema (version INTEGER NOT NULL); INSERT INTO wb_schema VALUES(2);
    CREATE TABLE wb_meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
    CREATE TABLE wb_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE wb_clients (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL DEFAULT '', billing_address TEXT NOT NULL DEFAULT '', rate_cents INTEGER NOT NULL, currency TEXT NOT NULL, payment_terms_days INTEGER, archived INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE wb_projects (id TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES wb_clients(id) ON DELETE CASCADE, name TEXT NOT NULL, billing_method TEXT NOT NULL DEFAULT 'client_rate', rate_cents INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0, UNIQUE (client_id, name));
    CREATE TABLE wb_services (id TEXT PRIMARY KEY, name TEXT NOT NULL, rate_cents INTEGER NOT NULL DEFAULT 0, billable INTEGER NOT NULL DEFAULT 1, archived INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE wb_time_entries (id TEXT PRIMARY KEY, client_id TEXT REFERENCES wb_clients(id), project_id TEXT REFERENCES wb_projects(id), service_id TEXT REFERENCES wb_services(id), date TEXT NOT NULL, minutes INTEGER CHECK (minutes >= 0), note TEXT NOT NULL DEFAULT '', billable INTEGER NOT NULL DEFAULT 1, revision INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE wb_invoices (id TEXT PRIMARY KEY, client_id TEXT REFERENCES wb_clients(id), client_name TEXT NOT NULL DEFAULT '', status TEXT NOT NULL CHECK (status IN ('draft','issued')), number TEXT UNIQUE, issued_at TEXT, sent_at TEXT, paid_at TEXT, payment_note TEXT, currency TEXT NOT NULL, show_hours INTEGER NOT NULL DEFAULT 1, business TEXT NOT NULL DEFAULT '', details TEXT NOT NULL DEFAULT '', design TEXT NOT NULL, amount_cents INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE wb_claims (entry_id TEXT PRIMARY KEY REFERENCES wb_time_entries(id), invoice_id TEXT NOT NULL REFERENCES wb_invoices(id) ON DELETE CASCADE);
    CREATE TABLE wb_invoice_links (id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL REFERENCES wb_invoices(id) ON DELETE CASCADE, digest TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, revoked_at TEXT);
    CREATE TABLE wb_receipts (request_id TEXT PRIMARY KEY, op TEXT NOT NULL, fingerprint TEXT NOT NULL, result_id TEXT NOT NULL);
  `)
  nullable.db
    .prepare(
      `INSERT INTO wb_invoices VALUES ('inv-null-note',NULL,'Studio','issued','INV-0001','2026-01-10T00:00:00Z',NULL,'2026-01-15',NULL,'USD',1,'','',?,15000,1)`,
    )
    .run(makeDesign(10000))
  const migratedNull = new Store(nullable)
  assert.equal(migratedNull.read().invoices[0].payments[0].note, '')
})

test('upgrades populated v3 schema cleanly to latest preserving payments, budgets, links, claims and billing', async () => {
  const storage = memoryStorage()
  const { db } = storage
  db.exec(
    'PRAGMA foreign_keys=ON; CREATE TABLE wb_schema (version INTEGER NOT NULL); INSERT INTO wb_schema VALUES(3)',
  )
  for (const stmt of MIGRATIONS[0]) db.exec(stmt)
  for (const stmt of MIGRATIONS[1]) db.exec(stmt)
  for (const stmt of MIGRATIONS[2]) db.exec(stmt)

  const liveToken = 'V3LiveInvoiceToken_0123456789abcdefghijklmn'
  const liveDigest = await sha256(liveToken)
  const v3Design = JSON.stringify({
    template: 'plain',
    font: 'sans',
    accent: '#1e293b',
    headerStyle: 'plain',
    logoDataUrl: '',
    title: 'Invoice',
    subtitle: '',
    businessName: 'Legacy Studio',
    fromLabel: 'From',
    billToLabel: 'Bill to',
    billTo: 'Northwind',
    customNumber: '',
    poNumber: '',
    issueDate: '2026-10-01',
    dueDate: '2026-10-31',
    showUnit: true,
    columnLabels: { description: 'Description', quantity: 'Quantity', rate: 'Rate', amount: 'Amount' },
    lineItems: [line],
    discount: { type: 'none', value: 0, label: 'Discount' },
    tax: { rate: 0, label: 'Tax', taxNumber: '' },
    detailsLabel: 'Payment details',
    notesLabel: 'Notes',
    notes: '',
    totalLabel: 'Total',
    footer: '',
  })
  const v3Billing = JSON.stringify({
    businessName: 'Legacy Studio',
    businessDetails: 'Legacy Studio\n1 Main St',
    logoDataUrl: '',
    headerStyle: 'plain',
    invoicePrefix: 'V3-',
    defaultPaymentTermsDays: 21,
    defaultHourlyRateCents: 12000,
    defaultCurrency: 'USD',
    weekStart: 1,
    defaultDetails: 'Wire',
    defaultNotes: '',
    defaultFooter: '',
    defaultTemplate: 'plain',
    defaultFont: 'sans',
    defaultAccent: '#1e293b',
    defaultTaxLabel: 'Tax',
    defaultTaxRate: 0,
    defaultTaxNumber: '',
  })

  db.exec(`
    INSERT INTO wb_meta VALUES ('revision', 22), ('invoiceSeq', 3);
    INSERT INTO wb_clients VALUES ('c-v3', 'Northwind', 'ap@nw.example', '10 Pier', 12000, 'USD', 21, 0);
    INSERT INTO wb_projects VALUES ('p-v3', 'c-v3', 'Platform', 'project_rate', 12000, 0, 'hours', 600);
    INSERT INTO wb_services VALUES ('s-v3', 'Engineering', 12000, 1, 0);
    INSERT INTO wb_time_entries VALUES ('e-v3', 'c-v3', 'p-v3', 's-v3', '2026-10-01', 90, 'API work', 1, 2);
  `)
  db.prepare(`INSERT INTO wb_settings VALUES ('billing', ?)`).run(v3Billing)
  db.prepare(
    `INSERT INTO wb_invoices (id,client_id,client_name,status,number,issued_at,sent_at,currency,show_hours,business,details,design,amount_cents,revision)
     VALUES ('inv-v3','c-v3','Northwind','issued','V3-0003','2026-10-01T00:00:00Z','2026-10-02T00:00:00Z','USD',1,'Legacy Studio','Wire',?,15000,3)`,
  ).run(v3Design)
  db.exec(`
    INSERT INTO wb_claims VALUES ('e-v3', 'inv-v3');
    INSERT INTO wb_invoice_payments VALUES
      ('pm-v3-1', 'inv-v3', 5000, '2026-10-05', 'bank_transfer', 'Deposit'),
      ('pm-v3-2', 'inv-v3', 4000, '2026-10-12', 'card', 'Milestone 2');
  `)
  db.prepare(`INSERT INTO wb_invoice_links VALUES ('lnk-v3', 'inv-v3', ?, '2026-10-02T00:00:00Z', NULL)`).run(
    liveDigest,
  )

  const store = new Store(storage)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  assert.equal(db.prepare('SELECT version FROM wb_schema').get()?.version, 6)

  const state = store.read()
  assert.equal(state.revision, 22)
  assert.equal(state.billing.invoicePrefix, 'V3-')
  assert.equal(state.billing.estimatePrefix, 'EST-')
  assert.equal(state.billing.defaultEstimateValidDays, 30)
  assert.equal(state.projects[0].budgetType, 'hours')
  assert.equal(state.projects[0].budgetValue, 600)
  assert.equal(state.entries[0].invoiceId, 'inv-v3')
  assert.equal(state.invoices[0].payments.length, 2)
  assert.equal(state.invoices[0].paidTotalCents, 9000)
  assert.equal(state.invoices[0].balanceDueCents, 6000)
  assert.equal(state.invoices[0].activeLink, true)
  assert.deepEqual(state.estimates, [])
  assert.deepEqual(state.recurringSchedules, [])
  assert.equal((await store.publicInvoice(liveToken))?.number, 'V3-0003')

  // Idempotent reopen preserves exact state.
  assert.deepEqual(new Store(storage).read(), state)

  // First sent estimate after upgrade is numbered EST-0001.
  const { id: estId } = await store.run({
    op: 'draftEstimate',
    clientId: 'c-v3',
    design: { dueDate: '2099-12-31', lineItems: [line] },
    requestId: rid(),
  })
  await store.run({ op: 'sendEstimate', id: estId, requestId: rid() })
  assert.equal(store.read().estimates[0].number, 'EST-0001')
})

test('failed migration rolls back the complete transaction with the original version', () => {
  const storage = memoryStorage()
  const { db } = storage
  db.exec('CREATE TABLE wb_schema (version INTEGER NOT NULL); INSERT INTO wb_schema VALUES (1)')
  for (const stmt of MIGRATIONS[0]) db.exec(stmt)
  db.exec('CREATE TABLE wb_invoice_links (collision TEXT)')
  assert.throws(() => new Store(storage), /already exists/)
  assert.equal(db.prepare('SELECT version FROM wb_schema').get()?.version, 1)
  assert.deepEqual(db.prepare('SELECT * FROM wb_entries').all(), [])
  assert.throws(() => db.prepare('SELECT * FROM wb_time_entries'), /no such table/)
  db.exec('UPDATE wb_schema SET version=99')
  assert.throws(() => new Store(storage), /newer/)
})

test('strict commands, foreign keys, client-project pairing and archive updates', async () => {
  const { run, store, entry, clientId, projectId, serviceId } = await setup()
  const other = (await run({ op: 'addClient', name: 'Other' })).id
  const revision = store.revision
  for (const bad of [
    { date: '2026-02-29' },
    { minutes: -1 },
    { minutes: 0.2 },
    { minutes: 100001 },
    { clientId: 'missing' },
    { serviceId: 'missing' },
    { clientId: other },
    { projectId: 'missing' },
    { prs: [] },
  ])
    await rejects(run({ op: 'logTime', entry: { ...entry, ...bad } }), /Invalid|not found|does not belong/)
  await rejects(run({ op: 'addProject', clientId, name: 'Identity' }), /already exists/)
  await rejects(run({ op: 'editClient', id: clientId, currency: 'xxx' }), /currency/)
  await rejects(run({ op: 'editService', id: serviceId, rateCents: -5 }), /rateCents/)
  assert.equal(store.revision, revision)
  await run({ op: 'editClient', id: clientId, email: 'pay@example.org', archived: true })
  await run({ op: 'editProject', id: projectId, name: 'New name', archived: true })
  await run({ op: 'editService', id: serviceId, billable: false, archived: true })
  await run({ op: 'logTime', entry })
  const s = store.read()
  assert(s.clients[0].archived && s.projects[0].archived && s.services[0].archived)
  assert.equal(s.entries[0].billable, false)
  assert.equal(s.projects[0].name, 'New name')
  assert.equal(s.clients[0].email, 'pay@example.org')
  await rejects(run({ op: 'editProject', id: projectId, clientId: other }), /Cannot move/)
})

test('request replay is stable, conflicts fail, optimistic edits preserve null and zero', async () => {
  const { run, store, entry } = await setup()
  const { id } = await run({ op: 'logTime', entry: { ...entry, minutes: null } }, 'same')
  assert.equal(store.read().entries[0].minutes, null)
  assert.deepEqual(await run({ op: 'logTime', entry: { ...entry, minutes: null } }, 'same'), { id })
  assert.equal(store.revision, 4)
  await rejects(run({ op: 'logTime', entry }, 'same'), /different request/)
  await run({ op: 'setTimeMinutes', id, expectedRevision: 1, minutes: 0 })
  assert.equal(store.read().entries[0].minutes, 0)
  await rejects(run({ op: 'removeTime', id, expectedRevision: 1 }), /revision/)
  await run({ op: 'updateTime', id, expectedRevision: 2, entry: { note: 'Edited' } })
  assert.equal(store.read().entries[0].revision, 3)
  await run({ op: 'removeTime', id, expectedRevision: 3 })
  assert.equal(store.read().entries.length, 0)
})

test('timer references are validated and billing settings survive restart without seeding rows', async () => {
  const { storage, store, run, entry } = await setup()
  const timer = {
    clientId: entry.clientId,
    serviceId: entry.serviceId,
    projectId: entry.projectId,
    note: 'Clock',
    billable: true,
    startedAt: '2026-12-01T10:00:00Z',
    accumulatedSeconds: 10,
    running: true,
  }
  await rejects(run({ op: 'setTimer', timer: { ...timer, startedAt: null } }), /start time/)
  await rejects(run({ op: 'setTimer', timer: { ...timer, serviceId: 'unknown' } }), /Service/)
  await run({ op: 'setTimer', timer })
  await run({
    op: 'updateBilling',
    billing: { defaultCurrency: 'CAD', weekStart: 1, defaultHourlyRateCents: 8800 },
  })
  await run({ op: 'updateBilling', billing: { businessName: 'Solo' } })
  const restarted = new Store(storage)
  assert.equal(restarted.read().billing.weekStart, 1)
  assert.deepEqual(restarted.read().timer, timer)
  await run({ op: 'setTimer', timer: null })
  assert.equal(store.read().timer, null)
  await run({ op: 'addClient', name: 'Canadian client' })
  assert.equal(store.read().clients.at(-1)?.currency, 'CAD')
  assert.deepEqual(new Store(memoryStorage()).read().services, [])
})

test('line editor metadata is discarded and a failed claim insert leaves no draft or receipt', async () => {
  const { storage, run, store, clientId, log } = await setup()
  const entryIds = [await log(), await log()]
  const state = store.read()
  const lineItems = buildTimeInvoiceLines('simple', state.entries, state)
  const action: Action = { op: 'draftInvoice', clientId, entryIds, design: { lineItems } }
  storage.db.exec(
    `CREATE TRIGGER fail_second BEFORE INSERT ON wb_claims WHEN (SELECT COUNT(*) FROM wb_claims)=1 BEGIN SELECT RAISE(ABORT, 'claim failure'); END`,
  )
  await assert.rejects(run(action, 'retry-draft'), /claim failure/)
  assert.deepEqual(store.read(), state)
  storage.db.exec('DROP TRIGGER fail_second')
  const draft = await run(action, 'retry-draft')
  const invoice = store.read().invoices[0]
  assert.equal(invoice.id, draft.id)
  assert.deepEqual(invoice.entryIds, entryIds)
  assert(!('entryIds' in invoice.design.lineItems[0]))
})

test('week copy resets claims and distinguishes blank and copied minutes', async () => {
  const { run, store, log, clientId } = await setup()
  const id = await log()
  await run({ op: 'draftInvoice', clientId, entryIds: [id] })
  await run({ op: 'copyWeek', from: '2026-11-29', to: '2026-12-06' })
  await run({ op: 'copyWeek', from: '2026-11-29', to: '2026-12-13', copyMinutes: true })
  const [, blank, copied] = store.read().entries
  assert.equal(blank.date, '2026-12-08')
  assert.equal(blank.minutes, null)
  assert.equal(copied.date, '2026-12-15')
  assert.equal(copied.minutes, 45)
  assert.equal(copied.invoiceId, null)
  assert.notEqual(copied.id, id)
  await rejects(run({ op: 'copyWeek', from: '2026-12-01', to: '2026-12-02' }), /different week/)
})

test('invalid batches cannot claim any time even with custom line items', async () => {
  const { run, store, log, clientId, entry } = await setup()
  const good = await log()
  const other = (await run({ op: 'addClient', name: 'Other' })).id
  const wrong = (await run({ op: 'logTime', entry: { ...entry, clientId: other, projectId: null } })).id
  const free = (await run({ op: 'logTime', entry: { ...entry, billable: false } })).id
  for (const invalid of [await log(null), await log(0), wrong, free, good, 'missing']) {
    await rejects(
      run({ op: 'draftInvoice', clientId, entryIds: [good, invalid], design: { lineItems: [line] } }),
      /billable|another client|duplicate|not found/,
    )
  }
  assert.equal(store.read().invoices.length, 0)
  assert(store.read().entries.every((e) => !e.invoiceId))
  await run({ op: 'draftInvoice', clientId, entryIds: [good], design: { lineItems: [line] } })
  assert.equal(store.read().invoices[0].amountCents, 15000)
})

test('draft claims are atomic, exclusive and locked until discard', async () => {
  const { run, store, log, clientId } = await setup()
  const first = await log(),
    second = await log(),
    third = await log()
  const { id } = await run({ op: 'draftInvoice', clientId, entryIds: [second, first] })
  const [invoice] = store.read().invoices
  assert.equal(invoice.amountCents, 18000)
  assert.equal(invoice.design.lineItems.length, 1)
  assert.deepEqual(invoice.entryIds, [second, first])
  assert.equal(store.read().entries[0].invoiceId, id)
  await rejects(run({ op: 'draftInvoice', clientId, entryIds: [third, first] }), /billed by invoice/)
  assert.equal(store.read().entries[2].invoiceId, null)
  const target = { id: first, expectedRevision: 1 }
  await rejects(run({ op: 'removeTime', ...target }), /billed/)
  await rejects(run({ op: 'setTimeMinutes', ...target, minutes: 0 }), /billed/)
  await rejects(run({ op: 'updateTime', ...target, entry: { billable: false } }), /billed/)
  await rejects(run({ op: 'discardInvoice', id, expectedRevision: 2 }), /revision/)
  await run({ op: 'discardInvoice', id, expectedRevision: 1 })
  assert(store.read().entries.every((e) => !e.invoiceId))
  await run({
    op: 'draftInvoice',
    clientId,
    entryIds: [first, second],
    format: 'detailed',
    explicitRateCents: 100,
  })
  assert.equal(store.read().invoices[0].amountCents, 150)
  assert.equal(store.read().invoices[0].design.lineItems.length, 2)
})

test('standalone drafts enforce design validation and server amounts, with optimistic revisions', async () => {
  const { run, store, standalone, clientId } = await setup()
  await rejects(run({ op: 'draftInvoice', clientId }), /line item/)
  await rejects(run({ op: 'draftInvoice', clientId, design: { lineItems: [line, line] } }), /duplicate line/)
  await rejects(
    run({ op: 'updateBilling', billing: { logoDataUrl: 'data:image/svg+xml;base64,YQ==' } }),
    /logo/,
  )
  await rejects(
    run({
      op: 'draftInvoice',
      clientId,
      design: { lineItems: [{ ...line, quantity: Number.MAX_SAFE_INTEGER }] },
    }),
    /too large/,
  )
  const id = await standalone()
  await rejects(
    run({ op: 'editDraft', id, expectedRevision: 1, amountCents: 1 } as unknown as Action),
    /Invalid command/,
  )
  await run({
    op: 'editDraft',
    id,
    expectedRevision: 1,
    design: {
      discount: { type: 'percent', value: 20, label: 'Promo' },
      tax: { rate: 5, label: 'Sales tax', taxNumber: '123' },
      issueDate: '',
    },
  })
  assert.equal(store.read().invoices[0].amountCents, 12600)
  await rejects(run({ op: 'editDraft', id, expectedRevision: 1 }), /revision/)
  await rejects(run({ op: 'issueInvoice', id, expectedRevision: 1 }), /revision/)
  await run({ op: 'issueInvoice', id, expectedRevision: 2 })
  const invoice = store.read().invoices[0]
  assert.equal(invoice.revision, 3)
  assert.equal(invoice.design.issueDate, invoice.issuedAt?.slice(0, 10))
  await rejects(run({ op: 'issueInvoice', id }), /draft/)
  // Unsent issued invoices remain editable (including custom number updates).
  const other = await standalone('CUSTOM-99')
  await run({ op: 'issueInvoice', id: other })
  await rejects(
    run({ op: 'editDraft', id, expectedRevision: 3, design: { customNumber: 'CUSTOM-99' } }),
    /already in use/,
  )
  await run({
    op: 'editDraft',
    id,
    expectedRevision: 3,
    design: { customNumber: 'INV-UPDATED', notes: 'Updated before sending' },
  })
  const updated = store.read().invoices.find((i) => i.id === id)!
  assert.equal(updated.number, 'INV-UPDATED')
  assert.equal(updated.design.notes, 'Updated before sending')
  assert.equal(updated.revision, 4)
  // Once sent or paid, editing is rejected while deletion remains allowed.
  await run({ op: 'markSent', id })
  await rejects(run({ op: 'editDraft', id, expectedRevision: 5 }), /Sent or paid/)
  await rejects(run({ op: 'discardInvoice', id, expectedRevision: 4 }), /revision/)
  await run({ op: 'discardInvoice', id, expectedRevision: 5 })
  assert.equal(
    store.read().invoices.some((i) => i.id === id),
    false,
  )
})

test('numbering trims custom numbers, skips collisions and keeps its sequence across restore', async () => {
  const { store, run, standalone } = await setup()
  await run({ op: 'updateBilling', billing: { invoicePrefix: 'ABC-' } })
  const id = await standalone('  ABC-0001  ')
  await run({ op: 'issueInvoice', id })
  const duplicate = await standalone('ABC-0001')
  await rejects(run({ op: 'issueInvoice', id: duplicate }), /already in use/)
  await run({ op: 'issueInvoice', id: await standalone() })
  assert.deepEqual(
    store.read().invoices.map((i) => i.number),
    ['ABC-0001', undefined, 'ABC-0002'],
  )
  const restored = new Store(memoryStorage())
  restored.restore(store.backup())
  await restored.run({
    op: 'editDraft',
    id: duplicate,
    expectedRevision: 1,
    design: { customNumber: '' },
    requestId: rid(),
  })
  await restored.run({ op: 'issueInvoice', id: duplicate, requestId: rid() })
  assert.equal(restored.read().invoices[1].number, 'ABC-0003')
})

test('issued-only payment ledger and link actions rotate secrets and redact private details', async () => {
  const { run, store, storage, log, clientId } = await setup()
  const entryId = await log()
  const { id } = await run({ op: 'draftInvoice', clientId, entryIds: [entryId] })
  for (const op of ['markSent', 'invoiceLink', 'invoiceRevoke'] as const)
    await rejects(run({ op, id }), /issued/)
  await rejects(run({ op: 'recordPayment', invoiceId: id }), /issued/)
  await run({ op: 'issueInvoice', id })
  await run({ op: 'markSent', id })
  const sentAt = store.read().invoices[0].sentAt
  assert(sentAt)
  const { token } = await run({ op: 'invoiceLink', id }, 'link')
  assert(token)
  assert.deepEqual(await run({ op: 'invoiceLink', id }, 'link'), { id })
  assert.equal(store.read().invoices[0].sentAt, sentAt)
  assert(store.read().invoices[0].activeLink)
  const digest = storage.db.prepare('SELECT digest FROM wb_invoice_links').get()?.digest
  assert.match(String(digest), /^[0-9a-f]{64}$/)
  for (const bad of ['', token + '!', token.slice(0, -1), 'a'.repeat(43)])
    assert.equal(await store.publicInvoice(bad), null)

  // Partial payment / deposit
  const { id: p1 } = await run({
    op: 'recordPayment',
    invoiceId: id,
    amountCents: 3000,
    paidAt: '2026-12-02',
    method: 'bank_transfer',
    note: 'deposit bank reference',
  })
  const partialInv = store.read().invoices[0]
  assert.equal(partialInv.paidTotalCents, 3000)
  assert.equal(partialInv.balanceDueCents, 6000)
  assert.equal(partialInv.paidAt, undefined)
  assert.equal(partialInv.payments.length, 1)
  await rejects(
    run({ op: 'recordPayment', invoiceId: id, amountCents: 6001 }),
    /cannot exceed the remaining balance/,
  )
  await rejects(run({ op: 'recordPayment', invoiceId: id, amountCents: 0 }), /greater than zero/)
  const sharedPartial = await store.publicInvoice(token)
  assert.equal(sharedPartial?.paidAt, undefined)
  assert.equal(sharedPartial?.paidTotalCents, 3000)
  assert.equal(sharedPartial?.balanceDueCents, 6000)
  assert.deepEqual(sharedPartial?.payments, [
    { amountCents: 3000, paidAt: '2026-12-02', method: 'bank_transfer' },
  ])
  assert.doesNotMatch(
    JSON.stringify(sharedPartial),
    /"(id|invoiceId|revision|clientId|entryIds|sentAt|note|paymentNote|activeLink)":|deposit bank reference/,
  )

  // Final payment defaults to remaining balance (90% one-click case)
  const { id: p2 } = await run({
    op: 'recordPayment',
    invoiceId: id,
    paidAt: '2026-12-05',
    method: 'card',
    note: 'final settlement',
  })
  const paidInv = store.read().invoices[0]
  assert.equal(paidInv.paidTotalCents, 9000)
  assert.equal(paidInv.balanceDueCents, 0)
  assert.equal(paidInv.paidAt, '2026-12-05')
  assert.equal(paidInv.payments.length, 2)
  await rejects(run({ op: 'recordPayment', invoiceId: id }), /already paid in full/)

  const shared = await store.publicInvoice(token)
  assert.equal(shared?.paidAt, '2026-12-05')
  assert.equal(shared.amountCents, 9000)
  assert.equal(shared.paidTotalCents, 9000)
  assert.equal(shared.balanceDueCents, 0)
  assert.equal(shared.payments.length, 2)
  assert.equal(shared.design.lineItems[0].title, 'Identity — Design')
  assert.doesNotMatch(
    JSON.stringify(shared),
    /"(id|invoiceId|revision|clientId|entryIds|sentAt|note|paymentNote|activeLink)":|deposit bank reference|final settlement/,
  )
  assert(!JSON.stringify(shared).includes(entryId))
  assert(!JSON.stringify(shared).includes(p1) && !JSON.stringify(shared).includes(p2))

  const backup = JSON.stringify(store.backup())
  assert(!backup.includes(String(digest)) && !backup.includes(token) && !backup.includes('receipts'))
  const restored = new Store(memoryStorage())
  restored.restore(JSON.parse(backup))
  assert.equal(await restored.publicInvoice(token), null)
  assert.equal(restored.read().invoices[0].activeLink, false)
  assert.equal(restored.read().invoices[0].payments.length, 2)

  // Reversing the second payment restores partial balance cleanly
  await run({ op: 'deletePayment', id: p2, invoiceId: id })
  const afterReverse = await store.publicInvoice(token)
  assert.equal(afterReverse?.paidAt, undefined)
  assert.equal(afterReverse?.paidTotalCents, 3000)
  assert.equal(afterReverse?.balanceDueCents, 6000)
  await run({ op: 'deletePayment', id: p1, invoiceId: id })
  assert.equal((await store.publicInvoice(token))?.payments.length, 0)
  await rejects(run({ op: 'deletePayment', id: p1 }), /Payment not found/)

  const next = await run({ op: 'invoiceLink', id })
  assert(next.token && next.token !== token)
  assert.equal(await store.publicInvoice(token), null)
  assert(await store.publicInvoice(next.token))
  await run({ op: 'invoiceRevoke', id })
  assert.equal(await store.publicInvoice(next.token), null)
  assert(!store.read().invoices[0].activeLink)
  // Deleting an issued invoice revokes active share links and releases claimed time entries.
  const finalLink = await run({ op: 'invoiceLink', id })
  assert(finalLink.token && (await store.publicInvoice(finalLink.token)))
  await run({ op: 'discardInvoice', id })
  assert.equal(await store.publicInvoice(finalLink.token), null)
  assert.equal(store.read().entries[0].invoiceId, null)
  // Recording a payment on an unsent invoice locks edits until reversed.
  const { id: directPaid } = await run({ op: 'draftInvoice', clientId, entryIds: [entryId] })
  await run({ op: 'issueInvoice', id: directPaid })
  const { id: depositId } = await run({ op: 'recordPayment', invoiceId: directPaid, amountCents: 1000 })
  await rejects(run({ op: 'editDraft', id: directPaid, expectedRevision: 3 }), /Sent or paid/)
  await run({ op: 'deletePayment', id: depositId, invoiceId: directPaid })
  await run({ op: 'editDraft', id: directPaid, expectedRevision: 4, design: { notes: 'Unlocked again' } })
  assert.equal(store.read().invoices[0].design.notes, 'Unlocked again')
})

test('backup restores all records and settings once, rejects bad references, totals, payments, claims, estimates and recurring schedules', async () => {
  const { store, run, log, clientId, entry, standalone } = await setup()
  await run({
    op: 'setTimer',
    timer: {
      clientId,
      projectId: entry.projectId,
      serviceId: entry.serviceId,
      startedAt: null,
      running: false,
      accumulatedSeconds: 45,
      billable: true,
      note: 'Paused',
    },
  })
  await run({ op: 'updateBilling', billing: { defaultNotes: 'Thanks!', weekStart: 1 } })
  const { id } = await run({ op: 'draftInvoice', clientId, entryIds: [await log()] })
  await run({ op: 'issueInvoice', id })
  await run({ op: 'recordPayment', invoiceId: id, amountCents: 4000, paidAt: '2026-12-03', method: 'check' })
  await run({ op: 'issueInvoice', id: await standalone() })

  // Seed converted estimate, second sent estimate, and recurring schedule with 1 run (paused for round-trip equality).
  const { id: est1Id } = await run({
    op: 'draftEstimate',
    clientId,
    design: { dueDate: '2099-12-31', lineItems: [line] },
  })
  await run({ op: 'sendEstimate', id: est1Id })
  await run({ op: 'convertEstimateToInvoice', id: est1Id })
  const { id: est2Id } = await run({
    op: 'draftEstimate',
    clientId,
    design: { dueDate: '2099-12-31', lineItems: [line] },
  })
  await run({ op: 'sendEstimate', id: est2Id })

  const { id: schedId } = await run({
    op: 'createRecurring',
    clientId,
    cadence: 'monthly',
    nextRunDate: '2099-03-01',
    mode: 'auto_draft',
    template: { lineItems: [line] },
  })
  await run({ op: 'runRecurringNow', id: schedId, expectedRevision: 1 })

  const backup = store.backup()
  assert.equal(backup.format, 'wavebook.backup')
  assert.equal(backup.version, 7)
  assert.equal(backup.estimates.length, 2)
  assert.equal(backup.recurringSchedules.length, 1)
  assert.equal(backup.recurringRuns.length, 1)
  const mutations: ((b: Backup) => void)[] = [
    (b) => {
      b.clients.push(b.clients[0])
    },
    (b) => {
      b.projects[0].clientId = 'gone'
    },
    (b) => {
      b.projects[0].budgetType = 'hours'
      b.projects[0].budgetValue = 0
    },
    (b) => {
      b.projects[0].billingMethod = 'flat_rate'
      b.projects[0].budgetType = 'amount'
      b.projects[0].budgetValue = 1000
    },
    (b) => {
      b.entries[0].projectId = 'gone'
    },
    (b) => {
      b.entries[0].serviceId = 'gone'
    },
    (b) => {
      b.entries[0].clientId = null
    },
    (b) => {
      b.timer!.clientId = 'gone'
    },
    (b) => {
      b.invoices[0].clientId = 'gone'
    },
    (b) => {
      b.invoices[0].amountCents++
    },
    (b) => {
      b.invoices[0].payments[0].amountCents = b.invoices[0].amountCents + 1
    },
    (b) => {
      b.invoices[0].payments.push({
        id: 'overpay-2',
        invoiceId: b.invoices[0].id,
        amountCents: b.invoices[0].amountCents,
        paidAt: '2026-12-04',
        method: 'card',
        note: '',
      })
    },
    (b) => {
      b.invoices[0].payments[0].amountCents = 0
    },
    (b) => {
      b.invoices[0].payments[0].amountCents = -100
    },
    (b) => {
      b.invoices[0].payments[0].method = 'crypto' as never
    },
    (b) => {
      b.invoices[0].payments[0].paidAt = '2026-02-29'
    },
    (b) => {
      b.invoices[0].payments[0].invoiceId = b.invoices[1].id
    },
    (b) => {
      b.invoices[0].payments.push({ ...b.invoices[0].payments[0] })
    },
    (b) => {
      b.invoices[1].status = 'draft'
      b.invoices[1].number = undefined
      b.invoices[1].issuedAt = undefined
      b.invoices[1].payments = [
        {
          id: 'draft-pay',
          invoiceId: b.invoices[1].id,
          amountCents: 100,
          paidAt: '2026-12-03',
          method: '',
          note: '',
        },
      ]
    },
    (b) => {
      b.invoices[1].number = b.invoices[0].number
    },
    (b) => {
      b.invoices[1].entryIds = b.invoices[0].entryIds
    },
    (b) => {
      b.invoices[0].entryIds = ['gone']
    },
    (b) => {
      b.entries[0].invoiceId = null
    },
    (b) => {
      b.invoices[0].design.logoDataUrl = 'https://example.org'
    },
    // Estimate backup rejection cases (P4-B2).
    (b) => {
      b.estimates[0].clientId = 'gone'
    },
    (b) => {
      b.estimates[0].convertedInvoiceId = 'gone'
    },
    (b) => {
      b.estimates[1].status = 'accepted'
      b.estimates[1].convertedInvoiceId = b.estimates[0].convertedInvoiceId
    },
    (b) => {
      b.estimates.push(structuredClone(b.estimates[0]))
    },
    (b) => {
      b.estimates[1].number = b.estimates[0].number
    },
    (b) => {
      b.estimates[1].number = undefined
    },
    (b) => {
      b.estimates[0].status = 'sent'
    },
    // Recurring schedule rejection cases (P4-B2 & P1-B1).
    (b) => {
      b.recurringSchedules[0].clientId = 'gone'
    },
    (b) => {
      b.recurringSchedules[0].cadence = 'daily' as never
    },
    (b) => {
      b.recurringSchedules[0].mode = 'auto_send' as never
    },
    (b) => {
      b.recurringSchedules[0].anchorDay = 0
    },
    (b) => {
      b.recurringSchedules[0].anchorDay = 32
    },
    (b) => {
      b.recurringSchedules[0].nextRunDate = '2926-01-01'
    },
    (b) => {
      b.recurringSchedules[0].nextRunDate = '0202-01-01'
    },
    (b) => {
      b.recurringSchedules[0].nextRunDate = b.recurringRuns[0].runDate
    },
    // Recurring run rejection cases (P4-B2).
    (b) => {
      b.recurringRuns[0].scheduleId = 'gone'
    },
    (b) => {
      b.recurringRuns[0].invoiceId = 'gone'
    },
    (b) => {
      b.recurringRuns.push({ ...b.recurringRuns[0] })
    },
  ]
  const restored = new Store(memoryStorage())
  for (const mutate of mutations) {
    const bad = structuredClone(backup)
    mutate(bad)
    assert.throws(() => restored.restore(bad), InputError)
    assert.equal(restored.revision, 0)
    assert.deepEqual(restored.read().clients, [])
  }
  assert.throws(() => restored.restore({ ...backup, version: 2 }), InputError)
  restored.restore(backup)
  assert.deepEqual(restored.backup(), backup)
  assert.throws(() => restored.restore(backup), /empty workspace/)
  const configured = new Store(memoryStorage())
  await configured.run({ op: 'updateBilling', billing: { businessName: 'Already here' }, requestId: rid() })
  assert.throws(() => configured.restore(backup), /empty workspace/)
})

test('read returns 200 entries and 25 invoices with all 200 claims', async (t) => {
  const { store, log, run, clientId } = await setup()
  for (let i = 0; i < 25; i++) {
    const entryIds: string[] = []
    for (let j = 0; j < 8; j++) entryIds.push(await log(30 + j))
    await run({ op: 'draftInvoice', clientId, entryIds })
  }
  const start = performance.now()
  let state = store.read()
  for (let run = 1; run < 20; run++) state = store.read()
  t.diagnostic(`store.read() mean over 20 reads = ${((performance.now() - start) / 20).toFixed(3)} ms`)
  assert.equal(state.entries.length, 200)
  assert.equal(state.invoices.length, 25)
  assert.equal(state.invoices.flatMap((i) => i.entryIds).length, 200)
})

test('payment dates default locally, replay idempotently, handle edge cases, $0 v4 round-trip and frozen v3 restore', async () => {
  const { store, storage, run, standalone, clientId } = await setup()
  const id = await standalone()
  await run({ op: 'issueInvoice', id })
  await rejects(run({ op: 'recordPayment', invoiceId: id, paidAt: '2026-02-29' }), /paidAt/)
  await rejects(run({ op: 'recordPayment', invoiceId: id, amountCents: -50 }), /Invalid command/)
  await rejects(run({ op: 'recordPayment', invoiceId: id, amountCents: 12.5 }), /Invalid command/)
  await rejects(run({ op: 'recordPayment', invoiceId: id, expectedRevision: 99 }), /Revision changed/)

  // Out-of-order / backdated payments derive paidAt as the latest payment date.
  const pLate = await run(
    { op: 'recordPayment', invoiceId: id, expectedRevision: 2, amountCents: 5000, paidAt: '2026-12-10' },
    'pay-late',
  )
  assert.deepEqual(
    await run(
      { op: 'recordPayment', invoiceId: id, expectedRevision: 2, amountCents: 5000, paidAt: '2026-12-10' },
      'pay-late',
    ),
    pLate,
  )
  const pEarly = await run({
    op: 'recordPayment',
    invoiceId: id,
    expectedRevision: 3,
    amountCents: 10000,
    paidAt: '2026-12-03',
  })
  assert.equal(store.read().invoices[0].paidAt, '2026-12-10')
  // Two distinct requestIds racing full payment reject the second.
  await rejects(run({ op: 'recordPayment', invoiceId: id }, 'race-second'), /already paid in full/)

  // Wrong invoiceId on deletePayment rejects; replayed deletePayment is idempotent.
  await rejects(run({ op: 'deletePayment', id: pEarly.id, invoiceId: 'other-invoice' }), /does not belong/)
  assert.deepEqual(await run({ op: 'deletePayment', id: pEarly.id, invoiceId: id }, 'del-replay'), {
    id: pEarly.id,
  })
  assert.deepEqual(await run({ op: 'deletePayment', id: pEarly.id, invoiceId: id }, 'del-replay'), {
    id: pEarly.id,
  })

  // Local date default uses store.currentDate().
  const fullId = await standalone()
  await run({ op: 'issueInvoice', id: fullId })
  await run({ op: 'recordPayment', invoiceId: fullId })
  assert.equal(store.read().invoices[1].paidAt, store.currentDate())

  // Discarding an invoice with payments cascades ledger cleanup cleanly.
  await run({ op: 'discardInvoice', id: fullId })
  assert.equal(
    storage.db.prepare('SELECT COUNT(*) AS n FROM wb_invoice_payments WHERE invoice_id=?').get(fullId)?.n,
    0,
  )

  // Zero-balance invoice can be marked paid via a single $0 ledger entry and round-trips through v4 backup.
  const zeroId = (
    await run({
      op: 'draftInvoice',
      clientId,
      design: { lineItems: [{ ...line, rateCents: 0 }] },
    })
  ).id
  await run({ op: 'issueInvoice', id: zeroId })
  await run({ op: 'recordPayment', invoiceId: zeroId, paidAt: '2026-02-28', note: 'Complimentary' })
  assert.equal(store.read().invoices[1].paidAt, '2026-02-28')
  await rejects(run({ op: 'recordPayment', invoiceId: zeroId }), /already paid in full/)
  const v4 = store.backup()
  const roundTrip = new Store(memoryStorage())
  roundTrip.restore(v4)
  assert.deepEqual(roundTrip.backup(), v4)

  // Frozen literal v3 backup fixture covering paid, unpaid with stray paymentNote, $0 paid, and draft.
  const baseDesign = store.read().invoices[0].design
  const zeroDesign = { ...baseDesign, lineItems: [{ ...line, rateCents: 0 }] }
  const frozenV3 = {
    format: 'wavebook.backup' as const,
    version: 3 as const,
    revision: 12,
    invoiceSeq: 4,
    clients: store.read().clients.map(({ activePortalLink: _a, ...c }) => c),
    projects: store.read().projects.map(({ budgetType: _bt, budgetValue: _bv, ...p }) => p),
    services: store.read().services,
    entries: [],
    timer: null,
    billing: (({
      estimatePrefix: _ep,
      defaultEstimateValidDays: _ev,
      defaultMileageUnit: _mu,
      defaultMileageRateMills: _mr,
      defaultPaymentUrl: _pu,
      emailFrom: _ef,
      emailReplyTo: _er,
      reminders: _rem,
      ...legacy
    }) => legacy)(store.read().billing),
    invoices: [
      {
        id: 'v3-paid',
        revision: 2,
        clientId,
        client: 'Office',
        status: 'issued' as const,
        number: 'INV-0001',
        issuedAt: '2026-02-01T00:00:00Z',
        sentAt: '2026-02-01T01:00:00Z',
        paidAt: '2026-02-28T12:00:00Z',
        paymentNote: 'ACH transfer',
        currency: 'USD',
        showHours: true,
        business: '',
        details: '',
        design: baseDesign,
        amountCents: 15000,
        entryIds: [],
      },
      {
        id: 'v3-unpaid-note',
        revision: 1,
        clientId,
        client: 'Office',
        status: 'issued' as const,
        number: 'INV-0002',
        issuedAt: '2026-02-02T00:00:00Z',
        paymentNote: 'Pending wire',
        currency: 'USD',
        showHours: true,
        business: '',
        details: '',
        design: baseDesign,
        amountCents: 15000,
        entryIds: [],
      },
      {
        id: 'v3-zero-paid',
        revision: 2,
        clientId,
        client: 'Office',
        status: 'issued' as const,
        number: 'INV-0003',
        issuedAt: '2026-02-03T00:00:00Z',
        paidAt: '2026-02-27',
        paymentNote: 'Comp',
        currency: 'USD',
        showHours: true,
        business: '',
        details: '',
        design: zeroDesign,
        amountCents: 0,
        entryIds: [],
      },
      {
        id: 'v3-draft',
        revision: 1,
        clientId,
        client: 'Office',
        status: 'draft' as const,
        currency: 'USD',
        showHours: true,
        business: '',
        details: '',
        design: baseDesign,
        amountCents: 15000,
        entryIds: [],
      },
    ],
  }
  const restored = new Store(memoryStorage())
  restored.restore(frozenV3)
  const restoredState = restored.read()
  assert.equal(restoredState.invoices[0].paidAt, '2026-02-28')
  assert.equal(restoredState.invoices[0].payments[0].note, 'ACH transfer')
  assert.equal(restoredState.invoices[0].payments[0].amountCents, 15000)
  assert.equal(restoredState.invoices[1].paidAt, undefined)
  assert.deepEqual(restoredState.invoices[1].payments, [])
  assert.equal(restoredState.invoices[1].balanceDueCents, 15000)
  assert.equal(restoredState.invoices[2].paidAt, '2026-02-27')
  assert.equal(restoredState.invoices[2].payments.length, 1)
  assert.equal(restoredState.invoices[2].payments[0].amountCents, 0)
  assert.equal(restoredState.invoices[2].payments[0].note, 'Comp')
  assert.equal(restoredState.invoices[3].status, 'draft')
  assert.deepEqual(restoredState.invoices[3].payments, [])
  assert.equal(restoredState.projects[0].budgetType, 'none')
  assert.equal(restoredState.projects[0].budgetValue, 0)
  assert.throws(
    () =>
      new Store(memoryStorage()).restore({
        ...frozenV3,
        invoices: [{ ...frozenV3.invoices[3], paidAt: '2026-02-28' }],
      }),
    InputError,
  )
})

test('duplicateInvoice copies all 6 invoice states into issuable drafts preserving source currency', async () => {
  const { store, run, log, clientId } = await setup()
  await run({ op: 'editClient', id: clientId, paymentTermsDays: 21, currency: 'EUR' })
  const entryId = await log(90)
  const { id: sourceId } = await run({ op: 'draftInvoice', clientId, entryIds: [entryId] })
  await run({
    op: 'editDraft',
    id: sourceId,
    expectedRevision: 1,
    design: {
      customNumber: 'ORIG-001',
      issueDate: '2025-01-01',
      dueDate: '2099-01-10',
      discount: { type: 'percent', value: 10, label: 'Partner' },
      tax: { rate: 5, label: 'VAT', taxNumber: 'DE-9' },
      notes: 'Carry over this note',
      template: 'classic',
    },
  })

  // 1. Draft
  const { id: draftCopyId } = await run({ op: 'duplicateInvoice', id: sourceId }, 'dup-draft')
  assert.deepEqual(await run({ op: 'duplicateInvoice', id: sourceId }, 'dup-draft'), { id: draftCopyId })
  const draftCopy = store.read().invoices.find((i) => i.id === draftCopyId)!
  assert.equal(draftCopy.status, 'draft')
  assert.equal(draftCopy.currency, 'EUR')
  assert.deepEqual(draftCopy.entryIds, [])
  assert.deepEqual(draftCopy.payments, [])

  // 2. Issued (unsent)
  await run({ op: 'issueInvoice', id: sourceId, expectedRevision: 2 })
  const { id: issuedCopyId } = await run({ op: 'duplicateInvoice', id: sourceId })
  assert.equal(store.read().invoices.find((i) => i.id === issuedCopyId)?.status, 'draft')

  // 3. Sent
  await run({ op: 'markSent', id: sourceId })
  const { id: sentCopyId } = await run({ op: 'duplicateInvoice', id: sourceId })
  assert.equal(store.read().invoices.find((i) => i.id === sentCopyId)?.status, 'draft')

  // 4. Partially paid (not overdue)
  await run({ op: 'recordPayment', invoiceId: sourceId, amountCents: 5000, method: 'bank_transfer' })
  const { id: partialCopyId } = await run({ op: 'duplicateInvoice', id: sourceId })
  const partialCopy = store.read().invoices.find((i) => i.id === partialCopyId)!
  assert.equal(partialCopy.status, 'draft')
  assert.deepEqual(partialCopy.payments, [])

  // 5. Overdue (separate invoice with past dueDate)
  const { id: overdueId } = await run({
    op: 'draftInvoice',
    clientId,
    design: { dueDate: '2020-01-01', lineItems: [line] },
  })
  await run({ op: 'issueInvoice', id: overdueId })
  const { id: overdueCopyId } = await run({ op: 'duplicateInvoice', id: overdueId })
  assert.equal(store.read().invoices.find((i) => i.id === overdueCopyId)?.status, 'draft')

  // 6. Paid + client currency changed since source was created: duplicate preserves source EUR currency.
  await run({ op: 'recordPayment', invoiceId: sourceId, method: 'card' })
  await run({ op: 'editClient', id: clientId, currency: 'GBP' })
  const paidSource = store.read().invoices.find((i) => i.id === sourceId)!
  assert(paidSource.paidAt)

  const { id: paidCopyId } = await run({ op: 'duplicateInvoice', id: sourceId })
  const paidCopy = store.read().invoices.find((i) => i.id === paidCopyId)!
  assert.notEqual(paidCopy.id, paidSource.id)
  assert.equal(paidCopy.status, 'draft')
  assert.equal(paidCopy.revision, 1)
  assert.equal(paidCopy.clientId, paidSource.clientId)
  assert.equal(paidCopy.client, paidSource.client)
  assert.equal(paidCopy.currency, 'EUR')
  assert.equal(paidCopy.amountCents, paidSource.amountCents)
  assert.equal(paidCopy.paidTotalCents, 0)
  assert.equal(paidCopy.balanceDueCents, paidCopy.amountCents)
  assert.equal(paidCopy.paidAt, undefined)
  assert.equal(paidCopy.sentAt, undefined)
  assert.equal(paidCopy.issuedAt, undefined)
  assert.equal(paidCopy.number, undefined)
  assert.deepEqual(paidCopy.entryIds, [])
  assert.deepEqual(paidCopy.payments, [])
  assert.equal(paidCopy.design.customNumber, '')
  assert.equal(paidCopy.design.issueDate, store.currentDate())
  assert.equal(Date.parse(paidCopy.design.dueDate) - Date.parse(paidCopy.design.issueDate), 21 * 86400000)
  assert.deepEqual(paidCopy.design.discount, paidSource.design.discount)
  assert.deepEqual(paidCopy.design.tax, paidSource.design.tax)
  assert.equal(paidCopy.design.notes, 'Carry over this note')
  assert.equal(paidCopy.design.template, 'classic')
  assert.equal(paidCopy.design.lineItems.length, paidSource.design.lineItems.length)
  assert.notEqual(paidCopy.design.lineItems[0].id, paidSource.design.lineItems[0].id)
  assert.equal(paidCopy.design.lineItems[0].title, paidSource.design.lineItems[0].title)
  // Duplicated draft can be issued cleanly with a new auto-generated sequence number.
  await run({ op: 'issueInvoice', id: paidCopyId, expectedRevision: 1 })
  const issuedCopy = store.read().invoices.find((i) => i.id === paidCopyId)!
  assert.equal(issuedCopy.status, 'issued')
  assert(issuedCopy.number && issuedCopy.number !== paidSource.number)
  // Original invoice keeps its claimed time entry and payments intact.
  assert.deepEqual(store.read().invoices.find((i) => i.id === sourceId)?.entryIds, [entryId])
  assert.equal(store.read().invoices.find((i) => i.id === sourceId)?.payments.length, 2)
  await rejects(run({ op: 'duplicateInvoice', id: 'missing' }), /not found/)
})

test('project budgets validate types/bounds, reject type switches without value and flat-rate amount budgets', async () => {
  const { store, run, clientId } = await setup()
  await rejects(
    run({ op: 'addProject', clientId, name: 'BadZero', budgetType: 'hours', budgetValue: 0 }),
    /greater than zero/,
  )
  await rejects(
    run({ op: 'addProject', clientId, name: 'BadNeg', budgetType: 'hours', budgetValue: -60 }),
    /Invalid command/,
  )
  await rejects(
    run({ op: 'addProject', clientId, name: 'BadFrac', budgetType: 'hours', budgetValue: 12.5 }),
    /Invalid command/,
  )
  await rejects(
    run({
      op: 'addProject',
      clientId,
      name: 'BadMaxAmt',
      budgetType: 'amount',
      budgetValue: 100_000_000_001,
    }),
    /Invalid command/,
  )
  await rejects(
    run({ op: 'addProject', clientId, name: 'BadNone', budgetType: 'none', budgetValue: 60 }),
    /must be zero/,
  )
  await rejects(
    run({ op: 'addProject', clientId, name: 'TooBig', budgetType: 'hours', budgetValue: 6_000_001 }),
    /too large/,
  )
  await rejects(
    run({
      op: 'addProject',
      clientId,
      name: 'FlatAmt',
      billingMethod: 'flat_rate',
      budgetType: 'amount',
      budgetValue: 10000,
    }),
    /flat-rate/,
  )
  const { id: hoursId } = await run({
    op: 'addProject',
    clientId,
    name: 'Retainer',
    budgetType: 'hours',
    budgetValue: 1200,
  })
  const { id: amtId } = await run({
    op: 'addProject',
    clientId,
    name: 'Fixed Cap',
    budgetType: 'amount',
    budgetValue: 250000,
  })
  // Switching budgetType between non-none types without providing budgetValue is rejected.
  await rejects(run({ op: 'editProject', id: hoursId, budgetType: 'amount' }), /Provide a budget value/)
  // Switching an amount-budgeted project to flat_rate without clearing budgetType is rejected.
  await rejects(run({ op: 'editProject', id: amtId, billingMethod: 'flat_rate' }), /flat-rate/)
  const projects = store.read().projects
  assert.equal(projects.find((p) => p.id === hoursId)?.budgetType, 'hours')
  assert.equal(projects.find((p) => p.id === hoursId)?.budgetValue, 1200)
  assert.equal(projects.find((p) => p.id === amtId)?.budgetType, 'amount')
  assert.equal(projects.find((p) => p.id === amtId)?.budgetValue, 250000)

  // Clearing budgetType back to 'none' automatically zeroes budgetValue.
  await run({ op: 'editProject', id: hoursId, budgetType: 'none' })
  assert.equal(store.read().projects.find((p) => p.id === hoursId)?.budgetType, 'none')
  assert.equal(store.read().projects.find((p) => p.id === hoursId)?.budgetValue, 0)

  const backup = store.backup()
  const restored = new Store(memoryStorage())
  restored.restore(backup)
  assert.deepEqual(restored.backup(), backup)
})

test('estimate lifecycle, changes_requested, owner reopen, atomic conversion, ON DELETE SET NULL revert, and accept-after-edit 409', async () => {
  const { store, run, clientId } = await setup()
  const today = store.currentDate()
  const futureDate = '2099-12-31'

  // Draft estimate can be deleted when never numbered.
  const { id: disposableId } = await run({
    op: 'draftEstimate',
    clientId,
    design: { dueDate: futureDate, lineItems: [line] },
  })
  await run({ op: 'deleteEstimate', id: disposableId, expectedRevision: 1 })
  assert.equal(store.read().estimates.length, 0)

  // Expired estimate cannot be sent or shared (S8).
  const { id: expiredId } = await run({
    op: 'draftEstimate',
    clientId,
    design: { dueDate: '2020-01-01', lineItems: [line] },
  })
  await rejects(run({ op: 'sendEstimate', id: expiredId }), /expired/i)
  await rejects(run({ op: 'estimateLink', id: expiredId }), /expired/i)
  await run({ op: 'deleteEstimate', id: expiredId })

  // Custom estimate number advances sequence and skips collisions (S8).
  const { id: customEstId } = await run({
    op: 'draftEstimate',
    clientId,
    design: { customNumber: 'EST-0005', dueDate: futureDate, lineItems: [line] },
  })
  await run({ op: 'sendEstimate', id: customEstId })
  assert.equal(store.read().estimates[0].number, 'EST-0005')

  // Next auto-numbered estimate skips past EST-0005 to EST-0006, and estimateLink on draft auto-sends.
  const { id: estId } = await run({
    op: 'draftEstimate',
    clientId,
    design: { dueDate: futureDate, lineItems: [line] },
  })
  const { token } = await run({ op: 'estimateLink', id: estId })
  assert(token)
  let est = store.read().estimates.find((e) => e.id === estId)!
  assert.equal(est.status, 'sent')
  assert.equal(est.number, 'EST-0006')
  assert(est.sentAt)
  assert.equal(est.activeLink, true)

  // Numbered estimate cannot be deleted (B1).
  await rejects(run({ op: 'deleteEstimate', id: estId }), /never been numbered/)

  // Public estimate omits internal IDs, exposes exact allowed keys, and includes revision (B3, P4-S8).
  const allowedPublicEstimateKeys = new Set([
    'revision',
    'client',
    'status',
    'number',
    'sentAt',
    'respondedAt',
    'responderName',
    'responseSource',
    'responseNote',
    'currency',
    'showHours',
    'business',
    'details',
    'design',
    'amountCents',
    'today',
  ])
  function assertPublicEstimateShape(pe: Record<string, unknown>) {
    for (const key of Object.keys(pe)) {
      assert(allowedPublicEstimateKeys.has(key), `unexpected PublicEstimate key: ${key}`)
    }
    const items = (pe.design as { lineItems: Record<string, unknown>[] }).lineItems
    for (const item of items) assert(!('id' in item), 'lineItem id leaked on PublicEstimate')
  }

  const pub = await store.publicEstimate(token)
  assert(pub)
  assertPublicEstimateShape(pub as unknown as Record<string, unknown>)
  assert.equal(pub.number, 'EST-0006')
  assert.equal(pub.revision, est.revision)
  assert.doesNotMatch(JSON.stringify(pub), /"(?:id|clientId|convertedInvoiceId|activeLink)":/)

  // Stale expectedRevision on editEstimate rejects cleanly (P4-S6).
  await rejects(run({ op: 'editEstimate', id: estId, expectedRevision: 999 }), /Revision changed/)

  // Uniform 404 for unknown, malformed, or revoked tokens (S3).
  const missingRes = await store.respondPublicEstimate('a'.repeat(43), {
    revision: 1,
    action: 'decline',
  })
  assert.equal(missingRes.status, 404)

  // Validation: client accept requires signerName with letters/digits (no punctuation/bidi-only); request_changes requires note (S3, P1-S5).
  for (const badSigner of ['   ', '---', '!!!', '\u202E\u200B']) {
    const badRes = await store.respondPublicEstimate(token, {
      revision: pub.revision,
      action: 'accept',
      signerName: badSigner,
    })
    assert.equal(badRes.status, 400, `expected 400 for signerName=${JSON.stringify(badSigner)}`)
  }
  const noNote = await store.respondPublicEstimate(token, {
    revision: pub.revision,
    action: 'request_changes',
    note: '',
  })
  assert.equal(noNote.status, 400)

  // Owner edits sent estimate -> bumps revision; client submitting stale revision gets 409 with fresh PublicEstimate (B3).
  await run({
    op: 'editEstimate',
    id: estId,
    expectedRevision: est.revision,
    design: { notes: 'Updated pricing scope', lineItems: [{ ...line, rateCents: 20000 }] },
  })
  const staleRes = await store.respondPublicEstimate(token, {
    revision: pub.revision,
    action: 'accept',
    signerName: 'Alice\x00 Smith',
  })
  assert.equal(staleRes.status, 409)
  assert(staleRes.estimate)
  assertPublicEstimateShape(staleRes.estimate as unknown as Record<string, unknown>)
  assert.equal(staleRes.estimate.amountCents, 30000)
  assert.equal(staleRes.estimate.revision, pub.revision + 1)

  // Client requests changes with latest revision -> transitions to changes_requested (B1).
  const changesRes = await store.respondPublicEstimate(token, {
    revision: staleRes.estimate.revision,
    action: 'request_changes',
    signerName: 'Al\u202Eice\tSmith',
    note: 'Please split into two milestones\x07',
  })
  assert.equal(changesRes.status, 200)
  assertPublicEstimateShape(changesRes.estimate as unknown as Record<string, unknown>)
  assert.equal(changesRes.estimate.status, 'changes_requested')
  assert.equal(changesRes.estimate.responderName, 'Alice Smith')
  assert.equal(changesRes.estimate.responseNote, 'Please split into two milestones')
  assert.equal(changesRes.estimate.responseSource, 'client')

  // Identical replay returns 200 idempotently (B3).
  const replayRes = await store.respondPublicEstimate(token, {
    revision: staleRes.estimate.revision,
    action: 'request_changes',
    signerName: 'Alice Smith',
    note: 'Please split into two milestones',
  })
  assert.equal(replayRes.status, 200)
  assert.equal(replayRes.estimate.revision, changesRes.estimate.revision)

  // Owner edits changes_requested estimate and resends -> keeps number and active link, clears response (B1).
  est = store.read().estimates.find((e) => e.id === estId)!
  await run({
    op: 'editEstimate',
    id: estId,
    expectedRevision: est.revision,
    design: { notes: 'Split into Milestone A & B' },
  })
  await run({ op: 'sendEstimate', id: estId, expectedRevision: est.revision + 1 })
  est = store.read().estimates.find((e) => e.id === estId)!
  assert.equal(est.status, 'sent')
  assert.equal(est.number, 'EST-0006')
  assert.equal(est.activeLink, true)
  assert.equal(est.respondedAt, undefined)
  assert.equal(est.responseSource, undefined)

  // Direct estimateId response method works for Milestone 4 portal reuse (S4).
  const preAcceptRev = est.revision
  const acceptRes = store.respondToEstimate(estId, {
    revision: preAcceptRev,
    action: 'accept',
    source: 'client',
    signerName: 'Alice Smith',
    note: 'Approved!',
  })
  assert.equal(acceptRes.status, 200)
  est = store.read().estimates.find((e) => e.id === estId)!
  assert.equal(est.status, 'accepted')
  assert.equal(est.responseSource, 'client')
  assert.equal(est.responderName, 'Alice Smith')

  // Conflicting replay (decline after accept with old or current revision) returns 409 (P4-S11).
  const conflictDecline = await store.respondPublicEstimate(token, {
    revision: preAcceptRev,
    action: 'decline',
    note: 'Changed my mind',
  })
  assert.equal(conflictDecline.status, 409)
  const conflictDeclineCurrentRev = await store.respondPublicEstimate(token, {
    revision: est.revision,
    action: 'decline',
    note: 'Changed my mind at current revision',
  })
  assert.equal(conflictDeclineCurrentRev.status, 409)

  // Accepted estimate is locked from editing, but owner can reopen before conversion (B1).
  await rejects(run({ op: 'editEstimate', id: estId, expectedRevision: est.revision }), /Accepted estimates/)
  await run({ op: 'reopenEstimate', id: estId, expectedRevision: est.revision })
  est = store.read().estimates.find((e) => e.id === estId)!
  assert.equal(est.status, 'sent')
  assert.equal(est.responseSource, undefined)

  // Old accept replay after reopen returns 409 instead of silently re-accepting (P4-S11).
  const replayAfterReopen = await store.respondPublicEstimate(token, {
    revision: preAcceptRev,
    action: 'accept',
    signerName: 'Alice Smith',
    note: 'Approved!',
  })
  assert.equal(replayAfterReopen.status, 409)

  // Expired sent estimate rejects client accept with 409 (P4-S10).
  await run({
    op: 'editEstimate',
    id: estId,
    expectedRevision: est.revision,
    design: { dueDate: '2020-01-01' },
  })
  est = store.read().estimates.find((e) => e.id === estId)!
  const expiredAccept = await store.respondPublicEstimate(token, {
    revision: est.revision,
    action: 'accept',
    signerName: 'Alice Smith',
  })
  assert.equal(expiredAccept.status, 409)
  assert.match(expiredAccept.error, /expired/i)
  await run({
    op: 'editEstimate',
    id: estId,
    expectedRevision: est.revision,
    design: { dueDate: futureDate },
  })
  est = store.read().estimates.find((e) => e.id === estId)!

  // Owner-recorded response strips responderName and responseNote from publicEstimate() (P1-B3).
  await run({
    op: 'recordEstimateResponse',
    id: estId,
    expectedRevision: est.revision,
    status: 'accepted',
    responderName: 'Owner Private Name',
    responseNote: 'Private owner phone call notes',
  })
  est = store.read().estimates.find((e) => e.id === estId)!
  assert.equal(est.responderName, 'Owner Private Name')
  assert.equal(est.responseNote, 'Private owner phone call notes')
  const pubOwnerResp = await store.publicEstimate(token)
  assert(pubOwnerResp)
  assertPublicEstimateShape(pubOwnerResp as unknown as Record<string, unknown>)
  assert.equal(pubOwnerResp.status, 'accepted')
  assert.equal(pubOwnerResp.responseSource, 'owner')
  assert.equal(pubOwnerResp.responderName, undefined)
  assert.equal(pubOwnerResp.responseNote, undefined)
  assert(!JSON.stringify(pubOwnerResp).includes('Owner Private Name'))
  assert(!JSON.stringify(pubOwnerResp).includes('Private owner phone call notes'))

  await run({ op: 'reopenEstimate', id: estId, expectedRevision: est.revision })
  est = store.read().estimates.find((e) => e.id === estId)!

  // One-click convert from 'sent' atomically records owner acceptance and converts (B2).
  const { id: convertedInvId } = await run({
    op: 'convertEstimateToInvoice',
    id: estId,
    expectedRevision: est.revision,
  })
  est = store.read().estimates.find((e) => e.id === estId)!
  assert.equal(est.status, 'accepted')
  assert.equal(est.responseSource, 'owner')
  assert.equal(est.convertedInvoiceId, convertedInvId)
  // Public estimate after conversion still reports status === 'accepted' with no convertedInvoiceId leak (P4-S7).
  const pubAfterConv = await store.publicEstimate(token)
  assert(pubAfterConv)
  assert.equal(pubAfterConv.status, 'accepted')
  assertPublicEstimateShape(pubAfterConv as unknown as Record<string, unknown>)
  const convertedInv = store.read().invoices.find((i) => i.id === convertedInvId)!
  assert.equal(convertedInv.status, 'draft')
  assert.equal(convertedInv.amountCents, est.amountCents)
  assert.equal(convertedInv.design.issueDate, today)
  assert.equal(convertedInv.design.customNumber, '')

  // While converted, edit, reopen, convert, delete, and respond all reject (B2).
  await rejects(run({ op: 'editEstimate', id: estId, expectedRevision: est.revision }), /Converted/)
  await rejects(run({ op: 'reopenEstimate', id: estId, expectedRevision: est.revision }), /Converted/)
  await rejects(run({ op: 'convertEstimateToInvoice', id: estId }), /Converted/)
  const respAfterConv = store.respondToEstimate(estId, {
    revision: est.revision,
    action: 'decline',
    source: 'client',
  })
  assert.equal(respAfterConv.status, 409)

  // Discarding the converted invoice reverts convertedInvoiceId via ON DELETE SET NULL cleanly (B2).
  await run({ op: 'discardInvoice', id: convertedInvId })
  est = store.read().estimates.find((e) => e.id === estId)!
  assert.equal(est.status, 'accepted')
  assert.equal(est.convertedInvoiceId, null)
  // Can now convert again without double-conversion errors.
  const { id: secondInvId } = await run({ op: 'convertEstimateToInvoice', id: estId })
  assert.notEqual(secondInvId, convertedInvId)
  assert.equal(store.read().estimates.find((e) => e.id === estId)?.convertedInvoiceId, secondInvId)

  // Revoking link returns identical 404 on GET and POST (S3).
  await run({ op: 'estimateRevoke', id: estId })
  assert.equal(await store.publicEstimate(token), null)
  const revokedRes = await store.respondPublicEstimate(token, {
    revision: 1,
    action: 'decline',
  })
  assert.equal(revokedRes.status, 404)
  assert.equal(revokedRes.error, missingRes.error)

  // Backup round-trip + v4 -> v7 upgrade + estimateSeq clamping on restore (S8).
  const snap = store.backup()
  assert.equal(snap.version, 7)
  assert.equal(snap.estimateSeq, 6)
  const restoredSnap = new Store(memoryStorage())
  restoredSnap.restore({ ...snap, estimateSeq: 1 })
  // Clamped to >= max used prefixed sequence (6) on restore.
  assert.equal(restoredSnap.backup().estimateSeq, 6)
  const { id: nextEst } = await restoredSnap.run({
    op: 'draftEstimate',
    clientId,
    design: { dueDate: futureDate, lineItems: [line] },
    requestId: rid(),
  })
  await restoredSnap.run({ op: 'sendEstimate', id: nextEst, requestId: rid() })
  assert.equal(restoredSnap.read().estimates.at(-1)?.number, 'EST-0007')

  // Literal frozen v4 backup JSON fixture upgrades cleanly to v7 (P4-S16).
  const frozenV4 = {
    format: 'wavebook.backup' as const,
    version: 4 as const,
    revision: 8,
    invoiceSeq: 2,
    clients: [
      {
        id: 'v4-client',
        name: 'Cedar Co',
        email: 'ap@cedar.example',
        billingAddress: '5 Oak St',
        rateCents: 11000,
        currency: 'USD',
        paymentTermsDays: 14,
        archived: false,
      },
    ],
    projects: [
      {
        id: 'v4-proj',
        clientId: 'v4-client',
        name: 'Site',
        billingMethod: 'client_rate' as const,
        rateCents: 0,
        budgetType: 'hours' as const,
        budgetValue: 300,
        archived: false,
      },
    ],
    services: [{ id: 'v4-svc', name: 'Consulting', rateCents: 11000, billable: true, archived: false }],
    entries: [],
    timer: null,
    billing: {
      businessName: 'Northwind LLC',
      businessDetails: 'Northwind LLC',
      logoDataUrl: '',
      headerStyle: 'plain' as const,
      invoicePrefix: 'NW-',
      defaultPaymentTermsDays: 14,
      defaultHourlyRateCents: 11000,
      defaultCurrency: 'USD',
      weekStart: 0 as const,
      defaultDetails: 'ACH',
      defaultNotes: '',
      defaultFooter: '',
      defaultTemplate: 'plain' as const,
      defaultFont: 'sans' as const,
      defaultAccent: '#1e293b',
      defaultTaxLabel: 'Tax',
      defaultTaxRate: 0,
      defaultTaxNumber: '',
    },
    invoices: [
      {
        id: 'v4-inv',
        revision: 2,
        clientId: 'v4-client',
        client: 'Cedar Co',
        status: 'issued' as const,
        number: 'NW-0002',
        issuedAt: '2026-11-01T00:00:00Z',
        currency: 'USD',
        showHours: true,
        business: 'Northwind LLC',
        details: 'ACH',
        design: {
          template: 'plain' as const,
          font: 'sans' as const,
          accent: '#1e293b',
          headerStyle: 'plain' as const,
          logoDataUrl: '',
          title: 'Invoice',
          subtitle: '',
          businessName: 'Northwind LLC',
          fromLabel: 'From',
          billToLabel: 'Bill to',
          billTo: 'Cedar Co',
          customNumber: '',
          poNumber: '',
          issueDate: '2026-11-01',
          dueDate: '2026-11-15',
          showUnit: true,
          columnLabels: { description: 'Description', quantity: 'Quantity', rate: 'Rate', amount: 'Amount' },
          lineItems: [
            {
              id: 'v4-line-1',
              title: 'Consulting',
              description: '',
              quantity: 1,
              unit: 'hrs',
              rateCents: 11000,
            },
          ],
          discount: { type: 'none' as const, value: 0, label: 'Discount' },
          tax: { rate: 0, label: 'Tax', taxNumber: '' },
          detailsLabel: 'Payment details',
          notesLabel: 'Notes',
          notes: '',
          totalLabel: 'Total',
          footer: '',
        },
        amountCents: 11000,
        entryIds: [],
        payments: [
          {
            id: 'v4-pm-1',
            invoiceId: 'v4-inv',
            amountCents: 5000,
            paidAt: '2026-11-05',
            method: 'bank_transfer' as const,
            note: 'Deposit',
          },
        ],
      },
    ],
  }
  const restoredV4 = new Store(memoryStorage())
  restoredV4.restore(frozenV4)
  assert.equal(restoredV4.read().billing.invoicePrefix, 'NW-')
  assert.equal(restoredV4.read().billing.estimatePrefix, 'EST-')
  assert.equal(restoredV4.read().billing.defaultEstimateValidDays, 30)
  assert.equal(restoredV4.read().billing.defaultMileageUnit, 'mi')
  assert.equal(restoredV4.read().billing.defaultMileageRateMills, null)
  assert.equal(restoredV4.read().projects[0].budgetValue, 300)
  assert.equal(restoredV4.read().invoices[0].paidTotalCents, 5000)
  assert.deepEqual(restoredV4.read().expenses, [])
  assert.deepEqual(restoredV4.read().estimates, [])
  assert.deepEqual(restoredV4.read().recurringSchedules, [])
})

test('upgrades populated literal v4 schema cleanly to latest and enforces SQLite expense CHECK constraints', async () => {
  const storage = memoryStorage()
  const { db } = storage
  // Literal v4 DDL snapshot from finalized Milestone 2 HEAD f0cc0e3.
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE wb_schema (version INTEGER NOT NULL);
    INSERT INTO wb_schema VALUES (4);
    CREATE TABLE wb_meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
    CREATE TABLE wb_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE wb_clients (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, rate_cents INTEGER NOT NULL, currency TEXT NOT NULL,
      email TEXT NOT NULL DEFAULT '', billing_address TEXT NOT NULL DEFAULT '', payment_terms_days INTEGER,
      archived INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE wb_projects (
      id TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES wb_clients(id) ON DELETE CASCADE, name TEXT NOT NULL,
      billing_method TEXT NOT NULL DEFAULT 'client_rate' CHECK (billing_method IN ('client_rate','project_rate','service_rate','flat_rate')),
      rate_cents INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0,
      budget_type TEXT NOT NULL DEFAULT 'none', budget_value INTEGER NOT NULL DEFAULT 0 CHECK (budget_value >= 0),
      UNIQUE (client_id, name));
    CREATE TABLE wb_services (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, rate_cents INTEGER NOT NULL DEFAULT 0,
      billable INTEGER NOT NULL DEFAULT 1, archived INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE wb_time_entries (
      id TEXT PRIMARY KEY, client_id TEXT REFERENCES wb_clients(id), project_id TEXT REFERENCES wb_projects(id),
      service_id TEXT REFERENCES wb_services(id), date TEXT NOT NULL, minutes INTEGER CHECK (minutes >= 0),
      note TEXT NOT NULL DEFAULT '', billable INTEGER NOT NULL DEFAULT 1, revision INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE wb_invoices (
      id TEXT PRIMARY KEY, client_id TEXT REFERENCES wb_clients(id), client_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('draft','issued')), number TEXT UNIQUE, issued_at TEXT, sent_at TEXT,
      currency TEXT NOT NULL, show_hours INTEGER NOT NULL DEFAULT 1, business TEXT NOT NULL DEFAULT '',
      details TEXT NOT NULL DEFAULT '', design TEXT NOT NULL, amount_cents INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE wb_claims (
      entry_id TEXT PRIMARY KEY REFERENCES wb_time_entries(id),
      invoice_id TEXT NOT NULL REFERENCES wb_invoices(id) ON DELETE CASCADE);
    CREATE TABLE wb_invoice_links (
      id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL REFERENCES wb_invoices(id) ON DELETE CASCADE,
      digest TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, revoked_at TEXT);
    CREATE UNIQUE INDEX wb_invoice_active_link ON wb_invoice_links (invoice_id) WHERE revoked_at IS NULL;
    CREATE TABLE wb_invoice_payments (
      id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL REFERENCES wb_invoices(id) ON DELETE CASCADE,
      amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0), paid_at TEXT NOT NULL,
      method TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '');
    CREATE INDEX wb_invoice_payments_invoice ON wb_invoice_payments (invoice_id);
    CREATE TABLE wb_estimates (
      id TEXT PRIMARY KEY, client_id TEXT REFERENCES wb_clients(id), client_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('draft','sent','accepted','changes_requested','declined')),
      number TEXT UNIQUE, sent_at TEXT, responded_at TEXT, responder_name TEXT NOT NULL DEFAULT '',
      response_source TEXT CHECK (response_source IS NULL OR response_source IN ('client','owner')),
      response_note TEXT NOT NULL DEFAULT '', converted_invoice_id TEXT UNIQUE REFERENCES wb_invoices(id) ON DELETE SET NULL,
      currency TEXT NOT NULL, show_hours INTEGER NOT NULL DEFAULT 1, business TEXT NOT NULL DEFAULT '',
      details TEXT NOT NULL DEFAULT '', design TEXT NOT NULL, amount_cents INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE wb_estimate_links (
      id TEXT PRIMARY KEY, estimate_id TEXT NOT NULL REFERENCES wb_estimates(id) ON DELETE CASCADE,
      digest TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, revoked_at TEXT);
    CREATE UNIQUE INDEX wb_estimate_active_link ON wb_estimate_links (estimate_id) WHERE revoked_at IS NULL;
    CREATE TABLE wb_recurring_schedules (
      id TEXT PRIMARY KEY, client_id TEXT REFERENCES wb_clients(id), client_name TEXT NOT NULL DEFAULT '',
      cadence TEXT NOT NULL CHECK (cadence IN ('weekly','biweekly','monthly','quarterly','yearly')),
      anchor_day INTEGER CHECK (anchor_day IS NULL OR anchor_day BETWEEN 1 AND 31),
      next_run_date TEXT NOT NULL, end_type TEXT NOT NULL CHECK (end_type IN ('never','after_count','on_date')),
      end_max_runs INTEGER CHECK (end_max_runs IS NULL OR end_max_runs >= 1), end_date TEXT,
      mode TEXT NOT NULL CHECK (mode IN ('auto_draft','auto_issue')),
      payment_terms_mode TEXT NOT NULL DEFAULT 'default' CHECK (payment_terms_mode IN ('default','days','none')),
      payment_terms_days INTEGER CHECK (payment_terms_days IS NULL OR payment_terms_days BETWEEN 0 AND 3650),
      active INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0, 1)), attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
      retry_at_ms INTEGER, last_error TEXT NOT NULL DEFAULT '', currency TEXT NOT NULL,
      show_hours INTEGER NOT NULL DEFAULT 1, business_name_override TEXT, business_override TEXT,
      details_override TEXT, bill_to_override TEXT, template TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1);
    CREATE INDEX wb_recurring_active_next ON wb_recurring_schedules (active, next_run_date);
    CREATE TABLE wb_recurring_runs (
      schedule_id TEXT NOT NULL REFERENCES wb_recurring_schedules(id) ON DELETE CASCADE,
      run_date TEXT NOT NULL, invoice_id TEXT REFERENCES wb_invoices(id) ON DELETE SET NULL,
      executed_at TEXT NOT NULL, PRIMARY KEY (schedule_id, run_date));
    CREATE INDEX wb_recurring_runs_invoice ON wb_recurring_runs (invoice_id);
    CREATE TABLE wb_receipts (request_id TEXT PRIMARY KEY, op TEXT NOT NULL, fingerprint TEXT NOT NULL, result_id TEXT NOT NULL);
  `)

  const v4Design = JSON.stringify({
    template: 'plain',
    font: 'sans',
    accent: '#1e293b',
    headerStyle: 'plain',
    logoDataUrl: '',
    title: 'Invoice',
    subtitle: '',
    businessName: 'Northwind',
    fromLabel: 'From',
    billToLabel: 'Bill to',
    billTo: 'Cedar Co',
    customNumber: '',
    poNumber: '',
    issueDate: '2026-11-01',
    dueDate: '2026-11-15',
    showUnit: true,
    columnLabels: { description: 'Description', quantity: 'Quantity', rate: 'Rate', amount: 'Amount' },
    lineItems: [line],
    discount: { type: 'none', value: 0, label: 'Discount' },
    tax: { rate: 0, label: 'Tax', taxNumber: '' },
    detailsLabel: 'Payment details',
    notesLabel: 'Notes',
    notes: '',
    totalLabel: 'Total',
    footer: '',
  })
  const v4Template = JSON.stringify(
    (({ issueDate: _i, dueDate: _d, customNumber: _c, ...t }) => t)(JSON.parse(v4Design)),
  )

  db.exec(`
    INSERT INTO wb_meta VALUES ('revision', 31), ('invoiceSeq', 5), ('estimateSeq', 2);
    INSERT INTO wb_settings VALUES ('billing', '{"businessName":"Northwind","invoicePrefix":"INV-","estimatePrefix":"EST-"}');
    INSERT INTO wb_clients VALUES ('c-v4', 'Cedar Co', 12000, 'USD', 'ap@cedar.example', '5 Oak', 14, 0);
    INSERT INTO wb_projects VALUES ('p-v4', 'c-v4', 'Retainer', 'client_rate', 0, 0, 'hours', 600);
    INSERT INTO wb_services VALUES ('s-v4', 'Advisory', 12000, 1, 0);
    INSERT INTO wb_time_entries VALUES ('e-v4', 'c-v4', 'p-v4', 's-v4', '2026-11-01', 90, 'Kickoff', 1, 1);
    INSERT INTO wb_receipts VALUES ('req-v4', 'addClient', '{"op":"addClient"}', 'c-v4');
  `)
  db.prepare(
    `INSERT INTO wb_invoices VALUES ('inv-v4','c-v4','Cedar Co','issued','INV-0005','2026-11-01T00:00:00Z','2026-11-01T01:00:00Z','USD',1,'Northwind','ACH',?,15000,2)`,
  ).run(v4Design)
  db.exec(`
    INSERT INTO wb_claims VALUES ('e-v4', 'inv-v4');
    INSERT INTO wb_invoice_links VALUES ('il-v4', 'inv-v4', 'digest-inv-v4', '2026-11-01T01:00:00Z', NULL);
    INSERT INTO wb_invoice_payments VALUES ('pm-v4', 'inv-v4', 15000, '2026-11-04', 'bank_transfer', 'Paid');
  `)
  db.prepare(
    `INSERT INTO wb_estimates VALUES ('est-v4','c-v4','Cedar Co','sent','EST-0002','2026-11-02T00:00:00Z',NULL,'',NULL,'',NULL,'USD',1,'Northwind','',?,15000,1)`,
  ).run(v4Design)
  db.exec(
    `INSERT INTO wb_estimate_links VALUES ('el-v4', 'est-v4', 'digest-est-v4', '2026-11-02T00:00:00Z', NULL)`,
  )
  db.prepare(
    `INSERT INTO wb_recurring_schedules VALUES ('rec-v4','c-v4','Cedar Co','monthly',1,'2026-12-01','never',NULL,NULL,'auto_draft','default',NULL,0,0,NULL,'','USD',1,NULL,NULL,NULL,NULL,?,1)`,
  ).run(v4Template)
  db.exec(`INSERT INTO wb_recurring_runs VALUES ('rec-v4', '2026-11-01', 'inv-v4', '2026-11-01T00:05:00Z')`)

  const store = new Store(storage)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  assert.equal(db.prepare('SELECT version FROM wb_schema').get()?.version, 6)

  const state = store.read()
  assert.equal(state.revision, 31)
  assert.equal(state.billing.businessName, 'Northwind')
  assert.equal(state.invoices[0].number, 'INV-0005')
  assert.equal(state.invoices[0].activeLink, true)
  assert.deepEqual(state.invoices[0].expenseIds, [])
  assert.equal(state.estimates[0].number, 'EST-0002')
  assert.equal(state.estimates[0].activeLink, true)
  assert.equal(state.recurringSchedules[0].runs.length, 1)
  assert.equal(store.receiptResultId('req-v4', 'addClient'), 'c-v4')
  assert.deepEqual(state.expenses, [])
  assert.equal(state.billing.defaultMileageUnit, 'mi')
  assert.equal(state.billing.defaultMileageRateMills, null)
  // C-S8: Unknown/legacy OAuth clients default to consent v1 until explicitly recorded at v2.
  assert.equal(store.mcpConsentVersion('legacy-client'), 1)
  store.recordMcpConsent('legacy-client', 2)
  assert.equal(store.mcpConsentVersion('legacy-client'), 2)
  assert.deepEqual(new Store(storage).read(), state)

  // Verify SQLite CHECK constraints directly on wb_expenses (NULL-safe B1/B3/B4/S6/S7).
  const badSqls = [
    `INSERT INTO wb_expenses VALUES ('x1',1,'2026-12-01','V','Other','',0,0,'USD',NULL,NULL,0,NULL,NULL,NULL,'')`,
    `INSERT INTO wb_expenses VALUES ('x2',1,'2026-12-01','V','Other','',100,101,'USD',NULL,NULL,0,NULL,NULL,NULL,'')`,
    `INSERT INTO wb_expenses VALUES ('x3',1,'2026-12-01','V','Other','',100,0,'USD',NULL,NULL,1,NULL,NULL,NULL,'')`,
    `INSERT INTO wb_expenses VALUES ('x4',1,'2026-12-01','V','Other','',100,0,'USD',NULL,'p-v4',0,NULL,NULL,NULL,'')`,
    `INSERT INTO wb_expenses VALUES ('x5',1,'2026-12-01','V','Mileage','',100,0,'USD',NULL,NULL,0,1000,'mi',NULL,'')`,
    `INSERT INTO wb_expenses VALUES ('x6',1,'2026-12-01','V','Mileage','',725,5,'USD',NULL,NULL,0,1000,'mi',725,'')`,
  ]
  for (const stmt of badSqls) {
    assert.throws(() => db.exec(stmt), /CHECK constraint failed/)
  }
})

test('expenses support mileage rateMills, category normalization, partial locks, 101-claim batching, subset release, currency lock and public redaction', async () => {
  const { storage, store, run, clientId, projectId, log } = await setup()
  const otherClientId = (await run({ op: 'addClient', name: 'Euro Co', currency: 'EUR' })).id
  const otherProjectId = (await run({ op: 'addProject', clientId: otherClientId, name: 'App' })).id

  const { id: exp1 } = await run({
    op: 'logExpense',
    expense: {
      kind: 'amount',
      date: '2026-12-05',
      vendor: '  Figma  ',
      category: '  software   &  subscriptions ',
      description: 'Client seat',
      amountCents: 4500,
      taxCents: 350,
      clientId,
      projectId,
      billable: true,
      receiptRef: 'https://receipts.example.org/figma-1',
    },
  })
  const { id: expMileage } = await run({
    op: 'logExpense',
    expense: {
      kind: 'mileage',
      date: '2026-12-06',
      vendor: 'Onsite kickoff drive',
      category: 'mileage',
      description: 'Round trip',
      mileage: { distanceHundredths: 12000, unit: 'mi', rateMills: 725 },
      clientId,
      projectId,
      billable: true,
    },
  })
  const { id: expOverhead } = await run({
    op: 'logExpense',
    expense: {
      kind: 'amount',
      date: '2026-12-07',
      vendor: 'IRS',
      category: 'taxes & remittances',
      amountCents: 25000,
      taxCents: 0,
    },
  })

  const loaded = store.read().expenses
  assert.equal(loaded.length, 3)
  assert.equal(loaded[0].vendor, 'Figma')
  assert.equal(loaded[0].category, 'Software & Subscriptions')
  assert.equal(loaded[0].currency, 'USD')
  assert.equal(loaded[1].category, 'Mileage')
  assert.equal(loaded[1].amountCents, 8700)
  assert.equal(loaded[1].taxCents, 0)
  assert.equal(loaded[2].category, 'Taxes & Remittances')
  assert.equal(loaded[2].billable, false)

  await rejects(
    run({
      op: 'logExpense',
      expense: {
        kind: 'mileage',
        date: '2026-12-06',
        vendor: 'Tiny trip',
        category: 'Mileage',
        mileage: { distanceHundredths: 1, unit: 'mi', rateMills: 1 },
      },
    }),
    /at least one cent/,
  )
  await rejects(
    run({
      op: 'logExpense',
      expense: {
        kind: 'amount',
        date: '2026-12-06',
        vendor: 'Bad tax',
        category: 'Other',
        amountCents: 500,
        taxCents: 501,
      },
    }),
    /Tax cannot exceed/,
  )
  await rejects(
    run({
      op: 'logExpense',
      expense: {
        kind: 'amount',
        date: '2026-12-06',
        vendor: 'No client billable',
        category: 'Other',
        amountCents: 500,
        billable: true,
      },
    }),
    /Assign a client/,
  )
  await rejects(
    run({
      op: 'logExpense',
      expense: {
        kind: 'amount',
        date: '2026-12-06',
        vendor: 'Bad project',
        category: 'Other',
        amountCents: 500,
        clientId,
        projectId: otherProjectId,
      },
    }),
    /does not belong/,
  )
  await rejects(
    run({ op: 'editProject', id: projectId, clientId: otherClientId }),
    /tracked time or expenses/,
  )

  const { id: expEur } = await run({
    op: 'logExpense',
    expense: {
      kind: 'amount',
      date: '2026-12-06',
      vendor: 'EuroRail',
      category: 'Travel',
      amountCents: 6000,
      currency: 'EUR',
      clientId,
      billable: true,
    },
  })
  await rejects(run({ op: 'draftInvoice', clientId, expenseIds: [expEur] }), /currency must match/)
  await rejects(
    run({ op: 'draftInvoice', clientId, expenseIds: [exp1], expenseRevisions: { [exp1]: 99 } }),
    /Revision changed/,
  )

  const timeId = await log(60)
  await run({ op: 'updateBilling', billing: { defaultTaxRate: 10, defaultTaxLabel: 'Sales Tax' } })
  const { id: mixedId } = await run({
    op: 'draftInvoice',
    clientId,
    entryIds: [timeId],
    expenseIds: [exp1, expMileage],
    expenseRevisions: { [exp1]: 1, [expMileage]: 1 },
  })
  const mixed = store.read().invoices.find((i) => i.id === mixedId)!
  assert.deepEqual(mixed.entryIds, [timeId])
  assert.deepEqual(mixed.expenseIds, [exp1, expMileage])
  assert.equal(mixed.design.lineItems.length, 3)
  assert.equal(mixed.design.lineItems[1].taxable, false)
  assert.equal(mixed.design.lineItems[1].kind, 'expense')
  assert.equal(mixed.design.lineItems[2].taxable, false)
  assert.match(mixed.design.lineItems[2].description, /120 mi @ \$0\.725\/mi/)
  assert.equal(mixed.amountCents, 26400)

  // Partial lock on claimed expenses (S2).
  await run({
    op: 'updateExpense',
    id: exp1,
    expectedRevision: 1,
    expense: { category: 'Hardware & Equipment', description: 'Updated memo', receiptRef: 'REC-99' },
  })
  assert.equal(store.read().expenses.find((e) => e.id === exp1)?.revision, 2)
  assert.equal(store.read().expenses.find((e) => e.id === exp1)?.category, 'Hardware & Equipment')
  await rejects(
    run({
      op: 'updateExpense',
      id: exp1,
      expectedRevision: 2,
      expense: { pricing: { kind: 'amount', amountCents: 9999 } },
    }),
    /Cannot change billing fields/,
  )
  await rejects(
    run({ op: 'updateExpense', id: exp1, expectedRevision: 2, expense: { currency: 'EUR' } }),
    /Cannot change billing fields/,
  )
  await rejects(run({ op: 'removeExpense', id: exp1, expectedRevision: 2 }), /billed by invoice/)

  // B5: Currency change rejected while claims exist; subset release works; adding new expenses rejected.
  await rejects(
    run({ op: 'editDraft', id: mixedId, expectedRevision: 1, currency: 'EUR' }),
    /Cannot change currency/,
  )
  await rejects(
    run({ op: 'editDraft', id: mixedId, expectedRevision: 1, expenseIds: [exp1, expOverhead] }),
    /Cannot add unclaimed expenses/,
  )
  const remainingLines = mixed.design.lineItems.filter((l) => l.expenseId !== expMileage)
  await run({
    op: 'editDraft',
    id: mixedId,
    expectedRevision: 1,
    expenseIds: [exp1],
    design: { lineItems: remainingLines },
  })
  assert.deepEqual(store.read().invoices.find((i) => i.id === mixedId)?.expenseIds, [exp1])
  assert.equal(store.read().expenses.find((e) => e.id === expMileage)?.invoiceId, null)

  // Duplicate invoice omits kind === 'expense' lines and has empty claims (B5).
  const { id: dupId } = await run({ op: 'duplicateInvoice', id: mixedId })
  const dup = store.read().invoices.find((i) => i.id === dupId)!
  assert.deepEqual(dup.entryIds, [])
  assert.deepEqual(dup.expenseIds, [])
  assert.equal(dup.design.lineItems.length, 1)
  assert.equal(dup.design.lineItems[0].title, 'Identity — Design')

  // PublicInvoice redacts kind and expenseId while keeping taxable (B2/B5).
  await run({ op: 'issueInvoice', id: mixedId, expectedRevision: 2 })
  const { token } = await run({ op: 'invoiceLink', id: mixedId })
  const pub = await store.publicInvoice(token!)
  assert(pub)
  assert.equal(pub.design.lineItems[1].taxable, false)
  assert.doesNotMatch(JSON.stringify(pub), /"(?:kind|expenseId|expenseIds)":/)
  assert(!JSON.stringify(pub).includes(exp1))

  // PublicEstimate preserves taxable and rejects expense markers on draftEstimate (P1-S4).
  await rejects(
    run({
      op: 'draftEstimate',
      clientId,
      design: {
        dueDate: '2099-12-31',
        lineItems: [{ ...line, taxable: false, kind: 'expense', expenseId: exp1 }],
      },
    }),
    /Invalid command/,
  )
  const { id: estId } = await run({
    op: 'draftEstimate',
    clientId,
    design: {
      dueDate: '2099-12-31',
      lineItems: [{ ...line, taxable: false }],
    },
  })
  const { token: estToken } = await run({ op: 'estimateLink', id: estId })
  const pubEst = await store.publicEstimate(estToken!)
  assert(pubEst)
  assert.equal(pubEst.design.lineItems[0].taxable, false)
  assert.doesNotMatch(JSON.stringify(pubEst), /"(?:kind|expenseId)":/)

  // P1-S1 & P1-S4: editDraft releasing expenseIds without design drops released lines (falling back to 1 blank line)
  // and rejects lines tagged with an unclaimed expenseId or mismatched kind/expenseId.
  const { id: relExpId } = await run({
    op: 'logExpense',
    expense: {
      kind: 'amount',
      date: '2026-12-08',
      vendor: 'Cafe',
      category: 'cafe',
      amountCents: 1200,
      clientId,
      billable: true,
    },
  })
  // P1-S5: sole-expense category casing rename ("cafe" -> "Cafe") succeeds.
  await run({
    op: 'updateExpense',
    id: relExpId,
    expectedRevision: 1,
    expense: { category: 'Cafe' },
  })
  assert.equal(store.read().expenses.find((e) => e.id === relExpId)?.category, 'Cafe')

  // Unclaimed repricing, amount <-> mileage conversion, client/currency edit, and stale revision rejection.
  await run({
    op: 'updateExpense',
    id: relExpId,
    expectedRevision: 2,
    expense: {
      pricing: { kind: 'mileage', mileage: { distanceHundredths: 1000, unit: 'mi', rateMills: 725 } },
      currency: 'EUR',
      clientId: otherClientId,
      projectId: otherProjectId,
      billable: true,
    },
  })
  const converted = store.read().expenses.find((e) => e.id === relExpId)!
  assert.equal(converted.amountCents, 725)
  assert.equal(converted.currency, 'EUR')
  assert.equal(converted.clientId, otherClientId)
  await rejects(
    run({ op: 'updateExpense', id: relExpId, expectedRevision: 2, expense: { vendor: 'Stale' } }),
    /Revision changed/,
  )
  await run({
    op: 'updateExpense',
    id: relExpId,
    expectedRevision: 3,
    expense: {
      pricing: { kind: 'amount', amountCents: 1200, taxCents: 100 },
      currency: 'USD',
      clientId,
      projectId: null,
      billable: true,
    },
  })
  // Reject non-billable and other-client claims.
  await rejects(run({ op: 'draftInvoice', clientId, expenseIds: [expOverhead] }), /Only billable expenses/)
  await rejects(
    run({ op: 'draftInvoice', clientId: otherClientId, expenseIds: [relExpId] }),
    /belongs to another client/,
  )
  // Reject inconsistent kind / expenseId markers and duplicate expenseId lines on invoice drafts (P1-S4, C-N4).
  await rejects(
    run({
      op: 'draftInvoice',
      clientId,
      design: { lineItems: [{ ...line, kind: 'expense' }] },
    }),
    /must specify both kind and expenseId/,
  )
  await rejects(
    run({
      op: 'draftInvoice',
      clientId,
      design: { lineItems: [{ ...line, expenseId: relExpId }] },
    }),
    /must specify both kind and expenseId/,
  )
  await rejects(
    run({
      op: 'draftInvoice',
      clientId,
      design: { lineItems: [{ ...line, kind: 'expense', expenseId: relExpId }] },
    }),
    /references an unclaimed expense/,
  )
  await rejects(
    run({
      op: 'draftInvoice',
      clientId,
      expenseIds: [relExpId],
      design: {
        lineItems: [
          { ...line, id: 'dup-1', kind: 'expense', expenseId: relExpId },
          { ...line, id: 'dup-2', kind: 'expense', expenseId: relExpId },
        ],
      },
    }),
    /Duplicate expense line item/,
  )
  const { id: expOnlyInvId } = await run({ op: 'draftInvoice', clientId, expenseIds: [relExpId] })
  await run({ op: 'editDraft', id: expOnlyInvId, expectedRevision: 1, expenseIds: [] })
  const emptiedDraft = store.read().invoices.find((i) => i.id === expOnlyInvId)!
  assert.deepEqual(emptiedDraft.expenseIds, [])
  assert.equal(emptiedDraft.design.lineItems.length, 1)
  assert.equal(emptiedDraft.design.lineItems[0].title, '')
  assert.equal(emptiedDraft.amountCents, 0)
  assert.equal(store.read().expenses.find((e) => e.id === relExpId)?.invoiceId, null)
  await run({ op: 'discardInvoice', id: expOnlyInvId })
  await run({ op: 'removeExpense', id: relExpId, expectedRevision: 4 })

  // Discarding issued invoice releases both time and expense claims atomically.
  await run({ op: 'discardInvoice', id: mixedId })
  assert.equal(store.read().entries.find((e) => e.id === timeId)?.invoiceId, null)
  assert.equal(store.read().expenses.find((e) => e.id === exp1)?.invoiceId, null)

  // Unclaimed expense delete and 501-line cap (S4).
  await run({ op: 'removeExpense', id: expOverhead, expectedRevision: 1 })
  assert(!store.read().expenses.some((e) => e.id === expOverhead))
  await rejects(
    run({
      op: 'draftInvoice',
      clientId,
      design: {
        lineItems: Array.from({ length: 501 }, (_, i) => ({ ...line, id: 'l-' + i })),
      },
    }),
    /at most 500 line items/,
  )

  // S5 & P7-B3: Attaching 101 billable expenses avoids SQLite 100-param limit, editDraft retains 101 and releases 1 (101->100).
  const batchIds: string[] = []
  for (let i = 0; i < 101; i++) {
    const { id } = await run({
      op: 'logExpense',
      expense: {
        kind: 'amount',
        date: '2026-12-08',
        vendor: `Vendor ${i + 1}`,
        category: 'Office Supplies',
        amountCents: 100 + i,
        clientId,
        billable: true,
      },
    })
    batchIds.push(id)
  }
  const { id: batchInvId } = await run({ op: 'draftInvoice', clientId, expenseIds: batchIds })
  const batchInv = store.read().invoices.find((i) => i.id === batchInvId)!
  assert.equal(batchInv.expenseIds.length, 101)
  assert.equal(batchInv.design.lineItems.length, 101)
  assert.equal(batchInv.amountCents, 101 * 100 + (100 * 101) / 2)

  // editDraft retaining all 101 expenseIds succeeds under 100-param SQLite guard.
  await run({
    op: 'editDraft',
    id: batchInvId,
    expectedRevision: 1,
    expenseIds: batchIds,
    design: { notes: 'Retained 101' },
  })
  // editDraft releasing 1 expense (101 -> 100) without design drops that expense line atomically.
  await run({
    op: 'editDraft',
    id: batchInvId,
    expectedRevision: 2,
    expenseIds: batchIds.slice(0, 100),
  })
  const shrunkBatch = store.read().invoices.find((i) => i.id === batchInvId)!
  assert.equal(shrunkBatch.expenseIds.length, 100)
  assert.equal(shrunkBatch.design.lineItems.length, 100)
  assert.equal(store.read().expenses.find((e) => e.id === batchIds[100])?.invoiceId, null)

  // Backup v7 round-trip and isolated rejection mutation tests (B7, P1-N1).
  const b6 = store.backup()
  assert.equal(b6.version, 7)
  assert.equal(b6.expenses.length, 104)
  const expMutations: [string, RegExp, (b: Backup) => void][] = [
    [
      'zero amount',
      /amountCents/,
      (b) => {
        const std = b.expenses.find((e) => e.mileage === null)!
        std.taxCents = 0
        std.amountCents = 0
      },
    ],
    [
      'tax exceeds amount',
      /expense .*: Tax cannot exceed/,
      (b) => {
        const std = b.expenses.find((e) => e.mileage === null)!
        std.taxCents = std.amountCents + 1
      },
    ],
    [
      'billable without client',
      /expense .*: Assign a client/,
      (b) => {
        const std = b.expenses.find((e) => e.mileage === null)!
        std.clientId = null
        std.projectId = null
        std.billable = true
      },
    ],
    [
      'mismatched project',
      /expense .*: Project does not belong/,
      (b) => {
        const std = b.expenses.find((e) => e.clientId === clientId && e.mileage === null)!
        std.projectId = otherProjectId
      },
    ],
    [
      'mileage with tax',
      /expense .*: Mileage expenses cannot include tax/,
      (b) => {
        const mi = b.expenses.find((e) => e.mileage !== null)!
        mi.taxCents = 10
      },
    ],
    [
      'mileage amount mismatch',
      /expense .*: Expense amount does not match mileage/,
      (b) => {
        const mi = b.expenses.find((e) => e.mileage !== null)!
        mi.amountCents += 1
      },
    ],
    [
      'duplicate expense claim',
      /billed by invoice/,
      (b) => {
        const bi = b.invoices.find((i) => i.id === batchInvId)!
        bi.expenseIds.push(bi.expenseIds[0])
      },
    ],
    [
      'missing expense claim',
      /Expense not found/,
      (b) => {
        const bi = b.invoices.find((i) => i.id === batchInvId)!
        bi.expenseIds[0] = 'missing-exp'
      },
    ],
    [
      'inconsistent claim link',
      /inconsistent expense claim/,
      (b) => {
        const claimed = b.expenses.find((e) => e.id === batchIds[0])!
        claimed.invoiceId = null
      },
    ],
    [
      'currency mismatch claim',
      /currency must match/,
      (b) => {
        const claimed = b.expenses.find((e) => e.id === batchIds[0])!
        claimed.currency = 'EUR'
      },
    ],
    [
      'unclaimed expense line marker',
      /references an unclaimed expense/,
      (b) => {
        const bi = b.invoices.find((i) => i.id === batchInvId)!
        bi.design.lineItems[0].expenseId = batchIds[100]
      },
    ],
  ]
  const target = new Store(memoryStorage())
  for (const [label, pattern, mutate] of expMutations) {
    const bad = structuredClone(b6)
    mutate(bad)
    assert.throws(
      () => target.restore(bad),
      (err) => err instanceof InputError && pattern.test(err.message),
      label,
    )
    assert.equal(target.revision, 0)
    assert.deepEqual(target.read().expenses, [])
    assert.deepEqual(target.read().clients, [])
  }
  target.restore(b6)
  assert.deepEqual(target.backup(), b6)

  // P1-S2 & Slice A #1: Legacy >500-line invoice AND recurring schedule backups restore, edit without growing, and run.
  const largeBackup = structuredClone(b6)
  const bigLines = Array.from({ length: 501 }, (_, i) => ({
    id: `big-${i + 1}`,
    title: `Item ${i + 1}`,
    description: '',
    quantity: 1,
    unit: '',
    rateCents: 100,
  }))
  largeBackup.invoices.push({
    id: 'inv-big',
    revision: 1,
    clientId,
    client: 'Office',
    status: 'draft',
    paymentLinkMode: 'inherit',
    paymentUrl: '',
    remindersPaused: false,
    consumedReminders: [],
    currency: 'USD',
    showHours: true,
    business: '',
    details: '',
    design: { ...b6.invoices[0].design, tax: { rate: 0, label: 'Tax', taxNumber: '' }, lineItems: bigLines },
    amountCents: 50100,
    entryIds: [],
    expenseIds: [],
    payments: [],
  })
  const {
    issueDate: _bi,
    dueDate: _bd,
    customNumber: _bc,
    ...bigRecTemplate
  } = {
    ...b6.invoices[0].design,
    tax: { rate: 0, label: 'Tax', taxNumber: '' },
    lineItems: bigLines,
  }
  largeBackup.recurringSchedules.push({
    id: 'rec-big',
    revision: 1,
    clientId,
    client: 'Office',
    cadence: 'monthly',
    anchorDay: 1,
    nextRunDate: '2099-05-01',
    endCondition: { type: 'never' },
    mode: 'auto_draft',
    paymentTerms: { type: 'default' },
    active: false,
    currency: 'USD',
    showHours: true,
    businessNameOverride: null,
    businessOverride: null,
    detailsOverride: null,
    billToOverride: null,
    template: bigRecTemplate,
  })
  const bigStore = new Store(memoryStorage())
  bigStore.restore(largeBackup)
  assert.equal(bigStore.read().invoices.find((i) => i.id === 'inv-big')?.design.lineItems.length, 501)
  await bigStore.run({
    op: 'editDraft',
    requestId: 'big-edit-ok',
    id: 'inv-big',
    expectedRevision: 1,
    design: { notes: 'Still 501 lines' },
  })
  await rejects(
    bigStore.run({
      op: 'editDraft',
      requestId: 'big-edit-grow',
      id: 'inv-big',
      expectedRevision: 2,
      design: {
        lineItems: [
          ...bigLines,
          { id: 'big-502', title: 'Too many', description: '', quantity: 1, unit: '', rateCents: 100 },
        ],
      },
    }),
    /at most 500 line items/,
  )
  await bigStore.run({
    op: 'updateRecurring',
    requestId: 'big-rec-edit-ok',
    id: 'rec-big',
    expectedRevision: 1,
    template: { notes: 'Still 501 recurring lines' },
  })
  // S-1: Resubmitting all 501 lines with an edit succeeds while growing to 502 is rejected.
  await bigStore.run({
    op: 'updateRecurring',
    requestId: 'big-rec-edit-lines-ok',
    id: 'rec-big',
    expectedRevision: 2,
    template: {
      lineItems: bigLines.map((item, idx) => (idx === 0 ? { ...item, title: 'Renamed Item 1' } : item)),
    },
  })
  assert.equal(
    bigStore.read().recurringSchedules.find((s) => s.id === 'rec-big')?.template.lineItems[0].title,
    'Renamed Item 1',
  )
  await rejects(
    bigStore.run({
      op: 'updateRecurring',
      requestId: 'big-rec-edit-grow',
      id: 'rec-big',
      expectedRevision: 3,
      template: {
        lineItems: [
          ...bigLines,
          { id: 'big-502', title: 'Too many', description: '', quantity: 1, unit: '', rateCents: 100 },
        ],
      },
    }),
    /at most 500 line items/,
  )
  const { id: bigRunInvId } = await bigStore.run({
    op: 'runRecurringNow',
    requestId: 'big-rec-run',
    id: 'rec-big',
    expectedRevision: 3,
  })
  assert.equal(bigStore.read().invoices.find((i) => i.id === bigRunInvId)?.design.lineItems.length, 501)

  // P7-B2: True literal frozen v5 backup fixture (matching f0cc0e3) upgrades cleanly to v7.
  const v5Design = {
    template: 'plain' as const,
    font: 'sans' as const,
    accent: '#1e293b',
    headerStyle: 'plain' as const,
    logoDataUrl: '',
    title: 'Invoice',
    subtitle: '',
    businessName: 'Cedar Studio',
    fromLabel: 'From',
    billToLabel: 'Bill to',
    billTo: 'Northwind LLC',
    customNumber: '',
    poNumber: '',
    issueDate: '2026-10-01',
    dueDate: '2026-10-15',
    showUnit: true,
    columnLabels: { description: 'Description', quantity: 'Quantity', rate: 'Rate', amount: 'Amount' },
    lineItems: [
      { id: 'l-v5', title: 'Design', description: '', quantity: 1.5, unit: 'hrs', rateCents: 10000 },
    ],
    discount: { type: 'none' as const, value: 0, label: 'Discount' },
    tax: { rate: 0, label: 'Tax', taxNumber: '' },
    detailsLabel: 'Payment details',
    notesLabel: 'Notes',
    notes: '',
    totalLabel: 'Total',
    footer: '',
  }
  const { issueDate: _i, dueDate: _d, customNumber: _c, ...v5RecTemplate } = v5Design
  const frozenV5 = {
    format: 'wavebook.backup' as const,
    version: 5 as const,
    revision: 12,
    invoiceSeq: 3,
    estimateSeq: 1,
    clients: [
      {
        id: 'c-v5',
        name: 'Northwind LLC',
        email: 'ap@northwind.example',
        billingAddress: '10 Pine',
        rateCents: 10000,
        currency: 'USD',
        paymentTermsDays: 14,
        archived: false,
      },
    ],
    projects: [
      {
        id: 'p-v5',
        clientId: 'c-v5',
        name: 'Brand',
        billingMethod: 'service_rate' as const,
        rateCents: 0,
        budgetType: 'hours' as const,
        budgetValue: 600,
        archived: false,
      },
    ],
    services: [{ id: 's-v5', name: 'Design', rateCents: 10000, billable: true, archived: false }],
    entries: [
      {
        id: 'e-v5',
        revision: 1,
        clientId: 'c-v5',
        projectId: 'p-v5',
        serviceId: 's-v5',
        date: '2026-10-01',
        minutes: 90,
        note: 'Brand kickoff',
        billable: true,
        invoiceId: 'inv-v5',
      },
    ],
    timer: null,
    billing: {
      businessName: 'Cedar Studio',
      businessDetails: '100 Main St',
      logoDataUrl: '',
      headerStyle: 'plain' as const,
      invoicePrefix: 'INV-',
      estimatePrefix: 'EST-',
      defaultPaymentTermsDays: 14,
      defaultEstimateValidDays: 30,
      defaultHourlyRateCents: 10000,
      defaultCurrency: 'USD',
      weekStart: 0 as const,
      defaultDetails: '',
      defaultNotes: '',
      defaultFooter: '',
      defaultTemplate: 'plain' as const,
      defaultFont: 'sans' as const,
      defaultAccent: '#1e293b',
      defaultTaxLabel: 'Tax',
      defaultTaxRate: 0,
      defaultTaxNumber: '',
    },
    invoices: [
      {
        id: 'inv-v5',
        revision: 2,
        clientId: 'c-v5',
        client: 'Northwind LLC',
        status: 'issued' as const,
        number: 'INV-0003',
        issuedAt: '2026-10-01T12:00:00Z',
        currency: 'USD',
        showHours: true,
        business: 'Cedar Studio',
        details: '',
        design: v5Design,
        amountCents: 15000,
        entryIds: ['e-v5'],
        payments: [
          {
            id: 'pm-v5',
            invoiceId: 'inv-v5',
            amountCents: 15000,
            paidAt: '2026-10-05',
            method: 'bank_transfer' as const,
            note: 'Wire',
          },
        ],
      },
    ],
    estimates: [
      {
        id: 'est-v5',
        revision: 1,
        clientId: 'c-v5',
        client: 'Northwind LLC',
        status: 'sent' as const,
        number: 'EST-0001',
        sentAt: '2026-10-02T12:00:00Z',
        convertedInvoiceId: null,
        currency: 'USD',
        showHours: true,
        business: 'Cedar Studio',
        details: '',
        design: { ...v5Design, title: 'ESTIMATE', dueDate: '2026-11-01' },
        amountCents: 15000,
      },
    ],
    recurringSchedules: [
      {
        id: 'rec-v5',
        revision: 1,
        clientId: 'c-v5',
        client: 'Northwind LLC',
        cadence: 'monthly' as const,
        anchorDay: 1,
        nextRunDate: '2026-11-01',
        endCondition: { type: 'never' as const },
        mode: 'auto_draft' as const,
        paymentTerms: { type: 'default' as const },
        active: true,
        currency: 'USD',
        showHours: true,
        businessNameOverride: null,
        businessOverride: null,
        detailsOverride: null,
        billToOverride: null,
        template: v5RecTemplate,
      },
    ],
    recurringRuns: [
      {
        scheduleId: 'rec-v5',
        runDate: '2026-10-01',
        invoiceId: 'inv-v5',
        executedAt: '2026-10-01T00:05:00Z',
      },
    ],
  }
  const restoredV5 = new Store(memoryStorage())
  restoredV5.restore(frozenV5)
  const v5State = restoredV5.read()
  assert.equal(restoredV5.backup().version, 7)
  assert.deepEqual(v5State.expenses, [])
  assert.equal(v5State.billing.defaultMileageUnit, 'mi')
  assert.equal(v5State.billing.defaultMileageRateMills, null)
  assert.equal(v5State.clients.length, 1)
  assert.equal(v5State.projects.length, 1)
  assert.equal(v5State.services.length, 1)
  assert.equal(v5State.invoices[0].paidTotalCents, 15000)
  assert.deepEqual(v5State.invoices[0].entryIds, ['e-v5'])
  assert.deepEqual(v5State.invoices[0].expenseIds, [])
  assert.equal(v5State.estimates[0].number, 'EST-0001')
  assert.equal(v5State.recurringSchedules[0].active, false)
  assert.equal(v5State.recurringSchedules[0].runs.length, 1)

  // Recurring schedules reject expense-marked lines while accepting clean templates; failed claim rolls back atomically.
  const { id: okRecId } = await run({
    op: 'createRecurring',
    clientId,
    nextRunDate: '2099-05-01',
    template: { lineItems: [{ ...line, taxable: false }] },
  })
  assert(store.read().recurringSchedules.some((s) => s.id === okRecId))
  await rejects(
    run({
      op: 'createRecurring',
      clientId,
      nextRunDate: '2099-05-01',
      template: { lineItems: [{ ...line, kind: 'expense' as never }] },
    }),
    /Invalid command/,
  )
  // C-S1: True mid-transaction claim-insert failure rolls back invoice, first claim, and receipt atomically.
  const { id: rb1 } = await run({
    op: 'logExpense',
    expense: {
      kind: 'amount',
      date: '2026-12-09',
      vendor: 'Rollback 1',
      category: 'Travel',
      amountCents: 1000,
      clientId,
      billable: true,
    },
  })
  const { id: rb2 } = await run({
    op: 'logExpense',
    expense: {
      kind: 'amount',
      date: '2026-12-09',
      vendor: 'Rollback 2',
      category: 'Travel',
      amountCents: 2000,
      clientId,
      billable: true,
    },
  })
  const beforeRollbackCount = store.read().invoices.length
  const rollbackRid = 'rollback-expense-claim'
  storage.db.exec(`
    CREATE TRIGGER fail_second_expense_claim BEFORE INSERT ON wb_expense_claims
    WHEN NEW.expense_id = '${rb2}'
    BEGIN SELECT RAISE(ABORT, 'forced claim failure'); END;
  `)
  try {
    await assert.rejects(
      run({ op: 'draftInvoice', clientId, expenseIds: [rb1, rb2] }, rollbackRid),
      /forced claim failure/,
    )
  } finally {
    storage.db.exec('DROP TRIGGER fail_second_expense_claim')
  }
  assert.equal(store.read().invoices.length, beforeRollbackCount)
  assert.equal(store.read().expenses.find((e) => e.id === rb1)?.invoiceId, null)
  assert.equal(store.read().expenses.find((e) => e.id === rb2)?.invoiceId, null)
  assert.equal(store.receiptResultId(rollbackRid, 'draftInvoice'), null)
})

test('upgrades populated literal v5 schema cleanly to latest and enforces Milestone 4 SQLite CHECK constraints', () => {
  const storage = memoryStorage()
  const { db } = storage
  db.exec('PRAGMA foreign_keys = ON')
  db.exec('CREATE TABLE wb_schema (version INTEGER NOT NULL)')
  for (const migration of MIGRATIONS.slice(0, 5)) {
    for (const sql of migration) db.exec(sql)
  }
  db.exec('INSERT INTO wb_schema VALUES (5)')

  const v5Design = JSON.stringify({
    template: 'plain',
    font: 'sans',
    accent: '#1e293b',
    headerStyle: 'plain',
    logoDataUrl: '',
    title: 'Invoice',
    subtitle: '',
    businessName: 'Cedar Studio',
    fromLabel: 'From',
    billToLabel: 'Bill to',
    billTo: 'Northwind LLC',
    customNumber: '',
    poNumber: '',
    issueDate: '2026-11-01',
    dueDate: '2026-11-15',
    showUnit: true,
    columnLabels: { description: 'Description', quantity: 'Quantity', rate: 'Rate', amount: 'Amount' },
    lineItems: [
      { id: 'l-v5', title: 'Consulting', description: '', quantity: 2, unit: 'hrs', rateCents: 10000 },
      {
        id: 'le-v5',
        title: 'Domain renewal',
        description: '',
        quantity: 1,
        unit: '',
        rateCents: 2500,
        taxable: false,
        kind: 'expense',
        expenseId: 'exp-v5',
      },
    ],
    discount: { type: 'none', value: 0, label: 'Discount' },
    tax: { rate: 0, label: 'Tax', taxNumber: '' },
    detailsLabel: 'Payment details',
    notesLabel: 'Notes',
    notes: '',
    totalLabel: 'Total',
    footer: '',
  })
  const v5Template = JSON.stringify(
    Object.fromEntries(
      Object.entries(JSON.parse(v5Design)).filter(
        ([k]) => !['issueDate', 'dueDate', 'customNumber'].includes(k),
      ),
    ),
  )

  db.exec(`
    INSERT INTO wb_meta VALUES ('revision', 42), ('invoiceSeq', 7), ('estimateSeq', 3);
    INSERT INTO wb_settings VALUES ('billing', '{"businessName":"Cedar Studio","invoicePrefix":"INV-","estimatePrefix":"EST-","defaultMileageUnit":"mi","defaultMileageRateMills":725}');
    INSERT INTO wb_clients VALUES ('c-v5', 'Northwind LLC', 10000, 'USD', 'ap@northwind.example', '5 Oak', 14, 0);
    INSERT INTO wb_projects VALUES ('p-v5', 'c-v5', 'Retainer', 'client_rate', 0, 0, 'hours', 600);
    INSERT INTO wb_services VALUES ('s-v5', 'Consulting', 10000, 1, 0);
    INSERT INTO wb_time_entries VALUES ('e-v5', 'c-v5', 'p-v5', 's-v5', '2026-11-01', 120, 'Sprint', 1, 1);
    INSERT INTO wb_expenses VALUES ('exp-v5', 1, '2026-11-01', 'Cloudflare', 'Software & Hosting', 'Domain', 2500, 0, 'USD', 'c-v5', 'p-v5', 1, NULL, NULL, NULL, '');
    INSERT INTO wb_receipts VALUES ('req-v5', 'addClient', '{"op":"addClient"}', 'c-v5');
    INSERT INTO wb_mcp_consents VALUES ('mcp-client-v5', 2, '2026-11-01T00:00:00Z');
  `)
  db.prepare(
    `INSERT INTO wb_invoices VALUES ('inv-v5','c-v5','Northwind LLC','issued','INV-0007','2026-11-01T00:00:00Z','2026-11-01T01:00:00Z','USD',1,'Cedar Studio','ACH',?,22500,2)`,
  ).run(v5Design)
  db.exec(`
    INSERT INTO wb_claims VALUES ('e-v5', 'inv-v5');
    INSERT INTO wb_expense_claims VALUES ('exp-v5', 'inv-v5');
    INSERT INTO wb_invoice_links VALUES ('il-v5', 'inv-v5', 'digest-inv-v5', '2026-11-01T01:00:00Z', NULL);
    INSERT INTO wb_invoice_payments VALUES ('pm-v5', 'inv-v5', 10000, '2026-11-05', 'bank_transfer', 'Deposit');
  `)
  db.prepare(
    `INSERT INTO wb_estimates VALUES ('est-v5','c-v5','Northwind LLC','sent','EST-0003','2026-11-02T00:00:00Z',NULL,'',NULL,'',NULL,'USD',1,'Cedar Studio','',?,20000,1)`,
  ).run(v5Design)
  db.exec(
    `INSERT INTO wb_estimate_links VALUES ('el-v5', 'est-v5', 'digest-est-v5', '2026-11-02T00:00:00Z', NULL)`,
  )
  db.prepare(
    `INSERT INTO wb_recurring_schedules VALUES ('rec-v5','c-v5','Northwind LLC','monthly',1,'2026-12-01','never',NULL,NULL,'auto_draft','default',NULL,0,0,NULL,'','USD',1,NULL,NULL,NULL,NULL,?,1)`,
  ).run(v5Template)
  db.exec(`INSERT INTO wb_recurring_runs VALUES ('rec-v5', '2026-11-01', 'inv-v5', '2026-11-01T00:05:00Z')`)

  const store = new Store(storage)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  assert.equal(db.prepare('SELECT version FROM wb_schema').get()?.version, 6)

  const state = store.read()
  assert.equal(state.revision, 42)
  assert.equal(state.clients[0].activePortalLink, false)
  assert.equal(state.invoices[0].number, 'INV-0007')
  assert.equal(state.invoices[0].activeLink, true)
  assert.equal(state.invoices[0].paymentLinkMode, 'inherit')
  assert.equal(state.invoices[0].paymentUrl, '')
  assert.equal(state.invoices[0].remindersPaused, false)
  assert.deepEqual(state.invoices[0].entryIds, ['e-v5'])
  assert.deepEqual(state.invoices[0].expenseIds, ['exp-v5'])
  assert.equal(state.invoices[0].paidTotalCents, 10000)
  assert.equal(state.invoices[0].balanceDueCents, 12500)
  assert.equal(state.expenses[0].invoiceId, 'inv-v5')
  assert.equal(state.estimates[0].number, 'EST-0003')
  assert.equal(state.estimates[0].activeLink, true)
  assert.equal(
    db.prepare(`SELECT digest FROM wb_invoice_links WHERE id='il-v5' AND revoked_at IS NULL`).get()?.digest,
    'digest-inv-v5',
  )
  assert.equal(
    db.prepare(`SELECT digest FROM wb_estimate_links WHERE id='el-v5' AND revoked_at IS NULL`).get()?.digest,
    'digest-est-v5',
  )
  assert.equal(state.recurringSchedules[0].runs.length, 1)
  assert.equal(store.mcpConsentVersion('mcp-client-v5'), 2)
  assert.equal(store.receiptResultId('req-v5', 'addClient'), 'c-v5')
  assert.equal(state.billing.defaultPaymentUrl, '')
  assert.equal(state.billing.reminders.enabled, false)
  // Idempotent reopen preserves state identically.
  assert.deepEqual(new Store(storage).read(), state)

  // Verify SQLite CHECK & UNIQUE constraints directly on v6 tables/columns.
  assert.throws(
    () => db.exec(`UPDATE wb_invoices SET payment_link_mode='bogus' WHERE id='inv-v5'`),
    /CHECK constraint failed/,
  )
  assert.throws(
    () => db.exec(`UPDATE wb_invoices SET reminders_paused=2 WHERE id='inv-v5'`),
    /CHECK constraint failed/,
  )
  assert.throws(
    () =>
      db.exec(
        `INSERT INTO wb_email_deliveries (id,document_kind,document_id,kind,recipient,subject,status,created_at)
         VALUES ('d1','bad','inv-v5','manual_send','a@b.co','Hi','sent','2026-11-01T00:00:00Z')`,
      ),
    /CHECK constraint failed/,
  )
  assert.throws(
    () =>
      db.exec(
        `INSERT INTO wb_email_deliveries (id,document_kind,document_id,kind,recipient,subject,status,created_at)
         VALUES ('d2','invoice','inv-v5','manual_send','a@b.co','Hi','bogus','2026-11-01T00:00:00Z')`,
      ),
    /CHECK constraint failed/,
  )
  assert.throws(
    () =>
      db.exec(
        `INSERT INTO wb_invoice_reminders (id,invoice_id,due_date,reminder_step,status,first_attempt_at,claimed_at)
         VALUES ('r1','inv-v5','2026-11-15',0,'pending','2026-11-15T00:00:00Z','2026-11-15T00:00:00Z')`,
      ),
    /CHECK constraint failed/,
  )
  assert.throws(
    () =>
      db.exec(
        `INSERT INTO wb_invoice_reminders (id,invoice_id,due_date,reminder_step,status,first_attempt_at,claimed_at)
         VALUES ('r2','inv-v5','2026-11-15',91,'pending','2026-11-15T00:00:00Z','2026-11-15T00:00:00Z')`,
      ),
    /CHECK constraint failed/,
  )
  assert.throws(
    () =>
      db.exec(
        `INSERT INTO wb_invoice_reminders (id,invoice_id,due_date,reminder_step,status,first_attempt_at,claimed_at)
         VALUES ('r3','inv-v5','2026-11-15',7,'invalid','2026-11-15T00:00:00Z','2026-11-15T00:00:00Z')`,
      ),
    /CHECK constraint failed/,
  )
  db.exec(
    `INSERT INTO wb_invoice_reminders (id,invoice_id,due_date,reminder_step,status,first_attempt_at,claimed_at)
     VALUES ('r-ok','inv-v5','2026-11-15',7,'sent','2026-11-15T00:00:00Z','2026-11-15T00:00:00Z')`,
  )
  assert.throws(
    () =>
      db.exec(
        `INSERT INTO wb_invoice_reminders (id,invoice_id,due_date,reminder_step,status,first_attempt_at,claimed_at)
         VALUES ('r-dup','inv-v5','2026-11-15',7,'sent','2026-11-15T00:00:00Z','2026-11-15T00:00:00Z')`,
      ),
    /UNIQUE constraint failed/,
  )
  db.exec(`INSERT INTO wb_client_links VALUES ('cl1','c-v5','digest-1','2026-11-01T00:00:00Z',NULL)`)
  assert.throws(
    () => db.exec(`INSERT INTO wb_client_links VALUES ('cl2','c-v5','digest-2','2026-11-01T00:01:00Z',NULL)`),
    /UNIQUE constraint failed/,
  )
})

test('client portal lifecycle, strict redaction, caps, estimate respond, payment URLs, and backup v6->v7', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-15T12:00:00Z') })
  const { storage, store, run, clientId, projectId, log } = await setup()
  const ONE_PX_PNG =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

  // Reject unsafe payment URLs (http, javascript, data, uppercase scheme, credentials, control chars, >2048,
  // and Unicode expanding >2048 after percent-encoding) across billing, draftInvoice, editDraft, and setInvoicePaymentLink (P4-S1).
  const badPaymentUrls = [
    'http://pay.example.com/1',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'HTTPS://pay.example.com/1',
    'https://user:pass@pay.example.com/1',
    'https://pay.example.com/ok\r\nX-Injected: 1',
    'https://pay.example.com/ok\u2028bad',
    'https://pay.example.com/' + 'a'.repeat(2040),
    'https://pay.example.com/' + 'é'.repeat(700),
  ]
  const normalizedUrl = parsePaymentUrl('https://PAY.EXAMPLE.COM/pay?a=1')
  assert.equal(normalizedUrl, 'https://pay.example.com/pay?a=1')
  assert.equal(parsePaymentUrl(normalizedUrl!), normalizedUrl)

  const { id: probeDraftId } = await run({
    op: 'draftInvoice',
    clientId,
    design: {
      lineItems: [{ id: 'lp-bad', title: 'Probe', description: '', quantity: 1, unit: '', rateCents: 100 }],
    },
  })
  for (const badUrl of badPaymentUrls) {
    assert.equal(parsePaymentUrl(badUrl), null)
    await rejects(run({ op: 'updateBilling', billing: { defaultPaymentUrl: badUrl } }), /https:\/\//i)
    await rejects(
      run({
        op: 'draftInvoice',
        clientId,
        paymentLinkMode: 'custom',
        paymentUrl: badUrl,
        design: { lineItems: [line] },
      }),
      /https:\/\//i,
    )
    await rejects(
      run({
        op: 'editDraft',
        id: probeDraftId,
        expectedRevision: 1,
        paymentLinkMode: 'custom',
        paymentUrl: badUrl,
      }),
      /https:\/\//i,
    )
    await rejects(
      run({ op: 'setInvoicePaymentLink', id: probeDraftId, paymentLinkMode: 'custom', paymentUrl: badUrl }),
      /https:\/\//i,
    )
  }
  await run({ op: 'discardInvoice', id: probeDraftId })

  await run({
    op: 'updateBilling',
    billing: {
      businessName: 'Studio North',
      logoDataUrl: ONE_PX_PNG,
      headerStyle: 'logo',
      defaultPaymentUrl: 'https://buy.stripe.com/test_default',
      emailFrom: 'billing@studionorth.example',
      reminders: { enabled: true, daysAfterDue: [7, 14], sendHourLocal: 9 },
    },
  })
  assert.equal(store.read().billing.reminders.activeFrom, '2026-06-15')

  // Create time entry + billable expense, draft & issue invoices covering inherit, custom, none, paid, $0, and draft.
  const entryId = await log(60)
  const { id: expId } = await run({
    op: 'logExpense',
    expense: {
      kind: 'amount',
      date: '2026-06-10',
      vendor: 'Secret Vendor Internal',
      category: 'Software & Hosting',
      description: 'Internal expense',
      amountCents: 2500,
      clientId,
      projectId,
      billable: true,
    },
  })

  // Unpaid invoice inheriting default payment link
  const { id: invInheritId } = await run({
    op: 'draftInvoice',
    clientId,
    entryIds: [entryId],
    expenseIds: [expId],
    design: { issueDate: '2026-06-01', dueDate: '2026-06-10' },
  })
  await run({ op: 'issueInvoice', id: invInheritId })
  await run({ op: 'markSent', id: invInheritId })
  await run({
    op: 'recordPayment',
    invoiceId: invInheritId,
    amountCents: 2500,
    paidAt: '2026-06-11',
    method: 'card',
    note: 'PRIVATE OWNER PAYMENT NOTE',
  })
  const { token: invShareToken } = await run({ op: 'invoiceLink', id: invInheritId })
  const pubInherit = await store.publicInvoice(invShareToken!)
  assert.equal(pubInherit?.paymentUrl, 'https://buy.stripe.com/test_default')
  assert.equal(pubInherit?.balanceDueCents, 12000)

  // Custom payment link invoice + duplicate resets payment link & remindersPaused
  const { id: invCustomId } = await run({
    op: 'draftInvoice',
    clientId,
    paymentLinkMode: 'custom',
    paymentUrl: 'https://pay.wise.com/inv-custom',
    design: {
      issueDate: '2026-06-05',
      dueDate: '2026-06-25',
      lineItems: [{ id: 'lc1', title: 'Retainer', description: '', quantity: 1, unit: '', rateCents: 50000 }],
    },
  })
  await run({ op: 'issueInvoice', id: invCustomId })
  await run({ op: 'setInvoiceRemindersPaused', id: invCustomId, paused: true })
  const { id: dupId } = await run({ op: 'duplicateInvoice', id: invCustomId })
  const dupInv = store.read().invoices.find((i) => i.id === dupId)!
  assert.equal(dupInv.paymentLinkMode, 'inherit')
  assert.equal(dupInv.paymentUrl, '')
  assert.equal(dupInv.remindersPaused, false)

  // None mode hides payment link even when default is set
  const { id: invNoneId } = await run({
    op: 'draftInvoice',
    clientId,
    paymentLinkMode: 'none',
    design: {
      issueDate: '2026-06-05',
      dueDate: '2026-06-30',
      lineItems: [
        { id: 'ln1', title: 'Wire only', description: '', quantity: 1, unit: '', rateCents: 30000 },
      ],
    },
  })
  await run({ op: 'issueInvoice', id: invNoneId })

  // Paid invoice hides payment link even when default/custom is set
  const { id: invPaidId } = await run({
    op: 'draftInvoice',
    clientId,
    paymentLinkMode: 'custom',
    paymentUrl: 'https://pay.wise.com/should-hide-when-paid',
    design: {
      issueDate: '2026-05-01',
      dueDate: '2026-05-15',
      lineItems: [{ id: 'lp1', title: 'May work', description: '', quantity: 1, unit: '', rateCents: 40000 }],
    },
  })
  await run({ op: 'issueInvoice', id: invPaidId })
  await run({
    op: 'recordPayment',
    invoiceId: invPaidId,
    amountCents: 40000,
    paidAt: '2026-05-10',
    method: 'bank_transfer',
    note: 'SECRET WIRE NOTE',
  })
  const { token: paidShareToken } = await run({ op: 'invoiceLink', id: invPaidId })
  assert.equal((await store.publicInvoice(paidShareToken!))?.paymentUrl, undefined)

  // Estimates: one open sent estimate, one owner-accepted estimate with private owner note, one draft estimate (hidden)
  const { id: estOpenId } = await run({
    op: 'draftEstimate',
    clientId,
    design: {
      issueDate: '2026-06-10',
      dueDate: '2026-07-10',
      lineItems: [{ id: 'eo1', title: 'Phase 2', description: '', quantity: 1, unit: '', rateCents: 80000 }],
    },
  })
  await run({ op: 'sendEstimate', id: estOpenId })

  const { id: estOwnerId } = await run({
    op: 'draftEstimate',
    clientId,
    design: {
      issueDate: '2026-06-01',
      dueDate: '2026-07-01',
      lineItems: [{ id: 'eo2', title: 'Phase 1', description: '', quantity: 1, unit: '', rateCents: 30000 }],
    },
  })
  await run({ op: 'sendEstimate', id: estOwnerId })
  await run({
    op: 'recordEstimateResponse',
    id: estOwnerId,
    expectedRevision: 2,
    status: 'accepted',
    responseNote: 'PRIVATE OWNER ESTIMATE NOTE',
  })

  const { id: estDraftId } = await run({
    op: 'draftEstimate',
    clientId,
    design: {
      lineItems: [
        {
          id: 'ed1',
          title: 'Secret Draft Estimate',
          description: '',
          quantity: 1,
          unit: '',
          rateCents: 99900,
        },
      ],
    },
  })

  // Create client portal link (digest-only; replaying same requestId returns id without secret or rotation)
  const portalRes = await run({ op: 'clientPortalLink', id: clientId }, 'portal-req-1')
  const portalToken1 = portalRes.token!
  assert.match(portalToken1, /^[A-Za-z0-9_-]{43}$/)
  const portalReplay = await run({ op: 'clientPortalLink', id: clientId }, 'portal-req-1')
  assert.equal(portalReplay.id, clientId)
  assert.equal(portalReplay.token, undefined)
  assert.equal(store.read().clients.find((c) => c.id === clientId)?.activePortalLink, true)
  // P4-S6: Raw portal token is never persisted in ANY SQLite table.
  assertNoTableContains(storage.db, portalToken1)

  // P4-B1: Cross-client portal isolation — Client B has its own issued invoice, sent estimate, and portal link.
  const { id: clientBId } = await run({
    op: 'addClient',
    name: 'Rival Corp B',
    email: 'ap@rivalb.example',
    rateCents: 20000,
  })
  const { id: invBId } = await run({
    op: 'draftInvoice',
    clientId: clientBId,
    design: {
      issueDate: '2026-06-01',
      dueDate: '2026-06-05',
      lineItems: [
        { id: 'lb-1', title: 'Rival Work', description: '', quantity: 1, unit: '', rateCents: 77700 },
      ],
    },
  })
  await run({ op: 'issueInvoice', id: invBId })
  const invBNum = store.read().invoices.find((i) => i.id === invBId)!.number!
  const { id: estBId } = await run({
    op: 'draftEstimate',
    clientId: clientBId,
    design: {
      issueDate: '2026-06-02',
      dueDate: '2026-07-02',
      lineItems: [
        { id: 'eb-1', title: 'Rival Proposal', description: '', quantity: 1, unit: '', rateCents: 88800 },
      ],
    },
  })
  await run({ op: 'sendEstimate', id: estBId })
  const estBNum = store.read().estimates.find((e) => e.id === estBId)!.number!
  const { token: portalTokenB } = await run({ op: 'clientPortalLink', id: clientBId })
  const portalB = await store.publicClientPortal(portalTokenB!)
  assert(portalB)
  const estBPortal = portalB.estimates[0]
  assert(estBPortal)

  // Revoking /i/:token does NOT hide invInheritId from /c/:token.
  await run({ op: 'invoiceRevoke', id: invInheritId })
  assert.equal(await store.publicInvoice(invShareToken!), null)

  const portal = await store.publicClientPortal(portalToken1)
  assert(portal)
  assert.equal(portal.summary.openEstimateCount, 1)
  assert.equal(portal.summary.currencies.length, 1)
  assert.equal(portal.summary.currencies[0].openBalanceCents, 92000) // 12000 + 50000 + 30000
  assert.equal(portal.summary.currencies[0].overdueCount, 1)
  assert.equal(portal.summary.currencies[0].openInvoiceCount, 3)
  assert.equal(portal.summary.currencies[0].paidInvoiceCount, 1)
  assert.equal(portal.invoices.length, 4) // 3 open + 1 paid; draft dupId and Client B excluded
  assert.equal(portal.estimates.length, 2) // 1 sent + 1 accepted; estDraftId and Client B excluded
  // Deduplicated logos: single 1px PNG shared across business + docs
  assert.equal(portal.logos.length, 1)

  // P4-S5: Exact allowed keys on portal root, invoices, and estimates.
  assert.deepEqual(Object.keys(portal).sort(), [
    'business',
    'client',
    'estimates',
    'invoices',
    'logos',
    'summary',
    'today',
  ])
  const allowedInvKeys = new Set([
    'client',
    'status',
    'number',
    'issuedAt',
    'paidAt',
    'currency',
    'showHours',
    'business',
    'details',
    'design',
    'amountCents',
    'paidTotalCents',
    'balanceDueCents',
    'payments',
    'paymentUrl',
    'logoIndex',
  ])
  for (const inv of portal.invoices) {
    for (const k of Object.keys(inv)) assert(allowedInvKeys.has(k), `unexpected portal invoice key ${k}`)
  }
  const allowedEstKeys = new Set([
    'ref',
    'client',
    'status',
    'number',
    'sentAt',
    'respondedAt',
    'responderName',
    'responseSource',
    'responseNote',
    'currency',
    'showHours',
    'business',
    'details',
    'design',
    'amountCents',
    'revision',
    'logoIndex',
  ])
  for (const est of portal.estimates) {
    for (const k of Object.keys(est)) assert(allowedEstKeys.has(k), `unexpected portal estimate key ${k}`)
  }

  const portalByNum = new Map(portal.invoices.map((i) => [i.number, i]))
  const invInheritNum = store.read().invoices.find((i) => i.id === invInheritId)!.number!
  const invCustomNum = store.read().invoices.find((i) => i.id === invCustomId)!.number!
  const invNoneNum = store.read().invoices.find((i) => i.id === invNoneId)!.number!
  const invPaidNum = store.read().invoices.find((i) => i.id === invPaidId)!.number!
  assert.equal(portalByNum.get(invInheritNum)?.paymentUrl, 'https://buy.stripe.com/test_default')
  assert.equal(portalByNum.get(invCustomNum)?.paymentUrl, 'https://pay.wise.com/inv-custom')
  assert.equal(portalByNum.get(invNoneNum)?.paymentUrl, undefined)
  assert.equal(portalByNum.get(invPaidNum)?.paymentUrl, undefined)

  // Strict public redaction & cross-client isolation audit (P4-B1, P4-S5).
  const serialized = JSON.stringify(portal)
  for (const secret of [
    clientId,
    clientBId,
    projectId,
    entryId,
    expId,
    invInheritId,
    invCustomId,
    invNoneId,
    invPaidId,
    invBId,
    invBNum,
    dupId,
    estOpenId,
    estOwnerId,
    estDraftId,
    estBId,
    estBNum,
    'Rival Corp B',
    '77700',
    '88800',
    portalToken1,
    portalTokenB!,
    invShareToken!,
    paidShareToken!,
    'billing@studionorth.example',
    'remindersPaused',
    'paymentLinkMode',
    'PRIVATE OWNER PAYMENT NOTE',
    'SECRET WIRE NOTE',
    'PRIVATE OWNER ESTIMATE NOTE',
    'Secret Draft Estimate',
    'should-hide-when-paid',
    '"expenseId"',
    '"entryIds"',
    '"expenseIds"',
  ]) {
    assert(!serialized.includes(secret), `portal payload leaked ${secret}`)
  }

  // P4-B1 & Slice C S1: Client A's portal token cannot respond to Client B's estimate —
  // tested with BOTH B's ref AND B's ref computed under Client A's portal token (catching a missing client filter)!
  const crossClientResp = await store.respondClientPortalEstimate(portalToken1, {
    ref: estBPortal.ref,
    revision: estBPortal.revision,
    action: 'accept',
    signerName: 'Intruder',
  })
  assert.equal(crossClientResp.status, 404)
  const moveEstimate = storage.db.prepare('UPDATE wb_estimates SET client_id=? WHERE id=?')
  moveEstimate.run(clientId, estBId)
  const refUnderA = (await store.publicClientPortal(portalToken1))!.estimates.find(
    (e) => e.number === estBNum,
  )!.ref
  moveEstimate.run(clientBId, estBId)
  const crossClientUnderARef = await store.respondClientPortalEstimate(portalToken1, {
    ref: refUnderA,
    revision: estBPortal.revision,
    action: 'accept',
    signerName: 'Intruder',
  })
  assert.equal(crossClientUnderARef.status, 404)
  assert.equal(store.read().estimates.find((e) => e.id === estBId)?.status, 'sent')

  // Portal estimate respond: missing signerName -> 400, stale revision -> 409 with refreshed portal, valid -> 200.
  const openEstPortal = portal.estimates.find((e) => e.status === 'sent')!
  assert.match(openEstPortal.ref, /^[0-9a-f]{24}$/)
  const missingName = await store.respondClientPortalEstimate(portalToken1, {
    ref: openEstPortal.ref,
    revision: openEstPortal.revision,
    action: 'accept',
  })
  assert.equal(missingName.status, 400)

  // Owner updates estimate price while client is viewing -> client's stale revision gets 409 + fresh portal!
  await run({
    op: 'editEstimate',
    id: estOpenId,
    expectedRevision: openEstPortal.revision,
    design: {
      lineItems: [
        { id: 'eo1', title: 'Phase 2 revised', description: '', quantity: 1, unit: '', rateCents: 95000 },
      ],
    },
  })
  const staleRes = await store.respondClientPortalEstimate(portalToken1, {
    ref: openEstPortal.ref,
    revision: openEstPortal.revision,
    action: 'accept',
    signerName: 'Alex Client',
  })
  assert.equal(staleRes.status, 409)
  if (staleRes.status === 409) {
    const refreshed = staleRes.portal.estimates.find((e) => e.ref === openEstPortal.ref)!
    assert.equal(refreshed.amountCents, 95000)
    assert.equal(refreshed.revision, openEstPortal.revision + 1)

    const acceptedRes = await store.respondClientPortalEstimate(portalToken1, {
      ref: refreshed.ref,
      revision: refreshed.revision,
      action: 'accept',
      signerName: 'Alex Client',
      note: 'Approved via portal',
    })
    assert.equal(acceptedRes.status, 200)
    if (acceptedRes.status === 200) {
      assert.equal(acceptedRes.portal.summary.openEstimateCount, 0)
      assert.equal(acceptedRes.portal.estimates.find((e) => e.ref === refreshed.ref)?.status, 'accepted')
    }
  }

  // Rotating portal token invalidates old token & old estimate refs (even when submitted against the new token!); revoking disables portal completely.
  const { token: portalToken2 } = await run({ op: 'clientPortalLink', id: clientId })
  assert.equal(await store.publicClientPortal(portalToken1), null)
  assert.equal(
    (
      await store.respondClientPortalEstimate(portalToken1, {
        ref: openEstPortal.ref,
        revision: 1,
        action: 'decline',
      })
    ).status,
    404,
  )
  assert.equal(
    (
      await store.respondClientPortalEstimate(portalToken2!, {
        ref: openEstPortal.ref,
        revision: 1,
        action: 'decline',
      })
    ).status,
    404,
  )
  assert(await store.publicClientPortal(portalToken2!))
  await run({ op: 'clientPortalRevoke', id: clientId })
  assert.equal(await store.publicClientPortal(portalToken2!), null)
  assert.equal(store.read().clients.find((c) => c.id === clientId)?.activePortalLink, false)

  // Backup v7 isolated mutation rejections + full round-trip + restore safety (P4-B5, P4-S1, P4-S2).
  await run({ op: 'clientPortalLink', id: clientId })
  storage.db
    .prepare(
      `INSERT INTO wb_invoice_reminders (id,invoice_id,due_date,reminder_step,status,first_attempt_at,claimed_at)
       VALUES ('rem-b7-1',?,'2026-06-10',7,'sent','2026-06-17T13:00:00Z','2026-06-17T13:00:00Z')`,
    )
    .run(invInheritId)
  const b7 = store.backup()
  assert.equal(b7.version, 7)
  assert.deepEqual(b7.invoices.find((i) => i.id === invInheritId)?.consumedReminders, [
    { dueDate: '2026-06-10', step: 7, status: 'sent' },
  ])
  const v7Mutations: [string, RegExp, (b: Backup) => void][] = [
    ...badPaymentUrls.map((badUrl, idx): [string, RegExp, (b: Backup) => void] => [
      `bad default payment url #${idx}`,
      /https:\/\//i,
      (b) => {
        b.billing.defaultPaymentUrl = badUrl
      },
    ]),
    ...badPaymentUrls.map((badUrl, idx): [string, RegExp, (b: Backup) => void] => [
      `bad invoice payment url #${idx}`,
      /https:\/\//i,
      (b) => {
        const inv = b.invoices.find((i) => i.id === invCustomId)!
        inv.paymentLinkMode = 'custom'
        inv.paymentUrl = badUrl
      },
    ]),
    [
      'custom mode missing url',
      /custom payment link/i,
      (b) => {
        const inv = b.invoices.find((i) => i.id === invCustomId)!
        inv.paymentLinkMode = 'custom'
        inv.paymentUrl = ''
      },
    ],
    [
      'none mode with url',
      /must be empty/i,
      (b) => {
        const inv = b.invoices.find((i) => i.id === invNoneId)!
        inv.paymentLinkMode = 'none'
        inv.paymentUrl = 'https://pay.example.com/illegal'
      },
    ],
    [
      'inherit mode with url',
      /must be empty/i,
      (b) => {
        const inv = b.invoices.find((i) => i.id === invInheritId)!
        inv.paymentLinkMode = 'inherit'
        inv.paymentUrl = 'https://pay.example.com/illegal'
      },
    ],
    [
      'CRLF in emailFrom',
      /email address/i,
      (b) => {
        b.billing.emailFrom = 'billing@studio.example\r\nBcc: evil@x.example'
      },
    ],
    [
      'CRLF in emailReplyTo',
      /email address/i,
      (b) => {
        b.billing.emailReplyTo = 'owner@studio.example\r\nBcc: evil@x.example'
      },
    ],
    [
      'sendHourLocal out of range (24)',
      /sendHourLocal/i,
      (b) => {
        b.billing.reminders.sendHourLocal = 24
      },
    ],
    [
      'daysAfterDue 0',
      /daysAfterDue/i,
      (b) => {
        b.billing.reminders.daysAfterDue = [0]
      },
    ],
    [
      'daysAfterDue 91',
      /daysAfterDue/i,
      (b) => {
        b.billing.reminders.daysAfterDue = [91]
      },
    ],
    [
      'daysAfterDue duplicate',
      /strictly increasing/i,
      (b) => {
        b.billing.reminders.daysAfterDue = [7, 7]
      },
    ],
    [
      'consumed reminder step 0',
      /consumedReminders/i,
      (b) => {
        const inv = b.invoices.find((i) => i.id === invInheritId)!
        inv.consumedReminders = [{ dueDate: '2026-06-10', step: 0, status: 'sent' }]
      },
    ],
    [
      'consumed reminder step 91',
      /consumedReminders/i,
      (b) => {
        const inv = b.invoices.find((i) => i.id === invInheritId)!
        inv.consumedReminders = [{ dueDate: '2026-06-10', step: 91, status: 'sent' }]
      },
    ],
    [
      'consumed reminder bad status',
      /consumedReminders|Invalid option/i,
      (b) => {
        const inv = b.invoices.find((i) => i.id === invInheritId)!
        inv.consumedReminders = [{ dueDate: '2026-06-10', step: 7, status: 'pending' as 'sent' }]
      },
    ],
    [
      'consumed reminder bad date',
      /consumedReminders|dueDate/i,
      (b) => {
        const inv = b.invoices.find((i) => i.id === invInheritId)!
        inv.consumedReminders = [{ dueDate: 'not-a-date', step: 7, status: 'sent' }]
      },
    ],
    [
      'draft invoice with consumed reminder',
      /unexpected draft status fields/i,
      (b) => {
        const inv = b.invoices.find((i) => i.id === dupId)!
        inv.consumedReminders = [{ dueDate: '2026-06-25', step: 7, status: 'sent' }]
      },
    ],
    [
      'duplicate consumed reminder step',
      /duplicate consumed reminder/i,
      (b) => {
        const inv = b.invoices.find((i) => i.id === invInheritId)!
        inv.consumedReminders = [
          { dueDate: '2026-06-10', step: 7, status: 'sent' },
          { dueDate: '2026-06-10', step: 7, status: 'sent' },
        ]
      },
    ],
  ]
  for (const [label, pattern, mutate] of v7Mutations) {
    const copy = structuredClone(b7)
    mutate(copy)
    assert.throws(() => new Store(memoryStorage()).restore(copy), pattern, label)
  }

  const restoredB7Storage = memoryStorage()
  const restoredB7 = new Store(restoredB7Storage)
  // Slice C S2: Prove b7 genuinely carries non-default paymentLinkMode, paymentUrl, and remindersPaused=true before restore.
  const b7Custom = b7.invoices.find((i) => i.id === invCustomId)!
  assert.equal(b7Custom.remindersPaused, true)
  assert.equal(b7Custom.paymentLinkMode, 'custom')
  assert.equal(b7Custom.paymentUrl, 'https://pay.wise.com/inv-custom')
  restoredB7.restore(b7)
  assert.equal(restoredB7.read().billing.reminders.enabled, false)
  assert.equal(restoredB7.read().clients.find((c) => c.id === clientId)?.activePortalLink, false)
  assert.equal(restoredB7Storage.db.prepare('SELECT COUNT(*) AS n FROM wb_client_links').get()?.n, 0)
  // P4-B5: Full v7 backup round-trip asserting paymentLinkMode, paymentUrl, remindersPaused, and consumedReminders survive!
  const expectedB7: Backup = JSON.parse(JSON.stringify(b7))
  expectedB7.billing.reminders.enabled = false
  assert.deepEqual(JSON.parse(JSON.stringify(restoredB7.backup())), expectedB7)

  // True literal populated frozenV6 backup fixture (matching e426f66) upgrades cleanly to v7.
  const v6Design = {
    template: 'plain' as const,
    font: 'sans' as const,
    accent: '#1e293b',
    headerStyle: 'plain' as const,
    logoDataUrl: '',
    title: 'Invoice',
    subtitle: '',
    businessName: 'Cedar Studio',
    fromLabel: 'From',
    billToLabel: 'Bill to',
    billTo: 'Northwind LLC',
    customNumber: '',
    poNumber: '',
    issueDate: '2026-10-01',
    dueDate: '2026-10-15',
    showUnit: true,
    columnLabels: { description: 'Description', quantity: 'Quantity', rate: 'Rate', amount: 'Amount' },
    lineItems: [
      { id: 'l-v6', title: 'Design', description: '', quantity: 1.5, unit: 'hrs', rateCents: 10000 },
      {
        id: 'le-v6',
        title: 'Travel',
        description: '',
        quantity: 1,
        unit: '',
        rateCents: 4000,
        taxable: false,
        kind: 'expense' as const,
        expenseId: 'exp-v6',
      },
    ],
    discount: { type: 'none' as const, value: 0, label: 'Discount' },
    tax: { rate: 0, label: 'Tax', taxNumber: '' },
    detailsLabel: 'Payment details',
    notesLabel: 'Notes',
    notes: '',
    totalLabel: 'Total',
    footer: '',
  }
  const v6RecTemplate = {
    template: 'plain' as const,
    font: 'sans' as const,
    accent: '#1e293b',
    headerStyle: 'plain' as const,
    logoDataUrl: '',
    title: 'Invoice',
    subtitle: '',
    businessName: 'Cedar Studio',
    fromLabel: 'From',
    billToLabel: 'Bill to',
    billTo: 'Northwind LLC',
    poNumber: '',
    showUnit: true,
    columnLabels: { description: 'Description', quantity: 'Quantity', rate: 'Rate', amount: 'Amount' },
    lineItems: [{ id: 'lr-v6', title: 'Retainer', description: '', quantity: 1, unit: '', rateCents: 10000 }],
    discount: { type: 'none' as const, value: 0, label: 'Discount' },
    tax: { rate: 0, label: 'Tax', taxNumber: '' },
    detailsLabel: 'Payment details',
    notesLabel: 'Notes',
    notes: '',
    totalLabel: 'Total',
    footer: '',
  }
  const frozenV6 = {
    format: 'wavebook.backup' as const,
    version: 6 as const,
    revision: 19,
    invoiceSeq: 4,
    estimateSeq: 2,
    clients: [
      {
        id: 'c-v6',
        name: 'Northwind LLC',
        email: 'ap@northwind.example',
        billingAddress: '10 Pine',
        rateCents: 10000,
        currency: 'USD',
        paymentTermsDays: 14,
        archived: false,
      },
    ],
    projects: [
      {
        id: 'p-v6',
        clientId: 'c-v6',
        name: 'Brand',
        billingMethod: 'service_rate' as const,
        rateCents: 0,
        budgetType: 'hours' as const,
        budgetValue: 600,
        archived: false,
      },
    ],
    services: [{ id: 's-v6', name: 'Design', rateCents: 10000, billable: true, archived: false }],
    entries: [
      {
        id: 'e-v6',
        revision: 1,
        clientId: 'c-v6',
        projectId: 'p-v6',
        serviceId: 's-v6',
        date: '2026-10-01',
        minutes: 90,
        note: 'Brand kickoff',
        billable: true,
        invoiceId: 'inv-v6',
      },
    ],
    expenses: [
      {
        id: 'exp-v6',
        revision: 1,
        date: '2026-10-01',
        vendor: 'Delta',
        category: 'Travel',
        description: 'Flight',
        amountCents: 4000,
        taxCents: 0,
        currency: 'USD',
        clientId: 'c-v6',
        projectId: 'p-v6',
        billable: true,
        mileage: null,
        receiptRef: '',
        invoiceId: 'inv-v6',
      },
    ],
    timer: null,
    billing: {
      businessName: 'Cedar Studio',
      businessDetails: '100 Main St',
      logoDataUrl: '',
      headerStyle: 'plain' as const,
      invoicePrefix: 'INV-',
      estimatePrefix: 'EST-',
      defaultPaymentTermsDays: 14,
      defaultEstimateValidDays: 30,
      defaultHourlyRateCents: 10000,
      defaultCurrency: 'USD',
      weekStart: 0 as const,
      defaultDetails: '',
      defaultNotes: '',
      defaultFooter: '',
      defaultTemplate: 'plain' as const,
      defaultFont: 'sans' as const,
      defaultAccent: '#1e293b',
      defaultTaxLabel: 'Tax',
      defaultTaxRate: 0,
      defaultTaxNumber: '',
      defaultMileageUnit: 'mi' as const,
      defaultMileageRateMills: 725,
    },
    invoices: [
      {
        id: 'inv-v6',
        revision: 2,
        clientId: 'c-v6',
        client: 'Northwind LLC',
        status: 'issued' as const,
        number: 'INV-0004',
        issuedAt: '2026-10-01T12:00:00Z',
        currency: 'USD',
        showHours: true,
        business: 'Cedar Studio',
        details: '',
        design: v6Design,
        amountCents: 19000,
        entryIds: ['e-v6'],
        expenseIds: ['exp-v6'],
        payments: [
          {
            id: 'pm-v6',
            invoiceId: 'inv-v6',
            amountCents: 19000,
            paidAt: '2026-10-05',
            method: 'bank_transfer' as const,
            note: 'Wire',
          },
        ],
      },
    ],
    estimates: [
      {
        id: 'est-v6',
        revision: 1,
        clientId: 'c-v6',
        client: 'Northwind LLC',
        status: 'sent' as const,
        number: 'EST-0002',
        sentAt: '2026-10-02T12:00:00Z',
        convertedInvoiceId: null,
        currency: 'USD',
        showHours: true,
        business: 'Cedar Studio',
        details: '',
        design: { ...v6Design, title: 'ESTIMATE', dueDate: '2026-11-01', lineItems: [v6Design.lineItems[0]] },
        amountCents: 15000,
      },
    ],
    recurringSchedules: [
      {
        id: 'rec-v6',
        revision: 1,
        clientId: 'c-v6',
        client: 'Northwind LLC',
        cadence: 'monthly' as const,
        anchorDay: 1,
        nextRunDate: '2026-11-01',
        endCondition: { type: 'never' as const },
        mode: 'auto_draft' as const,
        paymentTerms: { type: 'default' as const },
        active: true,
        currency: 'USD',
        showHours: true,
        businessNameOverride: null,
        businessOverride: null,
        detailsOverride: null,
        billToOverride: null,
        template: v6RecTemplate,
      },
    ],
    recurringRuns: [
      {
        scheduleId: 'rec-v6',
        runDate: '2026-10-01',
        invoiceId: 'inv-v6',
        executedAt: '2026-10-01T00:05:00Z',
      },
    ],
  }
  const restoredV6 = new Store(memoryStorage())
  restoredV6.restore(frozenV6)
  // P4-S3: Full deepEqual on upgraded v6 -> v7 backup snapshot.
  const expectedUpgradedV6: Backup = {
    ...frozenV6,
    version: 7,
    billing: {
      ...frozenV6.billing,
      defaultPaymentUrl: '',
      emailFrom: '',
      emailReplyTo: '',
      reminders: { enabled: false, activeFrom: '', daysAfterDue: [3, 14, 30], sendHourLocal: 9 },
    },
    invoices: frozenV6.invoices.map((inv) => ({
      ...inv,
      paymentLinkMode: 'inherit',
      paymentUrl: '',
      remindersPaused: false,
      consumedReminders: [],
    })),
    recurringSchedules: frozenV6.recurringSchedules.map((rec) => ({
      ...rec,
      active: false,
    })),
  }
  assert.deepEqual(JSON.parse(JSON.stringify(restoredV6.backup())), expectedUpgradedV6)
})

test('client portal caps invoices at 200 (soonest due first), estimates at 50, and deduplicated logo bytes at 1MB (P4-S11)', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-15T12:00:00Z') })
  const { store, run, clientId } = await setup()
  const { token } = await run({ op: 'clientPortalLink', id: clientId })

  // 4 distinct ~300KB synthetic PNG-prefixed data URLs totaling ~1.2MB (> MAX_PORTAL_LOGO_BYTES = 1_000_000).
  const bigLogos = ['A', 'B', 'C', 'D'].map((ch) => 'data:image/png;base64,' + ch.repeat(300_000))

  // Slice C S3: Insert 205 invoices in shuffled due-date order ((i * 37) % 205 is a bijection over 0..204)
  // so the soonest-due-first assertion genuinely exercises sorting rather than insertion order.
  for (let i = 0; i < 205; i++) {
    const dueOffset = (i * 37) % 205
    const dueDate = new Date(Date.UTC(2026, 5, 1 + dueOffset)).toISOString().slice(0, 10)
    const { id } = await run({
      op: 'draftInvoice',
      clientId,
      design: {
        issueDate: '2026-06-01',
        dueDate,
        logoDataUrl: dueOffset < 4 ? bigLogos[dueOffset] : '',
        lineItems: [
          { id: `l-${i}`, title: `Item ${i}`, description: '', quantity: 1, unit: '', rateCents: 100 },
        ],
      },
    })
    await run({ op: 'issueInvoice', id })
  }
  for (let i = 0; i < 53; i++) {
    const { id } = await run({
      op: 'draftEstimate',
      clientId,
      design: {
        issueDate: '2026-06-01',
        dueDate: '2026-07-01',
        lineItems: [
          { id: `e-${i}`, title: `Est ${i}`, description: '', quantity: 1, unit: '', rateCents: 100 },
        ],
      },
    })
    await run({ op: 'sendEstimate', id })
  }

  const portal = await store.publicClientPortal(token!)
  assert(portal)
  assert.equal(portal.invoices.length, 200)
  assert.equal(portal.summary.invoicesTruncated, true)
  assert.equal(portal.summary.currencies[0].openInvoiceCount, 205)
  // Soonest 200 due dates are kept in ascending order (2026-06-01 .. 2026-12-17); 2026-12-18..22 are truncated.
  assert.equal(portal.invoices[0].design.dueDate, '2026-06-01')
  assert.equal(
    portal.invoices[199].design.dueDate,
    new Date(Date.UTC(2026, 5, 200)).toISOString().slice(0, 10),
  )
  // First 3 logos fit (~900KB <= 1MB), 4th exceeds 1MB cap and is omitted.
  assert.equal(portal.logos.length, 3)
  const totalLogoBytes = portal.logos.reduce((sum, l) => sum + l.length, 0)
  assert(totalLogoBytes <= 1_000_000)
  assert.equal(portal.invoices[0].logoIndex, 0)
  assert.equal(portal.invoices[1].logoIndex, 1)
  assert.equal(portal.invoices[2].logoIndex, 2)
  assert.equal(portal.invoices[3].logoIndex, undefined)
  assert.equal(portal.estimates.length, 50)
  assert.equal(portal.summary.estimatesTruncated, true)
  assert.equal(portal.summary.openEstimateCount, 53)
})
