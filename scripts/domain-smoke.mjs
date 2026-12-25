import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

async function shared(origin, token, expected = 200) {
  const response = await fetch(origin + '/api/shared-invoice/' + token)
  assert.equal(response.status, expected)
  const data = await response.json()
  assert.doesNotMatch(
    JSON.stringify(data),
    /"(?:id|invoiceId|revision|clientId|entryIds|sentAt|note|paymentNote|activeLink)":/,
  )
  return data
}

const ALLOWED_PUBLIC_ESTIMATE_KEYS = new Set([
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

function assertSecurityHeaders(response) {
  assert.equal(response.headers.get('content-security-policy'), "frame-ancestors 'none'")
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow')
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
}

function assertPublicEstimateShape(data) {
  for (const key of Object.keys(data)) {
    assert(ALLOWED_PUBLIC_ESTIMATE_KEYS.has(key), `unexpected PublicEstimate key: ${key}`)
  }
  for (const item of data.design.lineItems) {
    assert(!('id' in item), 'unexpected line item id on PublicEstimate')
  }
}

async function sharedEstimate(origin, token, expected = 200) {
  const response = await fetch(origin + '/api/shared-estimate/' + token)
  assert.equal(response.status, expected)
  assertSecurityHeaders(response)
  const data = await response.json()
  if (expected === 200) assertPublicEstimateShape(data)
  assert.doesNotMatch(JSON.stringify(data), /"(?:id|clientId|convertedInvoiceId|activeLink)":/)
  return data
}

async function sharedPortal(origin, token, expected = 200) {
  const response = await fetch(origin + '/api/portal/' + token)
  assert.equal(response.status, expected)
  assertSecurityHeaders(response)
  const data = await response.json()
  if (expected === 200) {
    assert.doesNotMatch(
      JSON.stringify(data),
      /"(?:id|invoiceId|clientId|entryIds|expenseIds|expenseId|paymentNote|activeLink|activePortalLink|emailDeliveries)":/,
    )
  }
  return data
}

export async function verifyInvoice(api, origin) {
  const run = (action, status) => api('run', { ...action, requestId: randomUUID() }, status)
  const before = await api('backup')
  const expectedFirstInv = 'WEB-' + String(before.invoiceSeq + 1).padStart(4, '0')
  const expectedLiveInv = 'WEB-' + String(before.invoiceSeq + 2).padStart(4, '0')
  const expectedFirstEst = 'QTE-' + String(before.estimateSeq + 1).padStart(4, '0')
  const expectedLiveEst = 'QTE-' + String(before.estimateSeq + 2).padStart(4, '0')
  const { id: clientId } = await run({ op: 'addClient', name: 'Studio', rateCents: 7200 })
  const { id: projectId } = await run({
    op: 'addProject',
    name: 'Web',
    clientId,
    billingMethod: 'service_rate',
    budgetType: 'hours',
    budgetValue: 600,
  })
  const { id: serviceId } = await run({ op: 'addService', name: 'Design', rateCents: 10000 })
  await run({
    op: 'updateBilling',
    billing: { invoicePrefix: 'WEB-', estimatePrefix: 'QTE-', businessName: 'Studio North' },
  })
  const { id: entryId } = await run({
    op: 'logTime',
    entry: { clientId, projectId, serviceId, date: '2026-12-01', minutes: 90, note: 'Design review' },
  })
  console.log('addClient, addProject (with budget), addService, updateBilling, logTime 200')
  const draft = { op: 'draftInvoice', clientId, entryIds: [entryId] }
  const { id } = await run(draft)
  const state = await api('workspace')
  assert.equal(state.entries.find((e) => e.id === entryId).invoiceId, id)
  assert.equal(state.invoices.find((i) => i.id === id).amountCents, 15000)
  assert.equal(state.projects.find((p) => p.id === projectId).budgetType, 'hours')
  assert.equal(state.projects.find((p) => p.id === projectId).budgetValue, 600)
  assert.match((await run(draft, 409)).error, /billed/)
  console.log('draftInvoice 200, 15000 cents, entry claimed, double billing 409')
  await run({
    op: 'editDraft',
    id,
    expectedRevision: 1,
    design: { discount: { type: 'percent', value: 10, label: 'Discount' } },
  })
  await run({ op: 'issueInvoice', id, expectedRevision: 2 })
  const { token } = await run({ op: 'invoiceLink', id })
  const invoice = await shared(origin, token)
  assert.equal(invoice.amountCents, 13500)
  assert.equal(invoice.paidTotalCents, 0)
  assert.equal(invoice.balanceDueCents, 13500)
  assert.deepEqual(invoice.payments, [])
  assert.equal(invoice.number, expectedFirstInv)
  assert.equal(invoice.status, 'issued')
  console.log(
    `editDraft, issueInvoice, invoiceLink 200, anonymous GET 200, redacted, ${invoice.number}, 13500 cents`,
  )

  // Partial payment followed by final remaining-balance payment.
  const { id: depositId } = await run({
    op: 'recordPayment',
    invoiceId: id,
    amountCents: 5000,
    paidAt: '2026-12-05',
    method: 'bank_transfer',
    note: 'private deposit reference',
  })
  const partial = await shared(origin, token)
  assert.equal(partial.paidAt, undefined)
  assert.equal(partial.paidTotalCents, 5000)
  assert.equal(partial.balanceDueCents, 8500)
  assert.deepEqual(partial.payments, [{ amountCents: 5000, paidAt: '2026-12-05', method: 'bank_transfer' }])
  assert(!JSON.stringify(partial).includes('private deposit reference'))
  assert(!JSON.stringify(partial).includes(depositId))

  await run({
    op: 'recordPayment',
    invoiceId: id,
    paidAt: '2026-12-08',
    method: 'card',
    note: 'private final reference',
  })
  const paid = await shared(origin, token)
  assert.equal(paid.paidAt, '2026-12-08')
  assert.equal(paid.paidTotalCents, 13500)
  assert.equal(paid.balanceDueCents, 0)
  assert.equal(paid.payments.length, 2)
  assert(!JSON.stringify(paid).includes('private final reference'))

  // Duplicate paid invoice into a fresh draft with zero claims or payments.
  const { id: duplicateId } = await run({ op: 'duplicateInvoice', id })
  const dup = (await api('workspace')).invoices.find((i) => i.id === duplicateId)
  assert.equal(dup.status, 'draft')
  assert.equal(dup.amountCents, 13500)
  assert.equal(dup.paidTotalCents, 0)
  assert.equal(dup.balanceDueCents, 13500)
  assert.deepEqual(dup.entryIds, [])
  assert.deepEqual(dup.payments, [])
  assert.equal(dup.design.customNumber, '')

  await run({ op: 'invoiceRevoke', id })
  await shared(origin, token, 404)
  console.log('partial & full recordPayment, duplicateInvoice, invoiceRevoke 200, anonymous GET 404')

  // Estimate lifecycle, public /api/shared-estimate/:token headers/conflict/accept, and conversion.
  const { id: estimateId } = await run({
    op: 'draftEstimate',
    clientId,
    design: {
      dueDate: '2099-12-31',
      lineItems: [
        { id: 'est-line-1', title: 'Discovery', description: '', quantity: 2, unit: 'hrs', rateCents: 10000 },
      ],
    },
  })
  const { token: estToken } = await run({ op: 'estimateLink', id: estimateId })
  const pubEst = await sharedEstimate(origin, estToken)
  assert.equal(pubEst.number, expectedFirstEst)
  assert.equal(pubEst.amountCents, 20000)

  // Public POST abuse guards (foreign Origin, missing Origin, wrong Content-Type, >8 KiB body, malformed token).
  const respondUrl = origin + '/api/shared-estimate/' + estToken + '/respond'
  const validPayload = JSON.stringify({ revision: pubEst.revision, action: 'decline' })
  for (const [label, url, headers, body, expectedStatus] of [
    [
      'foreign origin',
      respondUrl,
      { origin: 'https://evil.example', 'Content-Type': 'application/json' },
      validPayload,
      403,
    ],
    ['missing origin', respondUrl, { 'Content-Type': 'application/json' }, validPayload, 403],
    ['wrong content-type', respondUrl, { origin, 'Content-Type': 'text/plain' }, validPayload, 403],
    [
      'oversized body',
      respondUrl,
      { origin, 'Content-Type': 'application/json' },
      JSON.stringify({ revision: pubEst.revision, action: 'decline', note: 'x'.repeat(9000) }),
      413,
    ],
    [
      'malformed token',
      origin + '/api/shared-estimate/bad-token/respond',
      { origin, 'Content-Type': 'application/json' },
      validPayload,
      404,
    ],
  ]) {
    const res = await fetch(url, { method: 'POST', headers, body })
    assert.equal(res.status, expectedStatus, `abuse guard failed for ${label}`)
    assertSecurityHeaders(res)
  }

  // Stale revision conflict returns 409 with updated PublicEstimate and security headers (B3).
  await run({
    op: 'editEstimate',
    id: estimateId,
    expectedRevision: pubEst.revision,
    design: {
      dueDate: '2099-12-31',
      lineItems: [
        { id: 'est-line-1', title: 'Discovery', description: '', quantity: 3, unit: 'hrs', rateCents: 10000 },
      ],
    },
  })
  const staleResp = await fetch(respondUrl, {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ revision: pubEst.revision, action: 'accept', signerName: 'Client Buyer' }),
  })
  assert.equal(staleResp.status, 409)
  assertSecurityHeaders(staleResp)
  const staleData = await staleResp.json()
  assertPublicEstimateShape(staleData.estimate)
  assert.equal(staleData.estimate.amountCents, 30000)
  assert.equal(staleData.estimate.revision, pubEst.revision + 1)

  // Accept with latest revision and verify idempotent replay + security headers.
  const acceptBody = JSON.stringify({
    revision: staleData.estimate.revision,
    action: 'accept',
    signerName: 'Client Buyer',
    note: 'Proceeding',
  })
  const acceptResp = await fetch(respondUrl, {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json' },
    body: acceptBody,
  })
  assert.equal(acceptResp.status, 200)
  assertSecurityHeaders(acceptResp)
  const accepted = await acceptResp.json()
  assertPublicEstimateShape(accepted)
  assert.equal(accepted.status, 'accepted')
  assert.equal(accepted.responseSource, 'client')
  const replayResp = await fetch(respondUrl, {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json' },
    body: acceptBody,
  })
  assert.equal(replayResp.status, 200)
  assertSecurityHeaders(replayResp)
  assertPublicEstimateShape(await replayResp.json())

  const { id: convertedInvoiceId } = await run({ op: 'convertEstimateToInvoice', id: estimateId })
  assert.match((await run({ op: 'convertEstimateToInvoice', id: estimateId }, 409)).error, /Converted/)
  // Public estimate remains 'accepted' (never 'invoiced') after conversion before revoke (P4-S7).
  const afterConvert = await sharedEstimate(origin, estToken)
  assert.equal(afterConvert.status, 'accepted')
  await run({ op: 'estimateRevoke', id: estimateId })
  await sharedEstimate(origin, estToken, 404)
  console.log(
    'estimateLink, abuse guards, security headers, stale 409, accept, replay 200, convert, revoke ok',
  )

  // Keep BOTH a live invoice link and a live estimate link active at backup time so restore non-revival is verified (P4-B3).
  const { id: liveInvId } = await run({
    op: 'draftInvoice',
    clientId,
    design: {
      lineItems: [
        { id: 'live-inv-1', title: 'Audit', description: '', quantity: 1, unit: 'hrs', rateCents: 8000 },
      ],
    },
  })
  await run({ op: 'issueInvoice', id: liveInvId })
  const { token: liveInvToken } = await run({ op: 'invoiceLink', id: liveInvId })
  const liveInv = await shared(origin, liveInvToken)
  assert.equal(liveInv.number, expectedLiveInv)

  const { id: liveEstId } = await run({
    op: 'draftEstimate',
    clientId,
    design: {
      dueDate: '2099-12-31',
      lineItems: [
        { id: 'live-est-1', title: 'Phase 2', description: '', quantity: 1, unit: 'hrs', rateCents: 9000 },
      ],
    },
  })
  const { token: liveEstToken } = await run({ op: 'estimateLink', id: liveEstId })
  const liveEst = await sharedEstimate(origin, liveEstToken)
  assert.equal(liveEst.number, expectedLiveEst)

  // Expense logging (standard + mileage), claiming onto invoice, non-taxable math, double-billing 409, and duplicate omitting expense lines.
  const { id: expCashId } = await run({
    op: 'logExpense',
    expense: {
      date: '2026-12-02',
      vendor: 'Airline Co',
      category: 'Travel',
      kind: 'amount',
      amountCents: 25000,
      taxCents: 2000,
      clientId,
      projectId,
      billable: true,
      receiptRef: 'https://receipts.example/air-1',
    },
  })
  const { id: expMileId } = await run({
    op: 'logExpense',
    expense: {
      date: '2026-12-03',
      vendor: 'Onsite visit',
      category: 'Mileage',
      kind: 'mileage',
      mileage: { distanceHundredths: 12000, unit: 'mi', rateMills: 725 },
      clientId,
      billable: true,
    },
  })
  const expDraftCmd = {
    op: 'draftInvoice',
    clientId,
    expenseIds: [expCashId, expMileId],
    design: { tax: { label: 'Tax', rate: 10, taxNumber: 'TX-1' } },
  }
  const { id: expInvId } = await run(expDraftCmd)
  const expInv = (await api('workspace')).invoices.find((i) => i.id === expInvId)
  // Both expense lines default to taxable: false so 10% tax adds $0.00 (25000 + 8700 = 33700).
  assert.equal(expInv.amountCents, 33700)
  assert.deepEqual(expInv.expenseIds, [expCashId, expMileId])
  assert.match((await run(expDraftCmd, 409)).error, /billed by invoice/)
  // Claimed expense allows metadata update and blocks billing update.
  await run({
    op: 'updateExpense',
    id: expCashId,
    expectedRevision: 1,
    expense: { description: 'Flight to client HQ' },
  })
  assert.match(
    (
      await run(
        {
          op: 'updateExpense',
          id: expCashId,
          expectedRevision: 2,
          expense: { pricing: { kind: 'amount', amountCents: 26000, taxCents: 0 } },
        },
        409,
      )
    ).error,
    /Cannot change billing fields/,
  )
  // Duplicate invoice omits kind === 'expense' lines so reimbursements are never silently double-billed.
  const { id: expDupId } = await run({ op: 'duplicateInvoice', id: expInvId })
  const expDup = (await api('workspace')).invoices.find((i) => i.id === expDupId)
  assert.deepEqual(expDup.expenseIds, [])
  assert.equal(expDup.amountCents, 0)
  await run({ op: 'discardInvoice', id: expDupId })
  console.log(
    'expenses (standard + mileage), non-taxable claim, double-billing 409, partial lock, duplicate ok',
  )

  // Milestone 4: Payment link modes, client portal /api/portal/:token headers/redaction/respond, and restore safety.
  await run({ op: 'updateBilling', billing: { defaultPaymentUrl: 'javascript:alert(1)' } }, 409)
  await run({ op: 'updateBilling', billing: { defaultPaymentUrl: 'https://buy.stripe.com/domain_default' } })
  assert.equal((await shared(origin, liveInvToken)).paymentUrl, 'https://buy.stripe.com/domain_default')
  await run({
    op: 'setInvoicePaymentLink',
    id: liveInvId,
    paymentLinkMode: 'custom',
    paymentUrl: 'https://pay.wise.com/custom_domain',
  })
  assert.equal((await shared(origin, liveInvToken)).paymentUrl, 'https://pay.wise.com/custom_domain')
  await run({ op: 'setInvoicePaymentLink', id: liveInvId, paymentLinkMode: 'none', paymentUrl: '' })
  assert.equal((await shared(origin, liveInvToken)).paymentUrl, undefined)
  await run({ op: 'setInvoicePaymentLink', id: liveInvId, paymentLinkMode: 'inherit', paymentUrl: '' })
  assert.equal((await shared(origin, liveInvToken)).paymentUrl, 'https://buy.stripe.com/domain_default')

  const { token: portalToken } = await run({ op: 'clientPortalLink', id: clientId })
  function assertPortalRedacted(data, secrets) {
    const serialized = JSON.stringify(data)
    assert.doesNotMatch(
      serialized,
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
      'portal payload leaked a UUID',
    )
    for (const secret of secrets) {
      assert(!serialized.includes(secret), `portal payload leaked ${secret}`)
    }
  }
  const portalSecrets = [
    clientId,
    id,
    liveInvId,
    liveEstId,
    estimateId,
    duplicateId,
    expInvId,
    portalToken,
    token,
    estToken,
    liveInvToken,
    liveEstToken,
    'private deposit reference',
    'private final reference',
  ]

  const portal = await sharedPortal(origin, portalToken)
  assert.equal(portal.client.name, 'Studio')
  assert.equal(portal.summary.openEstimateCount, 1)
  // P5-S4: Client portal contains ONLY Studio's 2 issued invoices — excludes drafts (duplicateId, expInvId) and other clients' invoices.
  assert.equal(portal.invoices.length, 2)
  assert(portal.invoices.every((i) => i.client === 'Studio' && i.status === 'issued'))
  const otherClientIssued = before.invoices.filter((i) => i.status === 'issued' && i.clientId !== clientId)
  assert(otherClientIssued.length > 0, 'expected prior issued invoices from another client in fixture')
  for (const other of otherClientIssued) {
    assert(
      !portal.invoices.some((i) => i.number === other.number),
      `portal leaked other client invoice ${other.number}`,
    )
  }
  assert(
    portal.invoices.some(
      (i) => i.number === expectedLiveInv && i.paymentUrl === 'https://buy.stripe.com/domain_default',
    ),
  )
  assert(portal.invoices.some((i) => i.number === expectedFirstInv && i.paymentUrl === undefined))
  assertPortalRedacted(portal, portalSecrets)

  // Portal respond abuse guards & stale 409 -> 200 accept.
  const portalRespondUrl = origin + '/api/portal/' + portalToken + '/respond'
  const portalEst = portal.estimates.find((e) => e.number === expectedLiveEst)
  assert(portalEst)
  for (const [label, url, headers, body, expectedStatus] of [
    [
      'portal foreign origin',
      portalRespondUrl,
      { origin: 'https://evil.example', 'Content-Type': 'application/json' },
      JSON.stringify({ ref: portalEst.ref, revision: portalEst.revision, action: 'decline' }),
      403,
    ],
    [
      'portal missing origin',
      portalRespondUrl,
      { 'Content-Type': 'application/json' },
      JSON.stringify({ ref: portalEst.ref, revision: portalEst.revision, action: 'decline' }),
      403,
    ],
    [
      'portal oversized body',
      portalRespondUrl,
      { origin, 'Content-Type': 'application/json' },
      JSON.stringify({
        ref: portalEst.ref,
        revision: portalEst.revision,
        action: 'decline',
        note: 'x'.repeat(9000),
      }),
      413,
    ],
    [
      'portal malformed token',
      origin + '/api/portal/bad-token/respond',
      { origin, 'Content-Type': 'application/json' },
      JSON.stringify({ ref: portalEst.ref, revision: portalEst.revision, action: 'decline' }),
      404,
    ],
  ]) {
    const res = await fetch(url, { method: 'POST', headers, body })
    assert.equal(res.status, expectedStatus, `abuse guard failed for ${label}`)
    assertSecurityHeaders(res)
  }

  const portalStale = await fetch(portalRespondUrl, {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ref: portalEst.ref,
      revision: portalEst.revision + 99,
      action: 'accept',
      signerName: 'Portal Buyer',
    }),
  })
  assert.equal(portalStale.status, 409)
  assertSecurityHeaders(portalStale)
  const portalStaleData = await portalStale.json()
  assert(portalStaleData.portal)
  assertPortalRedacted(portalStaleData.portal, portalSecrets)

  const portalAccept = await fetch(portalRespondUrl, {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ref: portalEst.ref,
      revision: portalEst.revision,
      action: 'accept',
      signerName: 'Portal Buyer',
    }),
  })
  assert.equal(portalAccept.status, 200)
  assertSecurityHeaders(portalAccept)
  const portalAccepted = await portalAccept.json()
  assert.equal(portalAccepted.summary.openEstimateCount, 0)
  assertPortalRedacted(portalAccepted, portalSecrets)
  console.log('clientPortalLink, payment URL modes, /api/portal/:token headers/redaction/guards/respond ok')

  // Recurring schedule create, activate, early run, and backup v7 round-trip.
  const { id: scheduleId } = await run({
    op: 'createRecurring',
    clientId,
    cadence: 'monthly',
    nextRunDate: '2099-05-01',
    mode: 'auto_draft',
    template: {
      lineItems: [
        { id: 'rec-line-1', title: 'Hosting', description: '', quantity: 1, unit: 'mo', rateCents: 25000 },
      ],
    },
  })
  await run({ op: 'setRecurringActive', id: scheduleId, expectedRevision: 1, active: true })
  const { id: recurringInvId } = await run({ op: 'runRecurringNow', id: scheduleId, expectedRevision: 2 })
  assert(recurringInvId)
  console.log('createRecurring, setRecurringActive, runRecurringNow 200 ok')

  const backup = await api('backup')
  assert.equal(backup.version, 7)
  assert.equal(backup.expenses.length, before.expenses.length + 2)
  const backupJson = JSON.stringify(backup)
  for (const secret of [token, estToken, liveInvToken, liveEstToken, portalToken]) {
    assert(!backupJson.includes(secret), 'share token leaked in backup JSON')
  }
  assert.doesNotMatch(backupJson, /"(?:digest|token|links|invoiceLinks|estimateLinks|clientLinks)":/)
  const runRow = backup.recurringRuns.find((r) => r.scheduleId === scheduleId)
  assert(runRow, 'expected recurringRuns row in backup')
  assert.equal(runRow.runDate, '2099-05-01')
  assert.equal(runRow.invoiceId, recurringInvId)
  // P5-S1: Flip reminders.enabled=true on the exported backup so verifyRestore genuinely proves restore forces true -> false.
  backup.billing.reminders.enabled = true
  backup.billing.reminders.activeFrom = '2026-01-01'
  return {
    backup,
    clientId,
    token,
    estToken,
    liveInvId,
    liveInvToken,
    liveEstId,
    liveEstToken,
    portalToken,
    draft,
    expDraftCmd,
    expCashId,
    expMileId,
    expInvId,
    id,
    projectId,
    duplicateId,
    estimateId,
    convertedInvoiceId,
    scheduleId,
    recurringInvId,
  }
}

export async function verifyRestore(api, origin, saved) {
  await api('restore', saved.backup)
  await shared(origin, saved.token, 404)
  await sharedEstimate(origin, saved.estToken, 404)
  await shared(origin, saved.liveInvToken, 404)
  await sharedEstimate(origin, saved.liveEstToken, 404)
  await sharedPortal(origin, saved.portalToken, 404)
  const expectedBackup = {
    ...saved.backup,
    billing: {
      ...saved.backup.billing,
      reminders: { ...saved.backup.billing.reminders, enabled: false },
    },
    recurringSchedules: saved.backup.recurringSchedules.map((s) => ({ ...s, active: false })),
  }
  assert.deepEqual(await api('backup'), expectedBackup)
  const state = await api('workspace')
  assert.equal(state.clients.find((c) => c.id === saved.clientId).activePortalLink, false)
  assert.equal(state.billing.reminders.enabled, false)
  assert.equal(state.billing.defaultPaymentUrl, 'https://buy.stripe.com/domain_default')
  const invoice = state.invoices.find((i) => i.id === saved.id)
  assert.equal(invoice.amountCents, 13500)
  assert.equal(invoice.paidTotalCents, 13500)
  assert.equal(invoice.balanceDueCents, 0)
  assert.equal(invoice.payments.length, 2)
  assert.equal(invoice.activeLink, false)
  assert.equal(state.invoices.find((i) => i.id === saved.liveInvId).activeLink, false)
  const project = state.projects.find((p) => p.id === saved.projectId)
  assert.equal(project.budgetType, 'hours')
  assert.equal(project.budgetValue, 600)
  assert(state.invoices.some((i) => i.id === saved.duplicateId && i.status === 'draft'))
  const est = state.estimates.find((e) => e.id === saved.estimateId)
  assert.equal(est.status, 'accepted')
  assert.equal(est.convertedInvoiceId, saved.convertedInvoiceId)
  assert.equal(est.activeLink, false)
  assert.equal(state.estimates.find((e) => e.id === saved.liveEstId).activeLink, false)
  const sched = state.recurringSchedules.find((s) => s.id === saved.scheduleId)
  // Restored recurring schedules ALWAYS import paused (B7).
  assert.equal(sched.active, false)
  assert.equal(sched.runCount, 1)
  assert.equal(sched.runs[0].invoiceId, saved.recurringInvId)
  assert.equal(state.expenses.length, saved.backup.expenses.length)
  assert.equal(state.expenses.find((e) => e.id === saved.expMileId)?.amountCents, 8700)
  assert.deepEqual(state.invoices.find((i) => i.id === saved.expInvId)?.expenseIds, [
    saved.expCashId,
    saved.expMileId,
  ])
  assert.match((await api('run', { ...saved.draft, requestId: randomUUID() }, 409)).error, /billed/)
  assert.match((await api('run', { ...saved.expDraftCmd, requestId: randomUUID() }, 409)).error, /billed/)
  await api('restore', saved.backup, 409)
  console.log(
    'Backup v7 restored on second Worker, portal links revoked, reminders disabled, expenses/claims/estimates/recurring paused invariants preserved, nonempty restore 409',
  )
  return expectedBackup
}
