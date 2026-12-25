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

let reqSeq = 0
async function rpc(
  store: Store,
  method: string,
  params: Record<string, unknown> = {},
  { write = true, consentVersion = MCP_CONSENT_VERSION } = {},
) {
  const req = new Request('http://127.0.0.1/api/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++reqSeq, method, params }),
  })
  const res = await tools(req, store, write, consentVersion)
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

async function listToolNames(store: Store, opts?: { write?: boolean; consentVersion?: number }) {
  const body = await rpc(store, 'tools/list', {}, opts)
  return (body.result?.tools ?? []).map((t) => t.name).sort()
}

async function callTool(
  store: Store,
  name: string,
  args: Record<string, unknown> = {},
  opts?: { write?: boolean; consentVersion?: number },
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

test('MCP consent version gates expenses, estimates, and reports cleanly (Q2)', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-15T12:00:00Z') })
  const { store, run } = createStore()
  const { id: clientId } = await run({ op: 'addClient', name: 'Northstar', rateCents: 10000 })
  const { id: expenseId } = await run({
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
  const { id: invId } = await run({ op: 'draftInvoice', clientId, expenseIds: [expenseId] })

  const v1Read = await listToolNames(store, { write: false, consentVersion: 1 })
  assert.equal(v1Read.length, 7)
  assert(!v1Read.includes('list_expenses'))
  assert(!v1Read.includes('list_estimates'))
  assert(!v1Read.includes('get_report_summary'))

  const v1Write = await listToolNames(store, { write: true, consentVersion: 1 })
  assert.equal(v1Write.length, 11)
  assert(!v1Write.includes('log_expense'))
  assert(!v1Write.includes('draft_estimate'))

  const v2Read = await listToolNames(store, { write: false, consentVersion: 2 })
  assert.equal(v2Read.length, 12)
  for (const name of ['list_expenses', 'get_expense', 'list_estimates', 'get_estimate', 'get_report_summary'])
    assert(v2Read.includes(name), name)

  const v2Write = await listToolNames(store, { write: true, consentVersion: 2 })
  assert.equal(v2Write.length, 20)
  for (const name of ['log_expense', 'update_expense', 'remove_expense', 'draft_estimate'])
    assert(v2Write.includes(name), name)

  // v1 omits expenseIds/expenseCount from invoice responses
  const v1Inv = await callTool(store, 'get_invoice', { id: invId }, { write: false, consentVersion: 1 })
  assert.equal(v1Inv.isError, false)
  assert(!('expenseIds' in v1Inv.data))
  const v1List = await callTool(store, 'list_invoices', {}, { write: false, consentVersion: 1 })
  assert(!('expenseCount' in (v1List.data.invoices as Record<string, unknown>[])[0]))

  // v2 exposes expenseIds/expenseCount
  const v2Inv = await callTool(store, 'get_invoice', { id: invId }, { write: false, consentVersion: 2 })
  assert.deepEqual(v2Inv.data.expenseIds, [expenseId])
  const v2List = await callTool(store, 'list_invoices', {}, { write: false, consentVersion: 2 })
  assert.equal((v2List.data.invoices as Record<string, unknown>[])[0].expenseCount, 1)

  // v1 cannot invoke v2 tools
  const blocked = await callTool(store, 'list_expenses', {}, { write: true, consentVersion: 1 })
  assert.equal(blocked.isError, true)
})

test('MCP expense CRUD enforces mileage precision, requestId idempotency, omitted vs null, partial lock, and pagination', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-15T12:00:00Z') })
  const { store, run } = createStore()
  const { id: clientId } = await run({ op: 'addClient', name: 'Northstar', rateCents: 10000 })
  const { id: projectId } = await run({ op: 'addProject', clientId, name: 'Launch' })

  // Reject mixed amountCents + mileage and non-zero tax on mileage
  assert.equal(
    (
      await callTool(store, 'log_expense', {
        vendor: 'Trip',
        category: 'Mileage',
        amountCents: 1000,
        mileage: { distanceHundredths: 12000, unit: 'mi', rateMills: 725 },
      })
    ).isError,
    true,
  )
  assert.equal(
    (
      await callTool(store, 'log_expense', {
        vendor: 'Trip',
        category: 'Mileage',
        taxCents: 100,
        mileage: { distanceHundredths: 12000, unit: 'mi', rateMills: 725 },
      })
    ).isError,
    true,
  )

  // Exact mileage log with idempotent retry & conflict rejection (B1, B6)
  const rid = 'exp-req-1'
  const mileageArgs = {
    requestId: rid,
    date: '2026-06-10',
    vendor: 'Onsite visit',
    category: 'Mileage',
    mileage: { distanceHundredths: 12000, unit: 'mi', rateMills: 725 },
    clientId,
    projectId,
  }
  const logged = await callTool(store, 'log_expense', mileageArgs)
  assert.equal(logged.isError, false)
  assert.equal(logged.data.amountCents, 8700)
  assert.equal(logged.data.taxCents, 0)
  assert.equal(logged.data.billable, true)
  const replay = await callTool(store, 'log_expense', mileageArgs)
  assert.deepEqual(replay.data, logged.data)
  const conflict = await callTool(store, 'log_expense', { ...mileageArgs, vendor: 'Different vendor' })
  assert.equal(conflict.isError, true)
  assert.match(String(conflict.data.error), /already used/)

  // Omitted vs null in update_expense (S21): clearing clientId while still billable fails
  const expId = String(logged.data.id)
  const badClear = await callTool(store, 'update_expense', {
    id: expId,
    expectedRevision: 1,
    clientId: null,
    projectId: null,
  })
  assert.equal(badClear.isError, true)
  assert.match(String(badClear.data.error), /Assign a client/)

  // Log two more expenses (including EUR) for pagination + full-set totalsByCurrency (S22)
  const exp2 = await callTool(store, 'log_expense', {
    date: '2026-06-11',
    vendor: 'Fastmail',
    category: 'Software & Hosting',
    amountCents: 5000,
    taxCents: 500,
  })
  const exp3 = await callTool(store, 'log_expense', {
    date: '2026-06-12',
    vendor: 'Euro Host',
    category: 'Software & Hosting',
    amountCents: 9900,
    currency: 'EUR',
  })
  assert.equal(exp2.isError, false)
  assert.equal(exp3.isError, false)

  const page1 = await callTool(store, 'list_expenses', { limit: 1, offset: 0 })
  assert.equal((page1.data.expenses as unknown[]).length, 1)
  assert.equal(page1.data.totalCount, 3)
  assert.equal(page1.data.truncated, true)
  assert.equal(page1.data.nextOffset, 1)
  assert.deepEqual(page1.data.totalsByCurrency, {
    USD: { count: 2, totalCents: 13700, taxCents: 500, unbilledCents: 8700, billedCents: 0 },
    EUR: { count: 1, totalCents: 9900, taxCents: 0, unbilledCents: 0, billedCents: 0 },
  })

  // Claim mileage expense via expenses-only draft_invoice (S20: must NOT auto-claim unbilled time!)
  const { id: entryId } = await run({
    op: 'logTime',
    entry: { clientId, projectId, date: '2026-06-12', minutes: 60, billable: true },
  })
  const expOnlyDraft = await callTool(store, 'draft_invoice', {
    clientId,
    expenseIds: [expId],
    requestId: 'inv-exp-only',
  })
  assert.equal(expOnlyDraft.isError, false)
  assert.deepEqual(expOnlyDraft.data.entryIds, [])
  assert.deepEqual(expOnlyDraft.data.expenseIds, [expId])
  assert.equal(expOnlyDraft.data.amountCents, 8700)
  // Unbilled time entry stays unclaimed!
  assert.equal(store.read().entries.find((e) => e.id === entryId)?.invoiceId, null)

  // Partial lock on claimed expense (S2): metadata editable, pricing/delete rejected
  const metaOk = await callTool(store, 'update_expense', {
    id: expId,
    expectedRevision: 1,
    description: 'Updated receipt note',
    receiptRef: 'https://receipts.example/1',
  })
  assert.equal(metaOk.isError, false)
  assert.equal(metaOk.data.revision, 2)
  const billingBlocked = await callTool(store, 'update_expense', {
    id: expId,
    expectedRevision: 2,
    mileage: null,
    amountCents: 9000,
  })
  assert.equal(billingBlocked.isError, true)
  const removeClaimed = await callTool(store, 'remove_expense', { id: expId, expectedRevision: 2 })
  assert.equal(removeClaimed.isError, true)

  // Subset expenseIds release in update_invoice_draft unlocks the expense (B5)
  const released = await callTool(store, 'update_invoice_draft', {
    id: String(expOnlyDraft.data.id),
    expectedRevision: 1,
    expenseIds: [],
    lineItems: [{ title: 'Manual fee', quantity: 1, rateCents: 1000 }],
  })
  assert.equal(released.isError, false)
  assert.deepEqual(released.data.expenseIds, [])

  const removed = await callTool(store, 'remove_expense', { id: expId, expectedRevision: 2 })
  assert.equal(removed.isError, false)
  assert.equal(removed.data.removed, true)
})

test('MCP estimate tools map validUntil, enforce idempotency, omit share tokens, and report summaries strip href', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-15T12:00:00Z') })
  const { store, run } = createStore()
  const { id: clientId } = await run({ op: 'addClient', name: 'Northstar', rateCents: 10000 })

  const estReq = {
    requestId: 'est-req-1',
    clientId,
    validUntil: '2026-07-15',
    lineItems: [{ title: 'Phase 1', quantity: 5, unit: 'hrs', rateCents: 15000, taxable: true }],
  }
  const drafted = await callTool(store, 'draft_estimate', estReq)
  assert.equal(drafted.isError, false)
  assert.equal(drafted.data.status, 'draft')
  assert.equal(drafted.data.validUntil, '2026-07-15')
  assert.equal(drafted.data.activeLink, false)
  assert.equal(drafted.data.amountCents, 75000)

  // Retry returns identical estimate; conflicting payload fails
  assert.deepEqual((await callTool(store, 'draft_estimate', estReq)).data, drafted.data)
  assert.equal(
    (await callTool(store, 'draft_estimate', { ...estReq, validUntil: '2026-08-01' })).isError,
    true,
  )

  // Owner sends & creates share link — MCP must NEVER leak the raw token!
  const estId = String(drafted.data.id)
  const { token } = await run({ op: 'estimateLink', id: estId })
  assert(token)
  const listEst = await callTool(store, 'list_estimates', { status: 'sent' })
  assert.equal((listEst.data.estimates as unknown[]).length, 1)
  assert.equal((listEst.data.estimates as Record<string, unknown>[])[0].activeLink, true)
  assert(!JSON.stringify(listEst.data).includes(token))

  const getEst = await callTool(store, 'get_estimate', { id: estId })
  assert.equal(getEst.isError, false)
  assert.equal(getEst.data.validUntil, '2026-07-15')
  assert(!('logoDataUrl' in (getEst.data.design as Record<string, unknown>)))
  assert(!JSON.stringify(getEst.data).includes(token))

  // get_report_summary for profit-and-loss and expense-details
  await run({
    op: 'logExpense',
    expense: {
      date: '2026-06-05',
      vendor: 'Vercel',
      category: 'Software & Hosting',
      kind: 'amount',
      amountCents: 2000,
      taxCents: 0,
    },
  })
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
  const pnl = await callTool(store, 'get_report_summary', {
    kind: 'profit-and-loss',
    from: '2026-01-01',
    to: '2026-12-31',
    compare: 'prior',
  })
  assert.equal(pnl.isError, false)
  assert.match(String(pnl.data.subtitleNote), /Cash basis · amounts including tax/)
  assert.equal(pnl.data.currency, 'USD')

  const expRpt = await callTool(store, 'get_report_summary', {
    kind: 'expense-details',
    from: '',
    to: '',
    maxRows: 1,
  })
  assert.equal(expRpt.isError, false)
  assert.equal(expRpt.data.rowCount, 2)
  assert.equal(expRpt.data.truncated, true)
  assert.equal((expRpt.data.rows as unknown[]).length, 1)
  assert(!('href' in (expRpt.data.rows as Record<string, unknown>[])[0]))
})
