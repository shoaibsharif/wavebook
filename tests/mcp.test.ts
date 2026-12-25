import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { MCP_CONSENT_VERSION, tools } from '../src/server/mcp'
import { Store, type StoreStorage } from '../src/server/store'
import type { Action } from '../src/lib/types'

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

let reqSeq = 0
async function rpc(
  store: Store,
  method: string,
  params: Record<string, unknown> = {},
  {
    write = true,
    consentVersion = MCP_CONSENT_VERSION,
    omitConsentArg = false,
  }: { write?: boolean; consentVersion?: number; omitConsentArg?: boolean } = {},
) {
  const req = new Request('http://127.0.0.1/api/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++reqSeq, method, params }),
  })
  const res = omitConsentArg ? await tools(req, store, write) : await tools(req, store, write, consentVersion)
  assert.equal(res.status, 200)
  return (await res.json()) as {
    result?: {
      tools?: { name: string }[]
      content?: { type: string; text: string }[]
      isError?: boolean
    }
    error?: { code: number; message: string }
  }
}

async function listToolNames(
  store: Store,
  opts?: { write?: boolean; consentVersion?: number; omitConsentArg?: boolean },
) {
  const body = await rpc(store, 'tools/list', {}, opts)
  return (body.result?.tools ?? []).map((t) => t.name).sort()
}

async function callTool(
  store: Store,
  name: string,
  args: Record<string, unknown> = {},
  opts?: { write?: boolean; consentVersion?: number; omitConsentArg?: boolean },
) {
  const body = await rpc(store, 'tools/call', { name, arguments: args }, opts)
  const text = body.result?.content?.[0]?.text ?? ''
  let data: Record<string, unknown> = { error: body.error?.message }
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>
    } catch {
      data = { error: text }
    }
  }
  return {
    isError: Boolean(body.result?.isError || body.error),
    data,
  }
}

let n = 0
function createStore() {
  const store = new Store(memoryStorage())
  const run = (a: Action) => store.run({ ...a, requestId: `r-${++n}` })
  return { store, run }
}

const ONE_PX_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

test('MCP consent version fails closed to v1 and isolates all expense/estimate/report metadata (Q2, P6-B1)', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-15T12:00:00Z') })
  const { store, run } = createStore()
  const { id: clientId } = await run({ op: 'addClient', name: 'Northstar', rateCents: 10000 })
  const { id: entryId } = await run({
    op: 'logTime',
    entry: { clientId, date: '2026-06-09', minutes: 60, billable: true },
  })
  const { id: claimedExpId } = await run({
    op: 'logExpense',
    expense: {
      date: '2026-06-10',
      vendor: 'Cloudflare',
      category: 'Software & Hosting',
      kind: 'amount',
      amountCents: 5000,
      taxCents: 0,
      clientId,
      billable: true,
    },
  })
  const { id: freeExpId } = await run({
    op: 'logExpense',
    expense: {
      date: '2026-06-11',
      vendor: 'Delta',
      category: 'Travel',
      kind: 'amount',
      amountCents: 12000,
      taxCents: 0,
      clientId,
      billable: true,
    },
  })
  const { id: invId } = await run({ op: 'draftInvoice', clientId, expenseIds: [claimedExpId] })

  // Omitting consentVersion fails closed to v1 (P3-S5).
  assert.equal((await listToolNames(store, { write: true, omitConsentArg: true })).length, 11)

  const v1Read = await listToolNames(store, { write: false, consentVersion: 1 })
  assert.equal(v1Read.length, 7)
  const v1Write = await listToolNames(store, { write: true, consentVersion: 1 })
  assert.equal(v1Write.length, 11)

  const v2Read = await listToolNames(store, { write: false, consentVersion: 2 })
  assert.equal(v2Read.length, 12)
  const v2Write = await listToolNames(store, { write: true, consentVersion: 2 })
  assert.equal(v2Write.length, 20)

  // P6-B1: v1 get_invoice, list_invoices, and get_billing_profile omit all expense/mileage metadata.
  const v1Inv = await callTool(store, 'get_invoice', { id: invId }, { write: false, consentVersion: 1 })
  assert.equal(v1Inv.isError, false)
  assert(!('expenseIds' in v1Inv.data))
  assert(!JSON.stringify(v1Inv.data).includes(claimedExpId))
  assert(!JSON.stringify(v1Inv.data).includes('"kind"'))
  const v1List = await callTool(store, 'list_invoices', {}, { write: false, consentVersion: 1 })
  assert(!('expenseCount' in (v1List.data.invoices as Record<string, unknown>[])[0]))
  const v1Profile = await callTool(store, 'get_billing_profile', {}, { write: false, consentVersion: 1 })
  assert(!('defaultMileageUnit' in v1Profile.data))
  assert(!('defaultMileageRateMills' in v1Profile.data))

  // v2 exposes expenseIds, expenseCount, and mileage defaults.
  const v2Inv = await callTool(store, 'get_invoice', { id: invId }, { write: false, consentVersion: 2 })
  assert.deepEqual(v2Inv.data.expenseIds, [claimedExpId])
  const v2Profile = await callTool(store, 'get_billing_profile', {}, { write: false, consentVersion: 2 })
  assert.equal(v2Profile.data.defaultMileageUnit, 'mi')

  // P6-B1: v1 rejects v2 tools, rejects draft_invoice with expenseIds (leaving freeExp & time unclaimed),
  // and rejects update_invoice_draft with expenseIds (leaving claimedExp claimed).
  assert.equal((await callTool(store, 'list_expenses', {}, { write: true, consentVersion: 1 })).isError, true)
  const v1DraftWithExp = await callTool(
    store,
    'draft_invoice',
    { clientId, expenseIds: [freeExpId] },
    { write: true, consentVersion: 1 },
  )
  assert.equal(v1DraftWithExp.isError, true)
  assert.equal(store.read().expenses.find((e) => e.id === freeExpId)?.invoiceId, null)
  assert.equal(store.read().entries.find((e) => e.id === entryId)?.invoiceId, null)

  const v1EditWithExp = await callTool(
    store,
    'update_invoice_draft',
    { id: invId, expectedRevision: 1, expenseIds: [] },
    { write: true, consentVersion: 1 },
  )
  assert.equal(v1EditWithExp.isError, true)
  assert.equal(store.read().expenses.find((e) => e.id === claimedExpId)?.invoiceId, invId)

  // C-S5: Successful v1 write omits expenseIds from response.
  const v1NoteEdit = await callTool(
    store,
    'update_invoice_draft',
    { id: invId, expectedRevision: 1, notes: 'Updated by v1 client' },
    { write: true, consentVersion: 1 },
  )
  assert.equal(v1NoteEdit.isError, false)
  assert(!('expenseIds' in v1NoteEdit.data))

  // A-1: v1 update_invoice_draft rejects dropping/unlinking expense lines, and preserves kind/expenseId by id when retained.
  const v1Lines = (v1Inv.data.design as { lineItems: Record<string, unknown>[] }).lineItems
  const v1MissingId = await callTool(
    store,
    'update_invoice_draft',
    {
      id: invId,
      expectedRevision: 2,
      lineItems: [{ title: 'Replaced without id', quantity: 1, rateCents: 10000 }],
    },
    { write: true, consentVersion: 1 },
  )
  assert.equal(v1MissingId.isError, true)
  assert.match(String(v1MissingId.data.error), /reconnect/i)

  const v1KeepExpLine = await callTool(
    store,
    'update_invoice_draft',
    {
      id: invId,
      expectedRevision: 2,
      lineItems: [
        { id: 'custom_v1', title: 'Consulting fee', quantity: 1, rateCents: 20000 },
        {
          id: String(v1Lines[0].id),
          title: String(v1Lines[0].title),
          description: String(v1Lines[0].description ?? ''),
          quantity: Number(v1Lines[0].quantity),
          unit: String(v1Lines[0].unit ?? ''),
          rateCents: Number(v1Lines[0].rateCents),
          taxable: Boolean(v1Lines[0].taxable),
        },
      ],
    },
    { write: true, consentVersion: 1 },
  )
  assert.equal(v1KeepExpLine.isError, false)
  assert(!('expenseIds' in v1KeepExpLine.data))
  const afterV1 = store.read().invoices.find((i) => i.id === invId)!
  assert.equal(afterV1.design.lineItems[1].kind, 'expense')
  assert.equal(afterV1.design.lineItems[1].expenseId, claimedExpId)

  // Releasing claimedExpId now drops the expense line cleanly (no orphan charge left behind).
  await run({ op: 'editDraft', id: invId, expectedRevision: 3, expenseIds: [] })
  const afterRelease = store.read().invoices.find((i) => i.id === invId)!
  assert.equal(afterRelease.design.lineItems.length, 1)
  assert.equal(afterRelease.design.lineItems[0].title, 'Consulting fee')

  // A-1b: v2 update_invoice_draft also prevents unlinking or silently dropping claimed expense lines.
  const v2DraftRes = await callTool(store, 'draft_invoice', {
    clientId,
    expenseIds: [freeExpId],
    requestId: 'a1b-v2-draft',
  })
  assert.equal(v2DraftRes.isError, false)
  const v2InvId = String(v2DraftRes.data.id)
  const v2Full = await callTool(store, 'get_invoice', { id: v2InvId })
  const v2ExpLine = (v2Full.data.design as { lineItems: Record<string, unknown>[] }).lineItems[0]

  // 1) Missing id on claimed expense line -> rejected.
  const v2NoId = await callTool(store, 'update_invoice_draft', {
    id: v2InvId,
    expectedRevision: 1,
    lineItems: [
      { title: 'Consulting', quantity: 1, rateCents: 20000 },
      { title: String(v2ExpLine.title), quantity: 1, rateCents: Number(v2ExpLine.rateCents), taxable: false },
    ],
  })
  assert.equal(v2NoId.isError, true)
  assert.match(String(v2NoId.data.error), /Keep the id of each claimed expense line/)

  // 2) Omitting claimed expense line without releasing expenseIds -> rejected.
  const v2Omitted = await callTool(store, 'update_invoice_draft', {
    id: v2InvId,
    expectedRevision: 1,
    lineItems: [{ id: 'custom_only', title: 'Consulting', quantity: 1, rateCents: 20000 }],
  })
  assert.equal(v2Omitted.isError, true)
  assert.match(String(v2Omitted.data.error), /Keep the id of each claimed expense line/)

  // 3) Keeping expense line id while releasing expenseIds in the same call -> rejected (no double billing).
  const v2KeepAndRelease = await callTool(store, 'update_invoice_draft', {
    id: v2InvId,
    expectedRevision: 1,
    expenseIds: [],
    lineItems: [
      { id: 'custom_only', title: 'Consulting', quantity: 1, rateCents: 20000 },
      {
        id: String(v2ExpLine.id),
        title: String(v2ExpLine.title),
        quantity: 1,
        rateCents: Number(v2ExpLine.rateCents),
        taxable: false,
      },
    ],
  })
  assert.equal(v2KeepAndRelease.isError, true)
  assert.match(String(v2KeepAndRelease.data.error), /unclaimed expense/)
  assert.equal(store.read().expenses.find((e) => e.id === freeExpId)?.invoiceId, v2InvId)

  // 4) Dropping the expense line AND releasing it together succeeds cleanly.
  const v2DropAndRelease = await callTool(store, 'update_invoice_draft', {
    id: v2InvId,
    expectedRevision: 1,
    expenseIds: [],
    lineItems: [{ id: 'custom_only', title: 'Consulting', quantity: 1, rateCents: 20000 }],
  })
  assert.equal(v2DropAndRelease.isError, false)
  assert.deepEqual(v2DropAndRelease.data.expenseIds, [])
  assert.equal(store.read().expenses.find((e) => e.id === freeExpId)?.invoiceId, null)
})

test('MCP draft_invoice enforces the full S20 truth table and P3-B1 raw-argument idempotency', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-15T12:00:00Z') })
  const { store, run } = createStore()
  const { id: clientId } = await run({ op: 'addClient', name: 'Northstar', rateCents: 10000 })
  const { id: projA } = await run({ op: 'addProject', clientId, name: 'Alpha' })
  const { id: projB } = await run({ op: 'addProject', clientId, name: 'Beta' })

  async function addEntry(projectId: string, date: string, minutes = 60) {
    return (await run({ op: 'logTime', entry: { clientId, projectId, date, minutes, billable: true } })).id
  }
  async function addExpense(vendor: string, amountCents = 2500) {
    return (
      await run({
        op: 'logExpense',
        expense: {
          date: '2026-06-10',
          vendor,
          category: 'Travel',
          kind: 'amount',
          amountCents,
          taxCents: 0,
          clientId,
          billable: true,
        },
      })
    ).id
  }

  // Row 1: empty arrays & conflicting combinations rejected cleanly (S20, C-S7).
  const e1 = await addEntry(projA, '2026-06-05')
  const x1 = await addExpense('Flight 1')
  for (const [label, args] of [
    ['entryIds empty', { clientId, entryIds: [] }],
    ['expenseIds empty', { clientId, expenseIds: [] }],
    ['both empty', { clientId, entryIds: [], expenseIds: [] }],
    ['entryIds + filters', { clientId, entryIds: [e1], from: '2026-06-01' }],
    [
      'lineItems + entryIds',
      { clientId, entryIds: [e1], lineItems: [{ title: 'A', quantity: 1, rateCents: 100 }] },
    ],
    [
      'lineItems + filters',
      { clientId, from: '2026-06-01', lineItems: [{ title: 'A', quantity: 1, rateCents: 100 }] },
    ],
    [
      'lineItems + expenseIds',
      { clientId, expenseIds: [x1], lineItems: [{ title: 'A', quantity: 1, rateCents: 100 }] },
    ],
    ['expenseIds-only with format', { clientId, expenseIds: [x1], format: 'detailed' }],
    ['expenseIds-only with explicitRateCents', { clientId, expenseIds: [x1], explicitRateCents: 5000 }],
  ] as [string, Record<string, unknown>][]) {
    const res = await callTool(store, 'draft_invoice', args)
    assert.equal(res.isError, true, label)
  }

  // Row 1b: custom lineItems alone leaves unbilled time e1 and unbilled expense x1 untouched (C-S7).
  const customOnly = await callTool(store, 'draft_invoice', {
    clientId,
    lineItems: [{ title: 'Advisory retainer', quantity: 1, rateCents: 50000 }],
    requestId: 's20-custom-only',
  })
  assert.equal(customOnly.isError, false)
  assert.deepEqual(customOnly.data.entryIds, [])
  assert.deepEqual(customOnly.data.expenseIds, [])
  assert.equal(store.read().entries.find((e) => e.id === e1)?.invoiceId, null)
  assert.equal(store.read().expenses.find((e) => e.id === x1)?.invoiceId, null)

  // Row 2: expenseIds only -> claims ONLY expense, does NOT auto-claim unbilled time e1.
  const expOnly = await callTool(store, 'draft_invoice', {
    clientId,
    expenseIds: [x1],
    requestId: 's20-exp-only',
  })
  assert.equal(expOnly.isError, false)
  assert.deepEqual(expOnly.data.entryIds, [])
  assert.deepEqual(expOnly.data.expenseIds, [x1])
  assert.equal(store.read().entries.find((e) => e.id === e1)?.invoiceId, null)

  // Row 3: entryIds only -> claims ONLY time, leaves unbilled expense x2 untouched.
  const x2 = await addExpense('Flight 2')
  const timeOnly = await callTool(store, 'draft_invoice', {
    clientId,
    entryIds: [e1],
    requestId: 's20-time-only',
  })
  assert.equal(timeOnly.isError, false)
  assert.deepEqual(timeOnly.data.entryIds, [e1])
  assert.deepEqual(timeOnly.data.expenseIds, [])
  assert.equal(store.read().expenses.find((e) => e.id === x2)?.invoiceId, null)

  // Row 4: both entryIds + expenseIds -> claims both atomically.
  const e2 = await addEntry(projA, '2026-06-06')
  const bothExplicit = await callTool(store, 'draft_invoice', {
    clientId,
    entryIds: [e2],
    expenseIds: [x2],
    requestId: 's20-both',
  })
  assert.equal(bothExplicit.isError, false)
  assert.deepEqual(bothExplicit.data.entryIds, [e2])
  assert.deepEqual(bothExplicit.data.expenseIds, [x2])

  // Row 5: time filters (from/to/projectIds) + expenseIds isolate each exclusion predicate independently (C-B1).
  const e3 = await addEntry(projA, '2026-06-08')
  const otherProject = await addEntry(projB, '2026-06-08')
  const tooLate = await addEntry(projA, '2026-06-20')
  const tooEarly = await addEntry(projA, '2026-05-31')
  const x3 = await addExpense('Hotel 3')
  const filteredArgs = {
    clientId,
    from: '2026-06-01',
    to: '2026-06-10',
    projectIds: [projA],
    expenseIds: [x3],
    requestId: 's20-filtered',
  }
  const filtered = await callTool(store, 'draft_invoice', filteredArgs)
  assert.equal(filtered.isError, false)
  assert.deepEqual(filtered.data.entryIds, [e3])
  assert.deepEqual(filtered.data.expenseIds, [x3])
  for (const excludedId of [otherProject, tooLate, tooEarly]) {
    assert.equal(store.read().entries.find((e) => e.id === excludedId)?.invoiceId, null)
  }

  // P3-B1: Reusing requestId with widened dates, widened projectIds, or dropped filters MUST conflict!
  for (const [label, mutated] of [
    ['widened to date', { ...filteredArgs, to: '2026-06-30' }],
    ['widened projectIds', { ...filteredArgs, projectIds: [projA, projB] }],
    ['dropped filters', { clientId, expenseIds: [x3], requestId: 's20-filtered' }],
  ] as [string, Record<string, unknown>][]) {
    const conflict = await callTool(store, 'draft_invoice', mutated)
    assert.equal(conflict.isError, true, `expected conflict for ${label}`)
    assert.match(String(conflict.data.error), /already used/, label)
  }

  // P3-B1: Valid retry with IDENTICAL raw args replays cleanly even after midnight, billing edit, and issuing!
  t.mock.timers.tick(86_400_000)
  await run({ op: 'updateBilling', billing: { defaultNotes: 'Changed after draft' } })
  await addEntry(projA, '2026-06-09')
  await run({ op: 'issueInvoice', id: String(filtered.data.id) })
  const replayedAfterMutations = await callTool(store, 'draft_invoice', filteredArgs)
  assert.equal(replayedAfterMutations.isError, false)
  assert.equal(replayedAfterMutations.data.id, filtered.data.id)

  // Row 6: both entryIds & expenseIds omitted -> claims all 4 remaining eligible unbilled client entries.
  const allRemaining = await callTool(store, 'draft_invoice', { clientId, requestId: 's20-all-time' })
  assert.equal(allRemaining.isError, false)
  assert.equal((allRemaining.data.entryIds as string[]).length, 4)
  assert.deepEqual(allRemaining.data.expenseIds, [])
})

test('MCP expense CRUD handles mileage precision, P3-B2 mileage null semantics, full pagination, and P3-B1 retries', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-15T12:00:00Z') })
  const { store, run } = createStore()
  const { id: clientId } = await run({ op: 'addClient', name: 'Northstar', rateCents: 10000 })
  const { id: projectId } = await run({ op: 'addProject', clientId, name: 'Launch' })

  // Reject mixed amountCents + mileage and non-zero tax on mileage (valid base args).
  const badBoth = await callTool(store, 'log_expense', {
    vendor: 'Trip',
    category: 'Mileage',
    amountCents: 1000,
    mileage: { distanceHundredths: 12000, unit: 'mi', rateMills: 725 },
  })
  assert.equal(badBoth.isError, true)
  assert.match(String(badBoth.data.error), /not both/)

  const badTax = await callTool(store, 'log_expense', {
    vendor: 'Trip',
    category: 'Mileage',
    taxCents: 100,
    mileage: { distanceHundredths: 12000, unit: 'mi', rateMills: 725 },
  })
  assert.equal(badTax.isError, true)
  assert.match(String(badTax.data.error), /cannot include tax/)

  // Log mileage expense with omitted date; verify midnight replay succeeds cleanly (P3-B1).
  const mileageArgs = {
    requestId: 'exp-req-1',
    vendor: 'Onsite visit',
    category: 'Mileage',
    mileage: { distanceHundredths: 12000, unit: 'mi', rateMills: 725 },
    clientId,
    projectId,
  }
  const logged = await callTool(store, 'log_expense', mileageArgs)
  assert.equal(logged.isError, false)
  assert.equal(logged.data.amountCents, 8700)
  assert.equal(logged.data.status, 'unbilled')
  assert.equal(logged.data.displayStatus, 'unbilled')
  t.mock.timers.tick(86_400_000) // Advance past midnight
  assert.deepEqual((await callTool(store, 'log_expense', mileageArgs)).data, logged.data)
  assert.match(
    String((await callTool(store, 'log_expense', { ...mileageArgs, vendor: 'Different' })).data.error),
    /already used/,
  )

  // P3-B2: update_expense with mileage: null preserves existing tax and is a no-op on non-mileage expenses.
  const stdLogged = await callTool(store, 'log_expense', {
    date: '2026-06-11',
    vendor: 'Fastmail',
    category: 'Software & Hosting',
    amountCents: 5000,
    taxCents: 400,
  })
  const stdId = String(stdLogged.data.id)
  const noopNullMileage = await callTool(store, 'update_expense', {
    id: stdId,
    expectedRevision: 1,
    mileage: null,
    description: 'Kept cash expense',
  })
  assert.equal(noopNullMileage.isError, false)
  assert.equal(noopNullMileage.data.amountCents, 5000)
  assert.equal(noopNullMileage.data.taxCents, 400)
  const repricePreserveTax = await callTool(store, 'update_expense', {
    id: stdId,
    expectedRevision: 2,
    mileage: null,
    amountCents: 6000,
  })
  assert.equal(repricePreserveTax.isError, false)
  assert.equal(repricePreserveTax.data.amountCents, 6000)
  assert.equal(repricePreserveTax.data.taxCents, 400)

  // Omitted vs null: clearing clientId while effective billable is true fails.
  const expId = String(logged.data.id)
  const badClear = await callTool(store, 'update_expense', {
    id: expId,
    expectedRevision: 1,
    clientId: null,
    projectId: null,
  })
  assert.equal(badClear.isError, true)
  assert.match(String(badClear.data.error), /Assign a client/)

  // Add unbilled USD + non-billable EUR expenses and claim expId so both unbilledCents & billedCents > 0 (P6-S3, C-S6).
  await callTool(store, 'log_expense', {
    date: '2026-06-13',
    vendor: 'Airport taxi',
    category: 'Travel',
    amountCents: 3000,
    clientId,
    billable: true,
  })
  await callTool(store, 'log_expense', {
    date: '2026-06-12',
    vendor: 'Euro Host',
    category: 'Software & Hosting',
    amountCents: 9900,
    currency: 'EUR',
  })
  const draftRes = await callTool(store, 'draft_invoice', {
    clientId,
    expenseIds: [expId],
    requestId: 'claim-for-pagination',
  })
  const expectedTotals = {
    USD: { count: 3, totalCents: 17700, taxCents: 400, unbilledCents: 3000, billedCents: 8700 },
    EUR: { count: 1, totalCents: 9900, taxCents: 0, unbilledCents: 0, billedCents: 0 },
  }
  const seenIds: string[] = []
  for (let offset = 0; offset < 4; offset++) {
    const p = await callTool(store, 'list_expenses', { limit: 1, offset })
    assert.equal(p.isError, false)
    assert.equal(p.data.totalCount, 4)
    assert.equal(p.data.truncated, offset < 3)
    assert.equal(p.data.nextOffset, offset < 3 ? offset + 1 : null)
    assert.deepEqual(p.data.totalsByCurrency, expectedTotals)
    const row = (p.data.expenses as Record<string, unknown>[])[0]
    assert(typeof row.status === 'string' && typeof row.displayStatus === 'string')
    seenIds.push(String(row.id))
  }
  assert.equal(new Set(seenIds).size, 4)

  // Partial lock + subset release + idempotent remove_expense retry after deletion (P3-B1).
  const metaOk = await callTool(store, 'update_expense', {
    id: expId,
    expectedRevision: 1,
    description: 'Updated receipt note',
  })
  assert.equal(metaOk.isError, false)
  const releaseReq = {
    id: String(draftRes.data.id),
    expectedRevision: 1,
    expenseIds: [],
    requestId: 'release-and-issue',
  }
  const released = await callTool(store, 'update_invoice_draft', releaseReq)
  assert.equal(released.isError, false)
  // Issuing draft afterwards still allows idempotent replay of update_invoice_draft!
  await run({ op: 'issueInvoice', id: String(draftRes.data.id) })
  assert.equal((await callTool(store, 'update_invoice_draft', releaseReq)).isError, false)

  const rmArgs = { id: expId, expectedRevision: 2, requestId: 'rm-exp-1' }
  const removed = await callTool(store, 'remove_expense', rmArgs)
  assert.equal(removed.isError, false)
  assert.equal(removed.data.removed, true)
  // Retry remove_expense after deletion still succeeds cleanly!
  assert.deepEqual((await callTool(store, 'remove_expense', rmArgs)).data, removed.data)
})

test('MCP estimates default validUntil, omit logoDataUrl/tokens, and report summaries return exact metrics without href', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-15T12:00:00Z') })
  const { store, run } = createStore()
  await run({ op: 'updateBilling', billing: { logoDataUrl: ONE_PX_PNG, defaultEstimateValidDays: 45 } })
  const { id: clientId } = await run({ op: 'addClient', name: 'Northstar', rateCents: 10000 })

  // P3-S2 & C-N1: Omitting both validUntil and issueDate preserves non-default defaultEstimateValidDays (2026-07-30).
  const defaultEst = await callTool(store, 'draft_estimate', {
    requestId: 'est-default-expiry',
    clientId,
    lineItems: [{ title: 'Phase 1', quantity: 5, unit: 'hrs', rateCents: 15000, taxable: true }],
  })
  assert.equal(defaultEst.isError, false)
  assert.equal(defaultEst.data.validUntil, '2026-07-30')
  assert.equal(defaultEst.data.activeLink, false)

  // Owner creates share link — MCP must NEVER leak raw token or logoDataUrl (P6-S5).
  const estId = String(defaultEst.data.id)
  const { token } = await run({ op: 'estimateLink', id: estId })
  assert(token)
  const listEst = await callTool(store, 'list_estimates', { status: 'sent' })
  assert.equal((listEst.data.estimates as unknown[]).length, 1)
  assert.equal((listEst.data.estimates as Record<string, unknown>[])[0].activeLink, true)
  assert(!JSON.stringify(listEst.data).includes(token))

  const getEst = await callTool(store, 'get_estimate', { id: estId })
  assert.equal(getEst.isError, false)
  assert.equal(getEst.data.validUntil, '2026-07-30')
  assert.equal((getEst.data.design as Record<string, unknown>).hasLogo, true)
  assert(!('logoDataUrl' in (getEst.data.design as Record<string, unknown>)))
  assert(!JSON.stringify(getEst.data).includes(token))

  // Build live income + claimed expense for exact P&L & Expense Details report assertions (P6-S4/S5).
  const { id: expId } = await run({
    op: 'logExpense',
    expense: {
      date: '2026-06-05',
      vendor: 'Onsite trip',
      category: 'Mileage',
      kind: 'mileage',
      mileage: { distanceHundredths: 12000, unit: 'mi', rateMills: 725 },
      clientId,
      billable: true,
    },
  })
  const { id: invId } = await run({
    op: 'draftInvoice',
    clientId,
    design: {
      lineItems: [
        { id: 'l1', title: 'Consulting', description: '', quantity: 5, unit: 'hrs', rateCents: 10000 },
      ],
    },
  })
  await run({ op: 'issueInvoice', id: invId })
  await run({
    op: 'recordPayment',
    invoiceId: invId,
    amountCents: 50000,
    paidAt: '2026-06-10',
    method: 'card',
  })
  await run({ op: 'draftInvoice', clientId, expenseIds: [expId] })

  // Invalid invoice status rejected by P3-S7 enum validation.
  assert.equal(
    (await callTool(store, 'get_report_summary', { kind: 'invoice-details', status: 'bogus' })).isError,
    true,
  )

  const pnl = await callTool(store, 'get_report_summary', {
    kind: 'profit-and-loss',
    from: '2026-01-01',
    to: '2026-12-31',
    compare: 'prior',
  })
  assert.equal(pnl.isError, false)
  assert.doesNotMatch(JSON.stringify(pnl.data), /NaN|Infinity/)
  assert.deepEqual(
    (pnl.data.summary as { value: string }[]).map((s) => s.value),
    ['$500.00', '$87.00', '$413.00', '82.6%'],
  )

  // Claimed expense row in Expense Details includes invoiceId while stripping href, and maxRows truncates cleanly (P6-S5, C-S6).
  await run({
    op: 'logExpense',
    expense: {
      date: '2026-06-06',
      vendor: 'Linear',
      category: 'Software & Hosting',
      kind: 'amount',
      amountCents: 1600,
      taxCents: 0,
    },
  })
  const expRptTrunc = await callTool(store, 'get_report_summary', {
    kind: 'expense-details',
    from: '',
    to: '',
    maxRows: 1,
  })
  assert.equal(expRptTrunc.isError, false)
  assert.equal(expRptTrunc.data.rowCount, 2)
  assert.equal(expRptTrunc.data.truncated, true)
  assert.equal((expRptTrunc.data.rows as unknown[]).length, 1)

  const expRpt = await callTool(store, 'get_report_summary', {
    kind: 'expense-details',
    from: '',
    to: '',
    maxRows: 10,
  })
  assert.equal(expRpt.isError, false)
  const claimedRow = (expRpt.data.rows as Record<string, unknown>[]).find(
    (r) => typeof r.invoiceId === 'string',
  )
  assert(claimedRow)
  assert(!('href' in claimedRow))
})

test('MCP strictly isolates payment URLs, portal links, email settings, and reminder controls (B8)', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-15T12:00:00Z') })
  const { store, run } = createStore()
  const { id: clientId } = await run({
    op: 'addClient',
    name: 'Northstar',
    email: 'ap@northstar.example',
    rateCents: 10000,
  })
  const { token: portalToken } = await run({ op: 'clientPortalLink', id: clientId })
  assert(portalToken)

  await run({
    op: 'updateBilling',
    billing: {
      defaultPaymentUrl: 'https://buy.stripe.com/test_default_secret',
      emailFrom: 'billing@studio.example',
      emailReplyTo: 'owner@studio.example',
      reminders: { enabled: true, daysAfterDue: [7, 14], sendHourLocal: 9 },
    },
  })

  const { id: invId } = await run({
    op: 'draftInvoice',
    clientId,
    paymentLinkMode: 'custom',
    paymentUrl: 'https://pay.wise.com/custom-invoice',
    design: {
      lineItems: [{ id: 'l1', title: 'Audit', description: '', quantity: 1, unit: '', rateCents: 25000 }],
    },
  })
  const { id: issuedInvId } = await run({
    op: 'draftInvoice',
    clientId,
    paymentLinkMode: 'custom',
    paymentUrl: 'https://pay.wise.com/issued-custom',
    design: {
      lineItems: [{ id: 'l2', title: 'Retainer', description: '', quantity: 1, unit: '', rateCents: 30000 }],
    },
  })
  await run({ op: 'issueInvoice', id: issuedInvId })
  await run({ op: 'setInvoiceRemindersPaused', id: issuedInvId, paused: true })
  const { id: estId } = await run({
    op: 'draftEstimate',
    clientId,
    design: {
      issueDate: '2026-06-10',
      dueDate: '2026-07-10',
      lineItems: [{ id: 'e1', title: 'Proposal', description: '', quantity: 1, unit: '', rateCents: 40000 }],
    },
  })
  await run({ op: 'sendEstimate', id: estId })
  await run({
    op: 'logExpense',
    expense: {
      kind: 'amount',
      date: '2026-06-11',
      vendor: 'Cloud Host',
      category: 'Software & Hosting',
      description: 'Hosting',
      amountCents: 1200,
      clientId,
      projectId: null,
      billable: true,
    },
  })

  // Zero portal, email, payment link, or reminder tools exist in MCP v1 or v2.
  for (const consentVersion of [1, 2]) {
    const toolNames = await listToolNames(store, { write: true, consentVersion })
    for (const name of toolNames) {
      assert.doesNotMatch(
        name,
        /portal|email|reminder|payment_url|send/i,
        `v${consentVersion} exposed ${name}`,
      )
    }
  }

  // All MCP read endpoints strip Milestone 4 fields and never leak portal tokens, payment URLs, or email config.
  const leakedSecrets = [
    portalToken,
    'stripe.com',
    'pay.wise.com',
    'billing@studio.example',
    'owner@studio.example',
    'defaultPaymentUrl',
    'paymentLinkMode',
    'paymentUrl',
    'remindersPaused',
    'activePortalLink',
    'emailFrom',
    'emailReplyTo',
  ]
  for (const consentVersion of [1, 2]) {
    const readChecks: [string, Record<string, unknown>][] = [
      ['list_clients', {}],
      ['list_projects', {}],
      ['list_services', {}],
      ['list_time', {}],
      ['get_billing_profile', {}],
      ['list_invoices', {}],
      ['get_invoice', { id: issuedInvId }],
      ...(consentVersion === 2
        ? ([
            ['list_expenses', {}],
            ['list_estimates', {}],
            ['get_estimate', { id: estId }],
            ['get_report_summary', { kind: 'profit-and-loss', from: '2026-01-01', to: '2026-12-31' }],
            ['get_report_summary', { kind: 'invoice-details', from: '2026-01-01', to: '2026-12-31' }],
          ] as [string, Record<string, unknown>][])
        : []),
    ]
    for (const [toolName, args] of readChecks) {
      const res = await callTool(store, toolName, args, { write: false, consentVersion })
      assert.equal(res.isError, false, `${toolName} v${consentVersion} failed`)
      // Slice C N-5: Ensure list read checks are non-empty so field stripping is genuinely exercised.
      if (toolName === 'list_clients') assert((res.data.clients as unknown[]).length > 0)
      if (toolName === 'list_invoices') assert((res.data.invoices as unknown[]).length > 0)
      if (toolName === 'list_estimates') assert((res.data.estimates as unknown[]).length > 0)
      if (toolName === 'list_expenses') assert((res.data.expenses as unknown[]).length > 0)
      const body = JSON.stringify(res.data)
      for (const secret of leakedSecrets) {
        assert(!body.includes(secret), `${toolName} v${consentVersion} leaked ${secret}`)
      }
    }
  }

  // MCP write schemas reject paymentUrl, paymentLinkMode, remindersPaused, and email fields via strictObject,
  // naming the unrecognized key and creating zero invoices, while identical positive control calls succeed.
  const invoiceCountBefore = store.read().invoices.length
  const baseDraftArgs = {
    clientId,
    lineItems: [{ title: 'Work', quantity: 1, rateCents: 1000 }],
  }
  const forbiddenDraftPayloads: [string, Record<string, unknown>][] = [
    ['paymentUrl', { paymentUrl: 'https://evil.example/pay' }],
    ['paymentLinkMode', { paymentLinkMode: 'custom' }],
    ['remindersPaused', { remindersPaused: true }],
    ['emailFrom', { emailFrom: 'spoof@evil.example' }],
  ]
  for (const [key, extra] of forbiddenDraftPayloads) {
    const res = await callTool(store, 'draft_invoice', { ...baseDraftArgs, ...extra })
    assert.equal(res.isError, true, `expected rejection for ${key} on draft_invoice`)
    assert.match(String(res.data.error), new RegExp(key), `error should identify ${key}`)
  }
  assert.equal(store.read().invoices.length, invoiceCountBefore)
  const draftControl = await callTool(store, 'draft_invoice', {
    ...baseDraftArgs,
    requestId: 'mcp-b8-draft-control',
  })
  assert.equal(draftControl.isError, false)
  assert.equal(store.read().invoices.length, invoiceCountBefore + 1)

  const forbiddenUpdatePayloads: [string, Record<string, unknown>][] = [
    ['paymentUrl', { paymentUrl: 'https://evil.example/pay' }],
    ['paymentLinkMode', { paymentLinkMode: 'none' }],
    ['remindersPaused', { remindersPaused: false }],
    ['emailFrom', { emailFrom: 'spoof@evil.example' }],
  ]
  for (const [key, extra] of forbiddenUpdatePayloads) {
    const res = await callTool(store, 'update_invoice_draft', {
      id: invId,
      expectedRevision: 1,
      ...extra,
    })
    assert.equal(res.isError, true, `expected rejection for ${key} on update_invoice_draft`)
    assert.match(String(res.data.error), new RegExp(key), `error should identify ${key}`)
  }
  const updateControl = await callTool(store, 'update_invoice_draft', {
    id: invId,
    expectedRevision: 1,
    notes: 'Positive control update',
  })
  assert.equal(updateControl.isError, false)

  // Original payment URL and remindersPaused remain completely untouched after rejected MCP attempts and positive control.
  const unchanged = store.read().invoices.find((i) => i.id === invId)!
  assert.equal(unchanged.paymentLinkMode, 'custom')
  assert.equal(unchanged.paymentUrl, 'https://pay.wise.com/custom-invoice')
  assert.equal(unchanged.design.notes, 'Positive control update')
  assert.equal(store.read().invoices.find((i) => i.id === issuedInvId)?.remindersPaused, true)
})
