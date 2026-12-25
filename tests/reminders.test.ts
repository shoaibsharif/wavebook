import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import type { EmailPayload, EmailTransport } from '../src/server/email'
import { runDueReminders } from '../src/server/reminders'
import { Store, type ReminderFinalizeInput, type StoreStorage } from '../src/server/store'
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

let seq = 0
function createWorkspace(timeZone = 'America/New_York') {
  const storage = memoryStorage()
  const store = new Store(storage, timeZone)
  const run = (a: Action) => store.run({ ...a, requestId: `rem-${++seq}` })
  return { storage, store, run }
}

const sender = { fromEmail: 'billing@studio.example', replyTo: 'owner@studio.example' }

test('reminders enforce B1 reverse-step superseding, 90-day cap/97-day grace, B2 activeFrom backlog & restore safety, and B5 sendHourLocal gating', async (t) => {
  // 2026-06-15 00:05 America/New_York = 04:05Z (Milestone 2 recurring alarm hour, BEFORE 09:00 local reminder hour!)
  const earlyMs = Date.parse('2026-06-15T04:05:00Z')
  const nineAmMs = Date.parse('2026-06-15T13:00:00Z')
  t.mock.timers.enable({ apis: ['Date'], now: earlyMs })

  const { storage, store, run } = createWorkspace('America/New_York')
  const { id: clientId } = await run({
    op: 'addClient',
    name: 'Northstar',
    email: 'ap@northstar.example',
    rateCents: 10000,
  })
  await run({
    op: 'updateBilling',
    billing: {
      businessName: 'Cedar Studio',
      defaultPaymentUrl: 'https://buy.stripe.com/pay_123',
      emailFrom: 'billing@studio.example',
      reminders: { enabled: true, daysAfterDue: [7, 14, 30], sendHourLocal: 9 },
    },
  })
  assert.equal(store.read().billing.reminders.activeFrom, '2026-06-15')

  async function createOverdue(dueDate: string, amountCents = 20000) {
    const { id } = await run({
      op: 'draftInvoice',
      clientId,
      design: {
        issueDate: '2026-01-01',
        dueDate,
        lineItems: [
          { id: `l-${seq}`, title: 'Work', description: '', quantity: 1, unit: '', rateCents: amountCents },
        ],
      },
    })
    await run({ op: 'issueInvoice', id })
    await run({ op: 'markSent', id })
    return id
  }

  // Invoice A: due 2026-06-01 -> step 14 falls on 2026-06-15 (>= activeFrom) while step 7 fell on 2026-06-08 (< activeFrom).
  const invA = await createOverdue('2026-06-01', 25000)
  // Invoice B: due 2026-04-01 -> step 7/14/30 all fell BEFORE activeFrom 2026-06-15 -> MUST be skipped (B2 backlog guard).
  const invB = await createOverdue('2026-04-01', 15000)
  // Invoice C: due 2026-03-01 -> 106 days overdue (> 97 day cutoff) -> MUST be skipped even if activeFrom were older (B1).
  const invC = await createOverdue('2026-03-01', 15000)

  const calls: { payload: EmailPayload; key: string }[] = []
  const transport: EmailTransport = {
    async send(payload, key) {
      calls.push({ payload, key })
      return { kind: 'sent', providerId: `re_${calls.length}` }
    },
  }

  // B5: At 00:05 local time, reminder dispatcher MUST send zero emails, while nextWakeAt returns 09:00 local (13:00Z).
  assert.equal(store.nextWakeAt(earlyMs, { emailReady: false }), null)
  assert.equal(store.nextWakeAt(earlyMs, { emailReady: true }), nineAmMs)
  const earlyRun = await runDueReminders(store, transport, sender, earlyMs)
  assert.equal(earlyRun.processed, 0)
  assert.equal(calls.length, 0)

  // At 09:00 local time: ONLY Invoice A step 14 fires! Never mints /i/ or /c/ links!
  t.mock.timers.setTime(nineAmMs)
  const nineRun = await runDueReminders(store, transport, sender, nineAmMs)
  assert.equal(nineRun.processed, 1)
  assert.equal(nineRun.sent, 1)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].key, `wb-rem-${invA}-2026-06-01-s14`)
  assert(calls[0].payload.text.includes('$250.00'))
  assert(calls[0].payload.text.includes('https://buy.stripe.com/pay_123'))
  assert(!calls[0].payload.text.includes('/i/'))
  assert(!calls[0].payload.text.includes('/c/'))
  // Zero share links or portal links were created by the reminder.
  assert.equal(storage.db.prepare('SELECT COUNT(*) AS n FROM wb_invoice_links').get()?.n, 0)
  assert.equal(storage.db.prepare('SELECT COUNT(*) AS n FROM wb_client_links').get()?.n, 0)

  // Second run at same timestamp sends 0 (idempotent) and never backfills lower step 7.
  const secondRun = await runDueReminders(store, transport, sender, nineAmMs + 60_000)
  assert.equal(secondRun.processed, 0)
  assert.equal(calls.length, 1)
  assert.equal(
    storage.db.prepare(`SELECT COUNT(*) AS n FROM wb_invoice_reminders WHERE invoice_id=?`).get(invB)?.n,
    0,
  )
  assert.equal(
    storage.db.prepare(`SELECT COUNT(*) AS n FROM wb_invoice_reminders WHERE invoice_id=?`).get(invC)?.n,
    0,
  )

  // B2: Backup exports sent/pending/unknown reminder steps as consumed; restore forces reminders.enabled=false and skips step 14 even after re-enabling!
  const backup = store.backup()
  const backedInvA = backup.invoices.find((i) => i.id === invA)!
  assert.deepEqual(backedInvA.consumedReminders, [{ dueDate: '2026-06-01', step: 14, status: 'sent' }])

  const restored = new Store(memoryStorage(), 'America/New_York')
  restored.restore(backup)
  assert.equal(restored.read().billing.reminders.enabled, false)
  // Re-enable reminders on restored workspace -> step 14 is already consumed so 0 emails sent on 2026-06-15!
  await restored.run({
    op: 'updateBilling',
    requestId: 're-enable-after-restore',
    billing: { reminders: { enabled: true, daysAfterDue: [7, 14, 30], sendHourLocal: 9 } },
  })
  const afterRestoreRun = await runDueReminders(restored, transport, sender, nineAmMs)
  assert.equal(afterRestoreRun.processed, 0)
  assert.equal(calls.length, 1)
})

test('reminders enforce B3 exact payload retry, 23h unknown cutoff, reclaim eligibility, and claim_id finalize fence', async (t) => {
  const startMs = Date.parse('2026-06-15T13:00:00Z') // 09:00 EDT
  t.mock.timers.enable({ apis: ['Date'], now: startMs })
  const { storage, store, run } = createWorkspace('America/New_York')
  const { id: clientId } = await run({
    op: 'addClient',
    name: 'Beacon',
    email: 'ap@beacon.example',
    rateCents: 10000,
  })
  await run({
    op: 'updateBilling',
    billing: {
      emailFrom: 'billing@studio.example',
      reminders: { enabled: true, daysAfterDue: [7], sendHourLocal: 9 },
    },
  })
  const { id: invId } = await run({
    op: 'draftInvoice',
    clientId,
    design: {
      issueDate: '2026-06-01',
      dueDate: '2026-06-08',
      lineItems: [{ id: 'l1', title: 'Audit', description: '', quantity: 1, unit: '', rateCents: 30000 }],
    },
  })
  await run({ op: 'issueInvoice', id: invId })
  await run({ op: 'markSent', id: invId })

  const sentPayloads: { key: string; json: string }[] = []
  let mode: ReminderFinalizeInput = { kind: 'ambiguous', error: '503 upstream' }
  const transport: EmailTransport = {
    async send(payload, key) {
      sentPayloads.push({ key, json: JSON.stringify(payload) })
      return mode
    },
  }

  // Attempt 1 -> ambiguous 503 -> stays pending with next_attempt_at = +5 min.
  await runDueReminders(store, transport, sender, startMs)
  assert.equal(sentPayloads.length, 1)
  const row1 = storage.db
    .prepare(`SELECT status, attempt_count, next_attempt_at FROM wb_invoice_reminders WHERE invoice_id=?`)
    .get(invId) as { status: string; attempt_count: number; next_attempt_at: string }
  assert.equal(row1.status, 'pending')
  assert.equal(row1.attempt_count, 1)
  assert.equal(Date.parse(row1.next_attempt_at), startMs + 300_000)

  // Attempt 2 at +5 min -> retries EXACT same stored payload_json and Idempotency-Key!
  await runDueReminders(store, transport, sender, startMs + 300_000)
  assert.equal(sentPayloads.length, 2)
  assert.equal(sentPayloads[1].key, sentPayloads[0].key)
  assert.equal(sentPayloads[1].json, sentPayloads[0].json)

  // Reclaim check: if balance changes after an ambiguous attempt -> marks 'unknown', NEVER resends!
  await run({
    op: 'recordPayment',
    invoiceId: invId,
    amountCents: 10000,
    paidAt: '2026-06-15',
    method: 'card',
  })
  const afterBalanceChange = await runDueReminders(store, transport, sender, startMs + 300_000 + 900_000)
  assert.equal(afterBalanceChange.processed, 0)
  assert.equal(sentPayloads.length, 2)
  assert.equal(
    storage.db.prepare(`SELECT status FROM wb_invoice_reminders WHERE invoice_id=?`).get(invId)?.status,
    'unknown',
  )
  assert.equal(store.read().emailDeliveries.find((d) => d.documentId === invId)?.status, 'unknown')

  // Test 23h cutoff -> unknown, and paid/paused -> cancelled, and stale claim_id fence -> applied:false with 0 delivery inserts.
  const { id: inv2 } = await run({
    op: 'draftInvoice',
    clientId,
    design: {
      issueDate: '2026-06-01',
      dueDate: '2026-06-08',
      lineItems: [{ id: 'l2', title: 'Phase 2', description: '', quantity: 1, unit: '', rateCents: 10000 }],
    },
  })
  await run({ op: 'issueInvoice', id: inv2 })
  await run({ op: 'markSent', id: inv2 })

  const claim2 = store.claimNextDueReminder(startMs, sender)!
  assert(claim2)
  // Simulate crash lease expiry + another worker finalizing or stale claim_id mismatch:
  const staleFin = store.finalizeReminderAttempt(
    { ...claim2, claimId: 'wrong-claim-id' },
    { kind: 'sent', providerId: 're_stale' },
    startMs + 1_000,
  )
  assert.equal(staleFin.applied, false)
  assert.equal(store.read().emailDeliveries.filter((d) => d.documentId === inv2).length, 0)

  // Advance past 23h idempotency window -> transitions pending to unknown without sending.
  const after23h = store.claimNextDueReminder(startMs + 23 * 3_600_000 + 1, sender)
  assert.equal(after23h, null)
  assert.equal(
    storage.db.prepare(`SELECT status FROM wb_invoice_reminders WHERE invoice_id=?`).get(inv2)?.status,
    'unknown',
  )

  // Paid while pending -> cancelled without sending!
  const { id: inv3 } = await run({
    op: 'draftInvoice',
    clientId,
    design: {
      issueDate: '2026-06-01',
      dueDate: '2026-06-08',
      lineItems: [{ id: 'l3', title: 'Phase 3', description: '', quantity: 1, unit: '', rateCents: 10000 }],
    },
  })
  await run({ op: 'issueInvoice', id: inv3 })
  await run({ op: 'markSent', id: inv3 })
  mode = { kind: 'ambiguous', error: 'timeout' }
  await runDueReminders(store, transport, sender, startMs)
  await run({
    op: 'recordPayment',
    invoiceId: inv3,
    amountCents: 10000,
    paidAt: '2026-06-15',
    method: 'card',
  })
  const countBeforeCancel = sentPayloads.length
  await runDueReminders(store, transport, sender, startMs + 300_000)
  assert.equal(sentPayloads.length, countBeforeCancel)
  assert.equal(
    storage.db.prepare(`SELECT status FROM wb_invoice_reminders WHERE invoice_id=?`).get(inv3)?.status,
    'unknown',
  )
  assert.equal(store.read().emailDeliveries.find((d) => d.documentId === inv3)?.status, 'unknown')
})

test('reminders handle B4 Resend error classification (429 rate/quota, 401/403 configError, 409, 422) and 10/tick batch cap', async (t) => {
  const startMs = Date.parse('2026-06-15T13:00:00Z')
  t.mock.timers.enable({ apis: ['Date'], now: startMs })
  const { storage, store, run } = createWorkspace('America/New_York')
  const { id: clientId } = await run({
    op: 'addClient',
    name: 'Delta',
    email: 'ap@delta.example',
    rateCents: 10000,
  })
  await run({
    op: 'updateBilling',
    billing: {
      emailFrom: 'billing@studio.example',
      reminders: { enabled: true, daysAfterDue: [7], sendHourLocal: 9 },
    },
  })

  const invoiceIds: string[] = []
  for (let i = 0; i < 12; i++) {
    const { id } = await run({
      op: 'draftInvoice',
      clientId,
      design: {
        issueDate: '2026-06-01',
        dueDate: '2026-06-08',
        lineItems: [
          { id: `lb-${i}`, title: `Inv ${i}`, description: '', quantity: 1, unit: '', rateCents: 1000 },
        ],
      },
    })
    await run({ op: 'issueInvoice', id })
    await run({ op: 'markSent', id })
    invoiceIds.push(id)
  }

  let outcome: ReminderFinalizeInput = { kind: 'config_error', error: 'Invalid API key' }
  const transport: EmailTransport = {
    async send() {
      return outcome
    },
  }

  // 401/403 config_error stops batch after 1 call, does NOT consume step, sets emailHealth.configError, pauses wakeups.
  const cfgRun = await runDueReminders(store, transport, sender, startMs)
  assert.equal(cfgRun.processed, 1)
  assert.equal(cfgRun.stoppedEarly, true)
  assert.equal(storage.db.prepare('SELECT COUNT(*) AS n FROM wb_invoice_reminders').get()?.n, 0)
  assert(store.emailHealth().configError)
  assert.equal(store.nextReminderWakeAt(startMs), null)

  // Updating email settings clears configError and re-arms reminders!
  await run({ op: 'updateBilling', billing: { emailFrom: 'billing@verified.example' } })
  assert.equal(store.emailHealth().configError, undefined)
  assert(store.nextReminderWakeAt(startMs) !== null)

  // 429 quota_exceeded stops batch after 1 call, sets quotaDeferUntil, does NOT consume step.
  outcome = { kind: 'quota_exceeded', retryAfterMs: 3_600_000, error: 'Daily quota exceeded' }
  const quotaRun = await runDueReminders(store, transport, sender, startMs)
  assert.equal(quotaRun.processed, 1)
  assert.equal(quotaRun.stoppedEarly, true)
  assert.equal(storage.db.prepare('SELECT COUNT(*) AS n FROM wb_invoice_reminders').get()?.n, 0)
  assert.equal(store.nextReminderWakeAt(startMs), startMs + 3_600_000)

  // Advance past quota defer -> 429 rate_limited stops batch, preserves attempt_count=0, schedules retry honoring Retry-After.
  const afterQuotaMs = startMs + 3_600_000 + 1_000
  outcome = { kind: 'rate_limited', retryAfterMs: 120_000, error: 'Rate limit' }
  const rlRun = await runDueReminders(store, transport, sender, afterQuotaMs)
  assert.equal(rlRun.processed, 1)
  assert.equal(rlRun.stoppedEarly, true)
  const rlRow = storage.db
    .prepare('SELECT attempt_count, had_ambiguous_attempt, next_attempt_at FROM wb_invoice_reminders LIMIT 1')
    .get() as { attempt_count: number; had_ambiguous_attempt: number; next_attempt_at: string }
  assert.equal(rlRow.attempt_count, 0)
  assert.equal(rlRow.had_ambiguous_attempt, 0)
  assert.equal(Date.parse(rlRow.next_attempt_at), afterQuotaMs + 120_000)

  // Advance past retry-after -> 12 due invoices process in batch of 10 with hasMore=true, then remaining 2 on next tick!
  const batchMs = afterQuotaMs + 120_000
  outcome = { kind: 'sent', providerId: 're_batch' }
  const batch1 = await runDueReminders(store, transport, sender, batchMs)
  assert.equal(batch1.processed, 10)
  assert.equal(batch1.sent, 10)
  assert.equal(batch1.hasMore, true)
  assert.equal(store.nextReminderWakeAt(batchMs), batchMs + 60_000)

  const batch2 = await runDueReminders(store, transport, sender, batchMs + 60_000)
  assert.equal(batch2.processed, 2)
  assert.equal(batch2.sent, 2)
  assert.equal(batch2.hasMore, false)
  assert.equal(store.nextReminderWakeAt(batchMs + 60_000), null)
})
