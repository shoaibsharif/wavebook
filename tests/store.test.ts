import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Store, InputError, type StoreStorage } from '../src/server/store'
import type { Action, Outcome } from '../src/lib/types'

/** node:sqlite adapter matching the slice of DurableObjectStorage the store uses. */
function memoryStorage(db = new DatabaseSync(':memory:')): StoreStorage & { db: DatabaseSync } {
  let depth = 0
  return {
    db,
    sql: {
      exec: (query, ...params) => ({ toArray: () => db.prepare(query).all(...params) as never[] }),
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
  const client = await run({
    op: 'addClient',
    name: 'RM2',
    rateCents: 10000,
    currency: 'USD',
    projects: ['web'],
  })
  return { storage, store, run, clientId: client.id }
}

const rejects = (p: Promise<unknown>, re: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof InputError && re.test(e.message))

test('logs work, replays by request ID and rejects conflicting reuse', async () => {
  const { store, run, clientId } = await setup()
  const entry = {
    clientId,
    date: '2026-11-12',
    description: 'Fix login',
    minutes: 90,
    project: 'web',
    prs: ['https://github.com/a/b/pull/150'],
  }
  const a = await run({ op: 'log', entry }, 'same')
  const b = await run({ op: 'log', entry }, 'same')
  assert.equal(a.id, b.id)
  assert.equal(store.read().entries.length, 1)
  await rejects(run({ op: 'log', entry: { ...entry, minutes: 30 } }, 'same'), /different request/)
  await run({ op: 'log', entry }) // fresh ID, deliberate duplicate is fine
  const s = store.read()
  assert.equal(s.entries.length, 2)
  assert.deepEqual(s.entries[0].prs, entry.prs)
  assert.equal(s.entries[0].note, '')
  assert.equal(s.revision, 3)
})

test('validates input strictly', async () => {
  const { store, run, clientId } = await setup()
  const ok = { clientId, date: '2026-11-12', description: 'x', minutes: 10 }
  await rejects(run({ op: 'log', entry: { ...ok, date: '2026-02-30' } }), /date/)
  await rejects(run({ op: 'log', entry: { ...ok, minutes: 1.5 } }), /minutes/)
  await rejects(run({ op: 'log', entry: { ...ok, description: '  ' } }), /description/)
  await rejects(run({ op: 'log', entry: { ...ok, clientId: 'nope' } }), /Client not found/)
  await rejects(run({ op: 'log', entry: { ...ok, clientId: 'bad id!' } }), /clientId/)
  await rejects(run({ op: 'log', entry: { ...ok, project: 'other' } }), /Project/)
  await rejects(run({ op: 'log', entry: { ...ok, prs: ['http://x.com/1'] } }), /https/)
  await rejects(run({ op: 'log', entry: { ...ok, fields: { col_missing: 'x' } } }), /Unknown column/)
  await rejects(run({ op: 'log', entry: { ...ok, extra: 1 } as never }), /Invalid command/)
  await rejects(run({ op: 'log' } as never), /entry/)
  await rejects(run({ op: 'nope' } as never), /Invalid command/)
  await rejects(store.run({ op: 'log', entry: ok } as never), /requestId/)
  await rejects(
    run({ op: 'addClient', name: 'A', rateCents: -1, currency: 'USD', projects: [] }),
    /rateCents/,
  )
  await rejects(run({ op: 'addClient', name: 'A', rateCents: 1, currency: 'usd', projects: [] }), /currency/)
  assert.equal(store.read().entries.length, 0)
  assert.equal(store.read().revision, 1)
})

test('custom columns validate values, reorder and archive', async () => {
  const { store, run, clientId } = await setup()
  const ticket = await run({ op: 'addColumn', label: 'Ticket', type: 'text' })
  const cost = await run({ op: 'addColumn', label: 'Cost', type: 'number' })
  await rejects(
    run({
      op: 'log',
      entry: { clientId, date: '2026-11-01', description: 'x', minutes: 5, fields: { [cost.id]: 'abc' } },
    }),
    /number/,
  )
  await run({
    op: 'log',
    entry: {
      clientId,
      date: '2026-11-01',
      description: 'x',
      minutes: 5,
      fields: { [ticket.id]: 'RM-284', [cost.id]: '' },
    },
  })
  assert.deepEqual(store.read().entries[0].fields, { [ticket.id]: 'RM-284' })
  await run({ op: 'editColumn', id: cost.id, label: 'Cost', archived: false, position: 0 })
  assert.deepEqual(
    store.read().columns.map((c) => c.id),
    [cost.id, ticket.id],
  )
  await run({ op: 'editColumn', id: ticket.id, label: 'Ticket #', archived: true, position: 1 })
  await rejects(
    run({
      op: 'log',
      entry: { clientId, date: '2026-11-01', description: 'y', minutes: 5, fields: { [ticket.id]: 'z' } },
    }),
    /archived/,
  )
  assert.equal(store.read().entries[0].fields[ticket.id], 'RM-284')
})

test('update and remove check revisions', async () => {
  const { store, run, clientId } = await setup()
  const entry = { clientId, date: '2026-11-12', description: 'a', minutes: 60 }
  const { id } = await run({ op: 'log', entry })
  await run({ op: 'update', id, expectedRevision: 1, entry: { ...entry, minutes: 90 } })
  await rejects(run({ op: 'update', id, expectedRevision: 1, entry }), /revision 2/)
  assert.equal(store.read().entries[0].minutes, 90)
  await rejects(run({ op: 'remove', id, expectedRevision: 1 }), /revision/)
  await run({ op: 'remove', id, expectedRevision: 2 })
  assert.equal(store.read().entries.length, 0)
})

async function published() {
  const ctx = await setup()
  const { run, clientId, store } = ctx
  const ticket = await run({ op: 'addColumn', label: 'Ticket', type: 'text' })
  const e1 = await run({
    op: 'log',
    entry: { clientId, date: '2026-11-03', description: 'One', minutes: 60, fields: { [ticket.id]: 'RM-1' } },
  })
  await run({
    op: 'log',
    entry: { clientId, date: '2026-11-30', description: 'Two', minutes: 30, note: 'secret' },
  })
  await run({ op: 'log', entry: { clientId, date: '2026-12-01', description: 'Next month', minutes: 45 } })
  const pub = await run({
    op: 'publish',
    clientId,
    month: '2026-11',
    columnIds: ['description', 'minutes'],
    expectedRevision: store.read().revision,
  })
  return { ...ctx, ticket, e1, pub }
}

test('a private version can be invoiced before an optional link shares its saved columns', async () => {
  const { store, run, clientId } = await setup()
  await run({
    op: 'log',
    entry: { clientId, date: '2026-11-30', description: 'Project review', minutes: 90 },
  })
  const saved = await run({
    op: 'saveVersion',
    clientId,
    month: '2026-11',
    columnIds: ['description'],
    expectedRevision: store.read().revision,
  })
  assert.equal(saved.token, undefined)
  const [version] = store.read().publications
  assert.equal(version.id, saved.id)
  assert.equal(version.active, false)
  assert.equal(version.report.minutes, undefined)
  assert.deepEqual(version.report.rows, [['Project review']])

  const draft = await run({
    op: 'draft',
    publicationId: saved.id,
    rateCents: 10000,
    showHours: false,
    business: 'Me LLC',
    details: '',
    acceptChanges: false,
  })
  await run({ op: 'issue', id: draft.id })
  const { invoices, publications } = store.read()
  assert.equal(invoices[0].publicationId, saved.id)
  assert.equal(invoices[0].amountCents, 15000)
  assert.equal(publications[0].active, false)

  const link = await run({ op: 'link', id: saved.id })
  assert.ok(link.token)
  assert.deepEqual(await store.publicReport(link.token), version.report)
  assert.equal(store.read().publications.length, 1)
})

test('publish freezes a report, returns the token once, and links rotate and revoke', async () => {
  const { store, run, clientId, pub, e1 } = await published()
  assert.ok(pub.token)
  const report = await store.publicReport(pub.token!)
  assert.equal(report?.version, 1)
  assert.equal(report?.minutes, 90)
  assert.equal(report?.rows.length, 2)
  assert.ok(!JSON.stringify(report).includes('RM-1') && !JSON.stringify(report).includes('secret'))
  assert.ok(!JSON.stringify(store.backup()).includes(pub.token!))
  assert.equal(await store.publicReport('nope'), null)

  // Edit after publish: link still shows v1, publication flagged changed.
  await run({
    op: 'update',
    id: e1.id,
    expectedRevision: 1,
    entry: { clientId, date: '2026-11-03', description: 'One', minutes: 180 },
  })
  assert.equal((await store.publicReport(pub.token!))?.minutes, 90)
  assert.equal(store.read().publications[0].changed, true)
  assert.equal(store.read().publications[0].active, true)

  // Stale preview is rejected and leaves nothing behind.
  await rejects(
    run({ op: 'publish', clientId, month: '2026-11', columnIds: ['description'], expectedRevision: 0 }),
    /Refresh/,
  )
  await rejects(
    run({
      op: 'publish',
      clientId,
      month: '2026-11',
      columnIds: ['description', 'secret'],
      expectedRevision: store.read().revision,
    }),
    /Unknown column/,
  )
  const v2 = await run(
    {
      op: 'publish',
      clientId,
      month: '2026-11',
      columnIds: ['minutes'],
      expectedRevision: store.read().revision,
    },
    'pub2',
  )
  assert.equal((await store.publicReport(v2.token!))?.version, 2)
  const replay = await run(
    {
      op: 'publish',
      clientId,
      month: '2026-11',
      columnIds: ['minutes'],
      expectedRevision: store.read().revision - 1,
    },
    'pub2',
  )
  assert.equal(replay.id, v2.id)
  assert.equal(replay.token, undefined)

  const rotated = await run({ op: 'link', id: pub.id })
  assert.equal(await store.publicReport(pub.token!), null)
  assert.equal((await store.publicReport(rotated.token!))?.version, 1)
  await run({ op: 'revoke', id: pub.id })
  assert.equal(await store.publicReport(rotated.token!), null)
  assert.equal(store.read().publications[0].active, false)
  assert.equal((await store.publicReport(v2.token!))?.version, 2)
})

test('invoices claim entries once, one draft per publication, discard releases, issue locks', async () => {
  const { store, run, clientId, pub, e1 } = await published()
  const body = { rateCents: 10000, showHours: true, business: 'Me LLC', details: '', acceptChanges: false }
  const d1 = await run({ op: 'draft', publicationId: pub.id, ...body })
  const d1again = await run({ op: 'draft', publicationId: pub.id, ...body, rateCents: 1 })
  assert.equal(d1again.id, d1.id)
  let inv = store.read().invoices
  assert.equal(inv.length, 1)
  assert.equal(inv[0].amountCents, 15000)
  assert.equal(inv[0].minutes, 90)
  assert.equal(inv[0].client, 'RM2')

  // v2 overlaps v1's entries: rejected with no partial draft.
  const v2 = await run({
    op: 'publish',
    clientId,
    month: '2026-11',
    columnIds: ['description'],
    expectedRevision: store.read().revision,
  })
  await rejects(run({ op: 'draft', publicationId: v2.id, ...body }), new RegExp(`overlaps invoice ${d1.id}`))
  assert.equal(store.read().invoices.length, 1)
  await rejects(run({ op: 'remove', id: e1.id, expectedRevision: 1 }), /billed/)

  await run({ op: 'discard', id: d1.id })
  const d2 = await run({ op: 'draft', publicationId: v2.id, ...body })
  await run({ op: 'issue', id: d2.id })
  inv = store.read().invoices
  assert.equal(inv[0].status, 'issued')
  assert.equal(inv[0].number, 'INV-0001')
  await rejects(run({ op: 'discard', id: d2.id }), /draft/)
  await rejects(run({ op: 'issue', id: d2.id }), /already issued/)
  await rejects(run({ op: 'draft', publicationId: pub.id, ...body }), /overlaps/)

  // Changed entries require acceptance.
  const v3 = await run({
    op: 'publish',
    clientId,
    month: '2026-12',
    columnIds: ['description'],
    expectedRevision: store.read().revision,
  })
  const dec = store.read().entries.find((e) => e.date === '2026-12-01')!
  await run({
    op: 'update',
    id: dec.id,
    expectedRevision: 1,
    entry: { clientId, date: '2026-12-01', description: 'Next', minutes: 50 },
  })
  await rejects(run({ op: 'draft', publicationId: v3.id, ...body }), /changed/)
  const d3 = await run({ op: 'draft', publicationId: v3.id, ...body, acceptChanges: true })
  assert.equal(store.read().invoices.find((i) => i.id === d3.id)?.minutes, 45)
})

test('a failing write rolls back every statement', async () => {
  const { store, storage, clientId } = await setup()
  const before = store.read()
  // Force a failure after rows were written: break the receipt insert.
  storage.db.exec('CREATE TRIGGER boom BEFORE INSERT ON wb_receipts BEGIN SELECT RAISE(ABORT, "boom"); END')
  await assert.rejects(
    store.run({
      op: 'log',
      requestId: 'x',
      entry: { clientId, date: '2026-11-01', description: 'a', minutes: 5, prs: ['https://a.b/1'] },
    }),
  )
  storage.db.exec('DROP TRIGGER boom')
  assert.deepEqual(store.read(), before)
  assert.equal((storage.db.prepare('SELECT COUNT(*) AS n FROM wb_entry_prs').get() as { n: number }).n, 0)
})

test('migrations are idempotent across reopen', async () => {
  const { storage, store } = await setup()
  const again = new Store(storage)
  assert.deepEqual(again.read(), store.read())
})

test('backup restores into an empty workspace without links or receipts', async () => {
  const { store, run, pub } = await published()
  const d = await run({
    op: 'draft',
    publicationId: pub.id,
    rateCents: 10000,
    showHours: false,
    business: 'Me',
    details: 'x',
    acceptChanges: false,
  })
  await run({ op: 'issue', id: d.id })
  const data = JSON.parse(JSON.stringify(store.backup()))

  const target = new Store(memoryStorage())
  target.restore(data)
  const a = store.read()
  const b = target.read()
  assert.deepEqual(b.entries, a.entries)
  assert.deepEqual(b.invoices, a.invoices)
  assert.deepEqual(b.columns, a.columns)
  assert.equal(b.revision, a.revision)
  assert.equal(b.publications[0].active, false)
  assert.equal(await target.publicReport(pub.token!), null)
  // Claims survived: the restored version can't be billed twice.
  await rejects(
    target.run({
      op: 'draft',
      requestId: 'r1',
      publicationId: pub.id,
      rateCents: 1,
      showHours: true,
      business: 'Me',
      details: '',
      acceptChanges: false,
    }),
    /overlaps/,
  )
  // Receipts were not restored: an old request ID is new here.
  const fresh = await target.run({ op: 'link', requestId: 'whatever', id: pub.id })
  assert.ok(fresh.token)

  // Second restore into non-empty storage is refused.
  assert.throws(() => target.restore(data), /empty workspace/)
})

test('restore rejects malformed, newer and inconsistent archives before writing', async () => {
  const { store, pub, run } = await published()
  await run({
    op: 'draft',
    publicationId: pub.id,
    rateCents: 100,
    showHours: true,
    business: 'Me',
    details: '',
    acceptChanges: false,
  })
  const good = JSON.parse(JSON.stringify(store.backup()))
  const target = new Store(memoryStorage())
  const bad = (mut: (b: any) => void, re: RegExp) => {
    const b = structuredClone(good)
    mut(b)
    assert.throws(
      () => target.restore(b),
      (e: unknown) => e instanceof InputError && re.test(e.message),
    )
  }
  bad((b) => (b.version = 2), /Invalid backup/)
  bad((b) => (b.format = 'other'), /Invalid backup/)
  bad((b) => delete b.entries, /Invalid backup/)
  bad((b) => (b.extra = 1), /Invalid backup/)
  bad((b) => (b.entries[0].clientId = 'ghost'), /unknown client/)
  bad((b) => (b.entries[0].date = '2026-13-01'), /Invalid backup/)
  bad((b) => b.invoices.push({ ...b.invoices[0], id: 'dup' }), /more than one draft/)
  bad((b) => b.invoices[0].claims.push('ghost'), /outside its version/)
  bad((b) => (b.invoices[0].claims = []), /missing claims/)
  bad((b) => (b.invoices[0].amountCents += 10), /invoice totals/)
  bad((b) => b.publications[0].report.rows[0].push('hidden field'), /report columns/)
  bad((b) => b.entries.push(b.entries[0]), /duplicate entry id/)
  assert.throws(() => target.restore(null), InputError)
  assert.equal(target.read().entries.length, 0)
  assert.equal(target.read().clients.length, 0)
})

test('editing work preserves archived values without accepting mutations to them', async () => {
  const { store, run, clientId } = await setup()
  const ticket = await run({ op: 'addColumn', label: 'Ticket', type: 'text' })
  const entry = { clientId, date: '2026-11-01', description: 'Review', minutes: 90 }
  const fields = { [ticket.id]: 'RM-284' }
  const { id } = await run({ op: 'log', entry: { ...entry, fields } })
  await run({ op: 'editColumn', id: ticket.id, label: 'Ticket', archived: true, position: 0 })
  await run({ op: 'update', id, expectedRevision: 1, entry: { ...entry, fields, minutes: 60 } })
  await run({ op: 'update', id, expectedRevision: 2, entry })
  assert.deepEqual(store.read().entries[0].fields, fields)
  await rejects(
    run({ op: 'update', id, expectedRevision: 3, entry: { ...entry, fields: { [ticket.id]: 'new' } } }),
    /archived/,
  )
})
