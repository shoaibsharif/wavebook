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

async function sharedEstimate(origin, token, expected = 200) {
  const response = await fetch(origin + '/api/shared-estimate/' + token)
  assert.equal(response.status, expected)
  assert.equal(response.headers.get('content-security-policy'), "frame-ancestors 'none'")
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow')
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  const data = await response.json()
  assert.doesNotMatch(JSON.stringify(data), /"(?:id|clientId|convertedInvoiceId|activeLink)":/)
  return data
}

export async function verifyInvoice(api, origin) {
  const run = (action, status) => api('run', { ...action, requestId: randomUUID() }, status)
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
  assert.match(invoice.number, /^WEB-\d{4}$/)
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
  assert.match(pubEst.number, /^QTE-\d{4}$/)
  assert.equal(pubEst.amountCents, 20000)

  // Stale revision conflict returns 409 with updated PublicEstimate (B3).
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
  const staleResp = await fetch(origin + '/api/shared-estimate/' + estToken + '/respond', {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ revision: pubEst.revision, action: 'accept', signerName: 'Client Buyer' }),
  })
  assert.equal(staleResp.status, 409)
  const staleData = await staleResp.json()
  assert.equal(staleData.estimate.amountCents, 30000)
  assert.equal(staleData.estimate.revision, pubEst.revision + 1)

  // Accept with latest revision and verify idempotent replay.
  const acceptBody = JSON.stringify({
    revision: staleData.estimate.revision,
    action: 'accept',
    signerName: 'Client Buyer',
    note: 'Proceeding',
  })
  const acceptResp = await fetch(origin + '/api/shared-estimate/' + estToken + '/respond', {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json' },
    body: acceptBody,
  })
  assert.equal(acceptResp.status, 200)
  const accepted = await acceptResp.json()
  assert.equal(accepted.status, 'accepted')
  assert.equal(accepted.responseSource, 'client')
  const replayResp = await fetch(origin + '/api/shared-estimate/' + estToken + '/respond', {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json' },
    body: acceptBody,
  })
  assert.equal(replayResp.status, 200)

  const { id: convertedInvoiceId } = await run({ op: 'convertEstimateToInvoice', id: estimateId })
  assert.match((await run({ op: 'convertEstimateToInvoice', id: estimateId }, 409)).error, /Converted/)
  await run({ op: 'estimateRevoke', id: estimateId })
  await sharedEstimate(origin, estToken, 404)
  console.log('estimateLink, security headers, stale 409, client accept, replay 200, convert, revoke 404 ok')

  // Recurring schedule create, activate, early run, and backup v5 round-trip.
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
  assert.equal(backup.version, 5)
  assert(!JSON.stringify(backup).includes(token))
  assert(!JSON.stringify(backup).includes(estToken))
  return {
    backup,
    token,
    estToken,
    draft,
    id,
    projectId,
    duplicateId,
    estimateId,
    convertedInvoiceId,
    scheduleId,
  }
}

export async function verifyRestore(api, origin, saved) {
  await api('restore', saved.backup)
  await shared(origin, saved.token, 404)
  await sharedEstimate(origin, saved.estToken, 404)
  const expectedBackup = {
    ...saved.backup,
    recurringSchedules: saved.backup.recurringSchedules.map((s) => ({ ...s, active: false })),
  }
  assert.deepEqual(await api('backup'), expectedBackup)
  const state = await api('workspace')
  const invoice = state.invoices.find((i) => i.id === saved.id)
  assert.equal(invoice.amountCents, 13500)
  assert.equal(invoice.paidTotalCents, 13500)
  assert.equal(invoice.balanceDueCents, 0)
  assert.equal(invoice.payments.length, 2)
  assert.equal(invoice.activeLink, false)
  const project = state.projects.find((p) => p.id === saved.projectId)
  assert.equal(project.budgetType, 'hours')
  assert.equal(project.budgetValue, 600)
  assert(state.invoices.some((i) => i.id === saved.duplicateId && i.status === 'draft'))
  const est = state.estimates.find((e) => e.id === saved.estimateId)
  assert.equal(est.status, 'accepted')
  assert.equal(est.convertedInvoiceId, saved.convertedInvoiceId)
  assert.equal(est.activeLink, false)
  const sched = state.recurringSchedules.find((s) => s.id === saved.scheduleId)
  // Restored recurring schedules ALWAYS import paused (B7).
  assert.equal(sched.active, false)
  assert.equal(sched.runCount, 1)
  assert.match((await api('run', { ...saved.draft, requestId: randomUUID() }, 409)).error, /billed/)
  await api('restore', saved.backup, 409)
  console.log(
    'Backup v5 restored on second Worker, estimates/recurring paused invariant preserved, nonempty restore 409',
  )
  return expectedBackup
}
