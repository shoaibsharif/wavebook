import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { createHash, randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const env = parseEnv(readFileSync('.dev.vars', 'utf8'))
const origin = new URL(process.env.ORIGIN || 'http://127.0.0.1:' + (process.env.PORT || 5173)).origin
const email = 'fixture@example.org',
  password = 'Temporary-test-password-43'
let cookie = ''
const raw = async (path, body, form = false) =>
  fetch(origin + path, {
    method: body ? 'POST' : 'GET',
    redirect: 'manual',
    headers: {
      origin,
      accept: 'application/json',
      cookie,
      'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json',
    },
    body: !body ? undefined : form ? new URLSearchParams(body) : JSON.stringify(body),
  })
async function call(path, body, form = false) {
  const r = await raw(path, body, form)
  const text = await r.text()
  if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0]
  if (!r.ok) throw Error(path + ' ' + r.status + ' ' + text.slice(0, 190))
  return JSON.parse(text)
}
const status = await call('/api/status')
assert.equal(status.test, true, 'Run the disposable test server first')
if (status.setup)
  await call('/api/setup', { name: 'Demo Owner', email, password, key: env.WAVEBOOK_SETUP_KEY })
await call('/api/auth/sign-in/email', { email, password })
assert.equal((await call('/api/status')).owner, 'Demo Owner')
const run = (action) => call('/api/run', { ...action, requestId: crypto.randomUUID() })
console.log('Sign-in and workspace ok')
const resource = origin + '/api/mcp'
const auth = await call('/.well-known/oauth-authorization-server/api/auth')
assert.equal((await call('/.well-known/oauth-protected-resource/api/mcp')).resource, resource)
assert.equal((await raw('/api/mcp', {})).status, 401)
const redirect_uri = 'http://127.0.0.1:8999/callback'
const pkce = () => randomBytes(40).toString('base64url')
async function connect(scope) {
  const registration = await call(new URL(auth.registration_endpoint).pathname, {
    client_name: 'Test MCP client',
    redirect_uris: [redirect_uri],
    grant_types: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_method: 'none',
    response_types: ['code'],
    scope,
  })
  const client_id = registration.client_id
  const code_verifier = pkce(),
    state = pkce()
  const url = new URL(auth.authorization_endpoint)
  url.search = new URLSearchParams({
    state,
    client_id,
    redirect_uri,
    response_type: 'code',
    resource,
    scope,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(code_verifier).digest('base64url'),
  })
  const decision = await call(url.pathname + url.search)
  const query = new URL(decision.url, origin)
  assert.equal(query.pathname, '/connect')
  const { url: done } = await call('/api/auth/oauth2/consent', {
    accept: true,
    oauth_query: query.search.slice(1),
  })
  const callback = new URL(done)
  assert.equal(callback.searchParams.get('state'), state)
  const token = await call(
    '/api/auth/oauth2/token',
    {
      client_id,
      grant_type: 'authorization_code',
      code: callback.searchParams.get('code'),
      redirect_uri,
      code_verifier,
      resource,
    },
    true,
  )
  return { token, client_id }
}
async function mcp(access_token) {
  const m = new Client({ name: 'WaveBook smoke', version: '1' })
  await m.connect(
    new StreamableHTTPClientTransport(new URL(resource), {
      requestInit: { headers: { Authorization: 'Bearer ' + access_token } },
    }),
  )
  return m
}
const reads = [
  'list_clients',
  'list_projects',
  'list_services',
  'list_time',
  'list_expenses',
  'get_expense',
  'list_estimates',
  'get_estimate',
  'list_invoices',
  'get_invoice',
  'get_report_summary',
  'get_billing_profile',
]
const writes = [
  'log_time',
  'update_time',
  'log_expense',
  'update_expense',
  'remove_expense',
  'draft_estimate',
  'draft_invoice',
  'update_invoice_draft',
]
async function checkTools(bot, names) {
  assert.deepEqual((await bot.listTools()).tools.map((tool) => tool.name).sort(), [...names].sort())
}
const read = await connect('work:read')
assert.equal(read.token.scope, 'work:read')
const connections = await call('/api/connections')
assert.equal(connections.find((c) => c.id === read.client_id)?.consentVersion, 2)
const limited = await mcp(read.token.access_token)
await checkTools(limited, reads)
assert.equal((await limited.callTool({ name: 'log_time', arguments: {} })).isError, true)
await limited.close()
await call('/api/disconnect', { id: read.client_id })
const revoked = await fetch(resource, {
  method: 'POST',
  headers: { authorization: 'Bearer ' + read.token.access_token },
})
assert.equal(revoked.status, 401)
await assert.rejects(() => mcp(read.token.access_token))
console.log('OAuth discovery, PKCE consent v2, 12 read tools, 0 write tools and revocation ok')

const { token, client_id } = await connect('work:read work:write offline_access')
const bot = await mcp(token.access_token)
await checkTools(bot, [...reads, ...writes])
async function tool(name, args = {}, client = bot) {
  const response = await client.callTool({ name, arguments: args })
  const text = response.content[0].text
  assert(!response.isError, name + ' failed: ' + text)
  return JSON.parse(text)
}
async function fails(name, args, message) {
  const response = await bot.callTool({ name, arguments: args })
  assert.equal(response.isError, true, name + ' should fail')
  assert.match(response.content[0].text, message)
}

const original = (await call('/api/workspace')).billing
const billing = {
  businessName: 'Northstar',
  businessDetails: '1 Main Street',
  defaultDetails: 'Bank transfer',
  defaultNotes: 'Thank you',
  defaultTaxRate: 0,
  logoDataUrl:
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
}
await run({ op: 'updateBilling', billing })
const client = {
  name: 'Field Office',
  currency: 'CAD',
  rateCents: 10000,
  paymentTermsDays: 21,
  billingAddress: '20 Queen Street',
  email: 'billing@example.org',
}
const { id: clientId } = await run({ op: 'addClient', ...client })
const project = { clientId, name: 'Checkout', billingMethod: 'service_rate' }
const { id: projectId } = await run({ op: 'addProject', ...project })
const service = { name: 'Consulting', rateCents: 12000 }
const { id: serviceId } = await run({ op: 'addService', ...service })
const { id: archived } = await run({ op: 'addService', name: 'Retired', archived: true })
const { clients } = await tool('list_clients')
assert.deepEqual(
  clients.find((c) => c.id === clientId),
  { ...client, id: clientId, archived: false },
)
assert.deepEqual((await tool('list_projects', { clientId })).projects, [
  { ...project, id: projectId, rateCents: 0, budgetType: 'none', budgetValue: 0, archived: false },
])
const { services } = await tool('list_services')
assert.deepEqual(
  services.find((s) => s.id === serviceId),
  { ...service, id: serviceId, billable: true, archived: false },
)
assert(!services.some((s) => s.id === archived))
assert((await tool('list_services', { includeArchived: true })).services.some((s) => s.id === archived))
const profile = await tool('get_billing_profile')
assert.equal(profile.businessName, billing.businessName)
assert.equal(profile.hasLogo, true)
assert(!('logoDataUrl' in profile))
console.log('Read-write grant, clients, projects, services, archived filter and billing profile ok')

const blankArgs = { requestId: crypto.randomUUID() }
const blank = await tool('log_time', blankArgs)
assert.deepEqual(await tool('log_time', blankArgs), blank)
assert.equal(blank.date, status.today)
assert.equal(blank.clientId, null)
assert.equal(blank.minutes, null)
assert.equal(blank.billable, false)
const internal = await tool('list_time', { clientId: null, status: 'non-billable' })
assert.equal(internal.entries.filter((e) => e.id === blank.id).length, 1)
const assignment = { clientId, projectId, serviceId, date: '2025-11-12' }
const timed = await tool('log_time', { ...assignment, minutes: 30, note: 'Review deployment' })
assert.equal(timed.billable, true)
const edit = { id: timed.id, expectedRevision: timed.revision, minutes: 60 }
const changed = await tool('update_time', edit)
assert.deepEqual(changed, { ...timed, revision: timed.revision + 1, minutes: 60 })
await fails('update_time', edit, /Revision changed/)
const cleared = await tool('update_time', { id: timed.id, expectedRevision: changed.revision, minutes: '' })
assert.equal(cleared.minutes, null)
const restored = await tool('update_time', { id: timed.id, expectedRevision: cleared.revision, minutes: 60 })
const second = await tool('update_time', {
  id: blank.id,
  expectedRevision: blank.revision,
  ...assignment,
  minutes: 15,
  billable: true,
})
const outside = await tool('log_time', { ...assignment, date: '2025-12-01', minutes: 10 })
const range = { clientId, from: '2025-11-12', to: '2025-11-30' }
const unbilled = await tool('list_time', { ...range, status: 'unbilled' })
assert.deepEqual(
  unbilled.entries,
  [second, restored].map((e) => ({ ...e, invoiceId: null })),
)
assert.equal(unbilled.totalMinutes, 75)
assert.equal(unbilled.unbilledMinutes, 75)
assert.deepEqual(await tool('list_time', { clientId, month: '2025-11' }), unbilled)
console.log(
  'Blank hours, retry, timed entries, filters, totals, partial edits, clearing and stale revision ok',
)

const other = await run({ op: 'addProject', clientId, name: 'Storefront' })
const excluded = await tool('log_time', { ...assignment, projectId: other.id, minutes: 20 })
const grouped = { ...range, projectIds: [projectId], format: 'grouped', requestId: crypto.randomUUID() }
const draft = await tool('draft_invoice', grouped)
assert.equal(draft.status, 'draft')
assert.equal(draft.amountCents, 15000)
assert.equal(draft.currency, 'CAD')
assert.deepEqual(draft.entryIds, [second.id, timed.id])
const addedLater = await tool('log_time', { ...assignment, minutes: 5 })
assert.deepEqual(await tool('draft_invoice', grouped), draft)
assert.equal((await tool('list_time', { ...range, status: 'unbilled' })).totalMinutes, 25)
await fails('draft_invoice', { clientId, entryIds: [timed.id] }, /billed by invoice/)
await fails(
  'update_time',
  { id: timed.id, expectedRevision: restored.revision, minutes: 90 },
  /billed by invoice/,
)
const billed = await tool('list_time', { clientId, status: 'billed' })
assert.equal(billed.totalMinutes, 75)
assert.equal(billed.unbilledMinutes, 0)
assert(billed.entries.every((e) => e.invoiceId === draft.id))
const invoice = await tool('get_invoice', { id: draft.id })
assert.equal(invoice.design.lineItems.length, 1)
assert.equal(invoice.design.lineItems[0].minutes, 75)
assert.equal(invoice.business, 'Northstar\n1 Main Street')
assert.equal(invoice.details, billing.defaultDetails)
assert.equal(invoice.design.notes, billing.defaultNotes)
assert.equal(invoice.design.billTo, [client.name, client.billingAddress, client.email].join('\n'))
assert.equal(invoice.design.issueDate, status.today)
assert.equal(Date.parse(invoice.design.dueDate) - Date.parse(status.today), 21 * 86400000)
assert.equal(invoice.design.hasLogo, true)
assert(!('logoDataUrl' in invoice.design))
assert.equal(invoice.activeLink, false)
assert.deepEqual(invoice.entryIds, draft.entryIds)
const explicit = {
  clientId,
  entryIds: [outside.id, excluded.id, addedLater.id],
  explicitRateCents: 6000,
  requestId: crypto.randomUUID(),
}
const selected = await tool('draft_invoice', explicit)
assert.equal(selected.amountCents, 3500)
assert.deepEqual(await tool('draft_invoice', explicit), selected)
console.log('Grouped and explicit drafts, retries, billing defaults, logo omission and claimed time locks ok')

const custom = {
  clientId: null,
  billTo: 'One-time client',
  currency: 'CAD',
  customNumber: 'MCP-' + clientId,
  lineItems: [{ title: 'Workshop', quantity: 2, rateCents: 5000 }],
  discount: { type: 'percent', value: 10 },
  tax: { rate: 5, label: 'GST' },
  requestId: crypto.randomUUID(),
}
await fails('draft_invoice', { ...custom, clientId, entryIds: [timed.id] }, /Choose custom line items/)
const standalone = await tool('draft_invoice', custom)
assert.deepEqual(await tool('draft_invoice', custom), standalone)
assert.equal(standalone.amountCents, 9450)
assert.deepEqual(standalone.entryIds, [])
const { invoices } = await tool('list_invoices', { clientId, status: 'draft' })
assert.deepEqual(
  invoices.map((i) => i.id),
  [draft.id, selected.id],
)
assert.equal(invoices[0].entryCount, 2)
assert.equal(invoices[0].displayStatus, 'draft')
assert.equal(invoices[0].balanceDueCents, 0)
const patch = {
  id: standalone.id,
  expectedRevision: standalone.revision,
  poNumber: 'PO-32',
  notes: 'Updated',
  dueDate: '2025-11-29',
}
const updated = await tool('update_invoice_draft', patch)
assert.equal(updated.revision, standalone.revision + 1)
await fails('update_invoice_draft', patch, /Revision changed/)
const details = await tool('get_invoice', { id: updated.id })
assert.equal(details.balanceDueCents, 0)
assert.equal(details.design.poNumber, patch.poNumber)
assert.equal(details.design.notes, patch.notes)
assert.equal(details.design.dueDate, patch.dueDate)
assert.equal(details.design.tax.label, 'GST')
assert.equal(details.design.customNumber, custom.customNumber)
assert.deepEqual(details.totals, {
  subtotalCents: 10000,
  discountCents: 1000,
  taxCents: 450,
  totalCents: 9450,
})
await run({ op: 'issueInvoice', id: updated.id, expectedRevision: updated.revision })
const issued = await tool('get_invoice', { id: updated.id })
assert.equal(issued.status, 'issued')
assert.equal(issued.displayStatus, 'overdue')
assert.equal(issued.paidTotalCents, 0)
assert.equal(issued.balanceDueCents, 9450)
assert.deepEqual(issued.payments, [])
assert.equal(issued.activeLink, false)
await fails(
  'update_invoice_draft',
  { ...patch, expectedRevision: issued.revision },
  /Only draft invoices can be edited\./,
)
// Verify partial, overdue-partial, outstanding, and fully paid visibility over MCP read tools.
const { id: partialDraftId } = await run({
  op: 'draftInvoice',
  clientId,
  design: {
    customNumber: 'MCP-PARTIAL',
    dueDate: '2099-12-31',
    lineItems: [
      { id: 'p_line', title: 'Deposit milestone', description: '', quantity: 1, unit: '', rateCents: 10000 },
    ],
  },
})
await run({ op: 'issueInvoice', id: partialDraftId })
await run({
  op: 'recordPayment',
  invoiceId: partialDraftId,
  amountCents: 4000,
  paidAt: status.today,
  method: 'bank_transfer',
  note: 'MCP partial deposit',
})
const { id: overduePartialId } = await run({
  op: 'draftInvoice',
  clientId,
  design: {
    customNumber: 'MCP-OVERDUE-PARTIAL',
    dueDate: '2025-01-01',
    lineItems: [
      { id: 'op_line', title: 'Late milestone', description: '', quantity: 1, unit: '', rateCents: 8000 },
    ],
  },
})
await run({ op: 'issueInvoice', id: overduePartialId })
await run({
  op: 'recordPayment',
  invoiceId: overduePartialId,
  amountCents: 2000,
  paidAt: status.today,
  method: 'card',
  note: 'Late deposit',
})
const partialList = await tool('list_invoices', { clientId, status: 'partial' })
assert.deepEqual(
  partialList.invoices.map((i) => i.id),
  [partialDraftId, overduePartialId],
)
assert.equal(partialList.invoices[0].paidTotalCents, 4000)
assert.equal(partialList.invoices[0].balanceDueCents, 6000)
assert.equal(partialList.invoices[0].paymentCount, 1)
assert.equal(partialList.invoices[0].paidAt, null)
assert.equal(partialList.invoices[1].displayStatus, 'overdue')
const outstandingList = await tool('list_invoices', { clientId, status: 'outstanding' })
assert.deepEqual(
  outstandingList.invoices.map((i) => i.id),
  [partialDraftId, overduePartialId],
)
const partialDetail = await tool('get_invoice', { id: partialDraftId })
assert.equal(partialDetail.displayStatus, 'partial')
assert.equal(partialDetail.paidTotalCents, 4000)
assert.equal(partialDetail.balanceDueCents, 6000)
assert.equal(partialDetail.paymentNote, 'MCP partial deposit')
assert.equal(partialDetail.payments.length, 1)
assert.equal(partialDetail.payments[0].amountCents, 4000)
assert.equal(partialDetail.payments[0].paidAt, status.today)
assert.equal(partialDetail.payments[0].method, 'bank_transfer')
assert.equal(partialDetail.payments[0].note, 'MCP partial deposit')
await run({
  op: 'recordPayment',
  invoiceId: partialDraftId,
  paidAt: status.today,
  method: 'card',
  note: 'Final settlement',
})
const fullDetail = await tool('get_invoice', { id: partialDraftId })
assert.equal(fullDetail.displayStatus, 'paid')
assert.equal(fullDetail.paidAt, status.today)
assert.equal(fullDetail.balanceDueCents, 0)
assert.equal(fullDetail.paymentNote, 'Final settlement')
const paidList = await tool('list_invoices', { clientId, status: 'paid' })
assert.deepEqual(
  paidList.invoices.map((i) => i.id),
  [partialDraftId],
)
await run({ op: 'discardInvoice', id: partialDraftId })
await run({ op: 'discardInvoice', id: overduePartialId })
console.log(
  'Custom draft, discount, tax, invoice list/details with partial payments, partial edit, stale revision and issued lock ok',
)

// Milestone 3 MCP tools: expenses, mileage, expenses-only draft_invoice, estimates, and report summaries.
const mileageReq = {
  requestId: crypto.randomUUID(),
  date: '2025-11-18',
  vendor: 'Client onsite trip',
  category: 'Mileage',
  mileage: { distanceHundredths: 12000, unit: 'mi', rateMills: 725 },
  clientId,
  projectId,
  billable: true,
}
const mileageExp = await tool('log_expense', mileageReq)
assert.equal(mileageExp.amountCents, 8700)
assert.equal(mileageExp.currency, 'CAD')
assert.deepEqual(await tool('log_expense', mileageReq), mileageExp)
await fails('log_expense', { ...mileageReq, vendor: 'Conflict' }, /already used/)
const overheadExp = await tool('log_expense', {
  requestId: crypto.randomUUID(),
  date: '2025-11-19',
  vendor: 'Cloud Host',
  category: 'Software & Hosting',
  amountCents: 3000,
  taxCents: 300,
  currency: 'CAD',
})
const expPage = await tool('list_expenses', { currency: 'CAD', limit: 1, offset: 0 })
assert.equal(expPage.totalCount, 2)
assert.equal(expPage.truncated, true)
assert.equal(expPage.totalsByCurrency.CAD.totalCents, 11700)
const expDetail = await tool('get_expense', { id: mileageExp.id })
assert.equal(expDetail.displayStatus, 'unbilled')
const expDraft = await tool('draft_invoice', {
  clientId,
  expenseIds: [mileageExp.id],
  requestId: crypto.randomUUID(),
})
assert.deepEqual(expDraft.entryIds, [])
assert.deepEqual(expDraft.expenseIds, [mileageExp.id])
assert.equal(expDraft.amountCents, 8700)
const metaPatched = await tool('update_expense', {
  id: mileageExp.id,
  expectedRevision: mileageExp.revision,
  description: 'Verified mileage note',
})
assert.equal(metaPatched.revision, mileageExp.revision + 1)
await fails(
  'update_expense',
  { id: mileageExp.id, expectedRevision: metaPatched.revision, currency: 'USD' },
  /Cannot change billing fields/,
)
await fails(
  'remove_expense',
  { id: mileageExp.id, expectedRevision: metaPatched.revision },
  /billed by invoice/,
)
await tool('update_invoice_draft', {
  id: expDraft.id,
  expectedRevision: expDraft.revision,
  expenseIds: [],
  lineItems: [{ title: 'Placeholder', quantity: 1, rateCents: 1000 }],
})
await run({ op: 'discardInvoice', id: expDraft.id })

// Run Profit & Loss summary BEFORE removing CAD expenses to assert exact live CAD totals (P7-B1).
const pnlSummary = await tool('get_report_summary', {
  kind: 'profit-and-loss',
  from: '2025-01-01',
  to: '2025-12-31',
  currency: 'CAD',
  compare: 'prior',
})
assert.equal(pnlSummary.kind, 'profit-and-loss')
assert.match(pnlSummary.subtitleNote, /Cash basis · amounts including tax/)
assert.equal(pnlSummary.summary.find((s) => s.label === 'Total expenses')?.value, 'CA$117.00')

const removedExp = await tool('remove_expense', {
  id: mileageExp.id,
  expectedRevision: metaPatched.revision,
})
assert.equal(removedExp.removed, true)
await tool('remove_expense', { id: overheadExp.id, expectedRevision: overheadExp.revision })

const estReq = {
  requestId: crypto.randomUUID(),
  clientId,
  customNumber: 'MCP-EST-' + clientId,
  validUntil: '2099-12-31',
  lineItems: [{ title: 'Discovery Phase', quantity: 2, unit: 'hrs', rateCents: 12000 }],
}
const estDraft = await tool('draft_estimate', estReq)
assert.equal(estDraft.status, 'draft')
assert.equal(estDraft.validUntil, '2099-12-31')
assert.equal(estDraft.activeLink, false)
assert.deepEqual(await tool('draft_estimate', estReq), estDraft)
const { token: estShareToken } = await run({ op: 'estimateLink', id: estDraft.id })
const estTokenDigest = createHash('sha256').update(estShareToken).digest('hex')
const estList = await tool('list_estimates', { clientId, status: 'sent' })
assert.equal(estList.estimates.length, 1)
assert.equal(estList.estimates[0].activeLink, true)
assert(!JSON.stringify(estList).includes(estShareToken))
assert(!JSON.stringify(estList).includes(estTokenDigest))
const estFull = await tool('get_estimate', { id: estDraft.id })
assert.equal(estFull.validUntil, '2099-12-31')
assert.equal(estFull.activeLink, true)
assert(!JSON.stringify(estFull).includes(estShareToken))
assert(!JSON.stringify(estFull).includes(estTokenDigest))
await run({ op: 'estimateRevoke', id: estDraft.id })
console.log('MCP expenses, mileage, expenses-only draft, estimates (redacted), and report summary ok')
await bot.close()
const next = await call(
  '/api/auth/oauth2/token',
  { client_id, grant_type: 'refresh_token', refresh_token: token.refresh_token, resource },
  true,
)
const refreshed = await mcp(next.access_token)
await checkTools(refreshed, [...reads, ...writes])
assert.equal((await tool('get_invoice', { id: issued.id }, refreshed)).number, custom.customNumber)
console.log('Token refresh and authenticated invoice read ok')

const runs = 10
let drafts = 0,
  lists = 0
const pairs = []
for (let i = 0; i < runs; i++) {
  const args = { clientId, lineItems: custom.lineItems, requestId: crypto.randomUUID() }
  const start = performance.now()
  const saved = await tool('draft_invoice', args, refreshed)
  const middle = performance.now()
  const result = await tool('list_invoices', { clientId }, refreshed)
  const end = performance.now()
  assert.equal(saved.amountCents, 10000)
  assert.equal(result.invoices.length, invoices.length + i + 1)
  assert(result.invoices.some((item) => item.id === saved.id && item.status === 'draft'))
  drafts += middle - start
  lists += end - middle
  pairs.push(end - start)
}
await refreshed.close()
await call('/api/disconnect', { id: client_id })
const { activeFrom: _af, ...originalReminders } = original.reminders
await run({ op: 'updateBilling', billing: { ...original, reminders: originalReminders } })
const mean = (drafts + lists) / runs
console.log(
  `Streamable HTTP, ${runs} runs: draft_invoice ${(drafts / runs).toFixed(2)} ms, list_invoices ${(lists / runs).toFixed(2)} ms, pair mean ${mean.toFixed(2)} ms (range ${Math.min(...pairs).toFixed(2)}–${Math.max(...pairs).toFixed(2)} ms)`,
)
assert(mean <= 50, 'Mean draft and list latency exceeded 50 ms')
