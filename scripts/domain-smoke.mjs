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
  await run({ op: 'updateBilling', billing: { invoicePrefix: 'WEB-', businessName: 'Studio North' } })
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
  assert.equal(invoice.number, 'WEB-0001')
  assert.equal(invoice.status, 'issued')
  console.log('editDraft, issueInvoice, invoiceLink 200, anonymous GET 200, redacted, WEB-0001, 13500 cents')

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
  const backup = await api('backup')
  assert.equal(backup.version, 4)
  assert(!JSON.stringify(backup).includes(token))
  return { backup, token, draft, id, projectId, duplicateId }
}

export async function verifyRestore(api, origin, saved) {
  await api('restore', saved.backup)
  await shared(origin, saved.token, 404)
  assert.deepEqual(await api('backup'), saved.backup)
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
  assert.match((await api('run', { ...saved.draft, requestId: randomUUID() }, 409)).error, /billed/)
  await api('restore', saved.backup, 409)
  console.log(
    'Backup v4 restored on second Worker, exact round trip, payments/budgets/claims preserved, nonempty restore 409',
  )
}
