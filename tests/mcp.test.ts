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

  // Row 1: empty arrays & conflicting combinations rejected cleanly.
  const e1 = await addEntry(projA, '2026-06-05')
  const x1 = await addExpense('Flight 1')
  for (const [label, args] of [
    ['entryIds empty', { clientId, entryIds: [] }],
    ['expenseIds empty', { clientId, expenseIds: [] }],
    ['both empty', { clientId, entryIds: [], expenseIds: [] }],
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

  // Row 5: time filters (from/to/projectIds) + expenseIds -> claims filtered time + expense only.
  const e3 = await addEntry(projA, '2026-06-08')
  const e4 = await addEntry(projB, '2026-06-20')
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
  assert.equal(store.read().entries.find((e) => e.id === e4)?.invoiceId, null)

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

  // Row 6: both entryIds & expenseIds omitted -> claims all remaining eligible unbilled client time.
  const allRemaining = await callTool(store, 'draft_invoice', { clientId, requestId: 's20-all-time' })
  assert.equal(allRemaining.isError, false)
  assert.equal((allRemaining.data.entryIds as string[]).length, 2)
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

  // Third expense in EUR + claim expId so billedCents > 0 in totalsByCurrency across full pagination walk (P6-S3).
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
    USD: { count: 2, totalCents: 14700, taxCents: 400, unbilledCents: 0, billedCents: 8700 },
    EUR: { count: 1, totalCents: 9900, taxCents: 0, unbilledCents: 0, billedCents: 0 },
  }
  const seenIds: string[] = []
  for (let offset = 0; offset < 3; offset++) {
    const p = await callTool(store, 'list_expenses', { limit: 1, offset })
    assert.equal(p.isError, false)
    assert.equal(p.data.totalCount, 3)
    assert.equal(p.data.truncated, offset < 2)
    assert.equal(p.data.nextOffset, offset < 2 ? offset + 1 : null)
    assert.deepEqual(p.data.totalsByCurrency, expectedTotals)
    const row = (p.data.expenses as Record<string, unknown>[])[0]
    assert(typeof row.status === 'string' && typeof row.displayStatus === 'string')
    seenIds.push(String(row.id))
  }
  assert.equal(new Set(seenIds).size, 3)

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
  await run({ op: 'updateBilling', billing: { logoDataUrl: ONE_PX_PNG, defaultEstimateValidDays: 30 } })
  const { id: clientId } = await run({ op: 'addClient', name: 'Northstar', rateCents: 10000 })

  // P3-S2: Omitting both validUntil and issueDate preserves defaultEstimateValidDays (2026-07-15).
  const defaultEst = await callTool(store, 'draft_estimate', {
    requestId: 'est-default-expiry',
    clientId,
    lineItems: [{ title: 'Phase 1', quantity: 5, unit: 'hrs', rateCents: 15000, taxable: true }],
  })
  assert.equal(defaultEst.isError, false)
  assert.equal(defaultEst.data.validUntil, '2026-07-15')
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
  assert.equal(getEst.data.validUntil, '2026-07-15')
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

  // Claimed expense row in Expense Details includes invoiceId while stripping href (P6-S5).
  const expRpt = await callTool(store, 'get_report_summary', {
    kind: 'expense-details',
    from: '',
    to: '',
    maxRows: 10,
  })
  assert.equal(expRpt.isError, false)
  const firstRow = (expRpt.data.rows as Record<string, unknown>[])[0]
  assert(typeof firstRow.invoiceId === 'string')
  assert(!('href' in firstRow))
})
