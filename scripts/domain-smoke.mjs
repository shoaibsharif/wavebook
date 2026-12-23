import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

async function shared(origin, token, expected = 200) {
  const response = await fetch(origin + '/api/shared-invoice/' + token)
  assert.equal(response.status, expected)
  const data = await response.json()
  assert.doesNotMatch(JSON.stringify(data), /"(?:id|clientId|entryIds|paymentNote)":/)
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
  })
  const { id: serviceId } = await run({ op: 'addService', name: 'Design', rateCents: 10000 })
  await run({ op: 'updateBilling', billing: { invoicePrefix: 'WEB-', businessName: 'Studio North' } })
  const { id: entryId } = await run({
    op: 'logTime',
    entry: { clientId, projectId, serviceId, date: '2026-12-01', minutes: 90, note: 'Design review' },
  })
  console.log('addClient, addProject, addService, updateBilling, logTime 200')
  const draft = { op: 'draftInvoice', clientId, entryIds: [entryId] }
  const { id } = await run(draft)
  const state = await api('workspace')
  assert.equal(state.entries.find((e) => e.id === entryId).invoiceId, id)
  assert.equal(state.invoices.find((i) => i.id === id).amountCents, 15000)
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
  assert.equal(invoice.number, 'WEB-0001')
  assert.equal(invoice.status, 'issued')
  console.log('editDraft, issueInvoice, invoiceLink 200, anonymous GET 200, redacted, WEB-0001, 13500 cents')
  await run({ op: 'markPaid', id, paymentNote: 'private reference' })
  const paid = await shared(origin, token)
  assert(paid.paidAt)
  assert(!JSON.stringify(paid).includes('private reference'))
  await run({ op: 'invoiceRevoke', id })
  await shared(origin, token, 404)
  console.log('markPaid, invoiceRevoke 200, anonymous GET 404')
  const backup = await api('backup')
  assert.equal(backup.version, 3)
  assert(!JSON.stringify(backup).includes(token))
  return { backup, token, draft, id }
}

export async function verifyRestore(api, origin, saved) {
  await api('restore', saved.backup)
  await shared(origin, saved.token, 404)
  assert.deepEqual(await api('backup'), saved.backup)
  const invoice = (await api('workspace')).invoices.find((i) => i.id === saved.id)
  assert.equal(invoice.amountCents, 13500)
  assert.equal(invoice.activeLink, false)
  assert.match((await api('run', { ...saved.draft, requestId: randomUUID() }, 409)).error, /billed/)
  await api('restore', saved.backup, 409)
  console.log('Backup v3 restored on second Worker, exact round trip, claims preserved, nonempty restore 409')
}
