import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { classifyResendResponse, type EmailPayload, type EmailTransport } from '../src/server/email'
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

  // P4-B4: Attempt 2 after advancing across midnight (+18h, so daysOverdue would change 7 -> 8 if rebuilt)
  // MUST still send the EXACT byte-identical stored payload_json and Idempotency-Key!
  const nextDayRetryMs = startMs + 18 * 3_600_000
  t.mock.timers.setTime(nextDayRetryMs)
  await runDueReminders(store, transport, sender, nextDayRetryMs)
  assert.equal(sentPayloads.length, 2)
  assert.equal(sentPayloads[1].key, sentPayloads[0].key)
  assert.equal(sentPayloads[1].json, sentPayloads[0].json)
  assert(sentPayloads[1].json.includes('7 days past due'))
  t.mock.timers.setTime(startMs)

  // Reclaim check: if balance changes after an ambiguous attempt -> marks 'unknown', NEVER resends!
  await run({
    op: 'recordPayment',
    invoiceId: invId,
    amountCents: 10000,
    paidAt: '2026-06-15',
    method: 'card',
  })
  const afterBalanceChange = await runDueReminders(store, transport, sender, nextDayRetryMs + 900_000)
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

test('reminders enforce all off-switches with positive controls (P4-B2)', async (t) => {
  const startMs = Date.parse('2026-06-15T13:00:00Z') // 09:00 EDT
  t.mock.timers.enable({ apis: ['Date'], now: startMs })

  async function seedInvoice(
    store: Store,
    run: (a: Action) => Promise<{ id: string }>,
    clientId: string,
    { markSent = true } = {},
  ) {
    const { id } = await run({
      op: 'draftInvoice',
      clientId,
      design: {
        issueDate: '2026-06-01',
        dueDate: '2026-06-08',
        lineItems: [
          { id: `l-${seq}`, title: 'Work', description: '', quantity: 1, unit: '', rateCents: 10000 },
        ],
      },
    })
    await run({ op: 'issueInvoice', id })
    if (markSent) await run({ op: 'markSent', id })
    assert(store.read().invoices.some((i) => i.id === id))
    return id
  }

  // 1) reminders.enabled = false -> 0 sends; enable -> 1 send.
  {
    const { store, run } = createWorkspace('America/New_York')
    const { id: clientId } = await run({
      op: 'addClient',
      name: 'C1',
      email: 'ap@c1.example',
      rateCents: 10000,
    })
    await run({
      op: 'updateBilling',
      billing: {
        emailFrom: 'billing@studio.example',
        reminders: { enabled: false, daysAfterDue: [7], sendHourLocal: 9 },
      },
    })
    await seedInvoice(store, run, clientId)
    let calls = 0
    const transport: EmailTransport = {
      async send() {
        calls++
        return { kind: 'sent', providerId: 're_1' }
      },
    }
    assert.equal((await runDueReminders(store, transport, sender, startMs)).sent, 0)
    assert.equal(calls, 0)
    await run({
      op: 'updateBilling',
      billing: { reminders: { enabled: true, daysAfterDue: [7], sendHourLocal: 9 } },
    })
    assert.equal((await runDueReminders(store, transport, sender, startMs)).sent, 1)
    assert.equal(calls, 1)
  }

  // 2) Invoice paused before first attempt -> 0 sends; unpause -> 1 send.
  {
    const { store, run } = createWorkspace('America/New_York')
    const { id: clientId } = await run({
      op: 'addClient',
      name: 'C2',
      email: 'ap@c2.example',
      rateCents: 10000,
    })
    await run({
      op: 'updateBilling',
      billing: {
        emailFrom: 'billing@studio.example',
        reminders: { enabled: true, daysAfterDue: [7], sendHourLocal: 9 },
      },
    })
    const invId = await seedInvoice(store, run, clientId)
    await run({ op: 'setInvoiceRemindersPaused', id: invId, paused: true })
    let calls = 0
    const transport: EmailTransport = {
      async send() {
        calls++
        return { kind: 'sent', providerId: 're_2' }
      },
    }
    assert.equal((await runDueReminders(store, transport, sender, startMs)).sent, 0)
    assert.equal(calls, 0)
    await run({ op: 'setInvoiceRemindersPaused', id: invId, paused: false })
    assert.equal((await runDueReminders(store, transport, sender, startMs)).sent, 1)
    assert.equal(calls, 1)
  }

  // 3) Invoice paused while pending: !hadAmbiguous -> cancelled (no unknown delivery), hadAmbiguous -> unknown WITH delivery row!
  {
    const { storage, store, run } = createWorkspace('America/New_York')
    const { id: clientId } = await run({
      op: 'addClient',
      name: 'C3',
      email: 'ap@c3.example',
      rateCents: 10000,
    })
    await run({
      op: 'updateBilling',
      billing: {
        emailFrom: 'billing@studio.example',
        reminders: { enabled: true, daysAfterDue: [7], sendHourLocal: 9 },
      },
    })
    const invClean = await seedInvoice(store, run, clientId)
    let calls = 0
    const rateLimitTransport: EmailTransport = {
      async send() {
        calls++
        return { kind: 'rate_limited', retryAfterMs: 60_000, error: '429' }
      },
    }
    await runDueReminders(store, rateLimitTransport, sender, startMs)
    assert.equal(calls, 1)
    await run({ op: 'setInvoiceRemindersPaused', id: invClean, paused: true })
    await runDueReminders(store, rateLimitTransport, sender, startMs + 60_000)
    assert.equal(calls, 1)
    assert.equal(
      storage.db.prepare(`SELECT status FROM wb_invoice_reminders WHERE invoice_id=?`).get(invClean)?.status,
      'cancelled',
    )
    assert.equal(store.read().emailDeliveries.filter((d) => d.documentId === invClean).length, 0)

    const invAmbig = await seedInvoice(store, run, clientId)
    const ambigTransport: EmailTransport = {
      async send() {
        calls++
        return { kind: 'ambiguous', error: '503' }
      },
    }
    await runDueReminders(store, ambigTransport, sender, startMs)
    assert.equal(calls, 2)
    await run({ op: 'setInvoiceRemindersPaused', id: invAmbig, paused: true })
    await runDueReminders(store, ambigTransport, sender, startMs + 300_000)
    assert.equal(calls, 2)
    assert.equal(
      storage.db.prepare(`SELECT status FROM wb_invoice_reminders WHERE invoice_id=?`).get(invAmbig)?.status,
      'unknown',
    )
    assert.equal(store.read().emailDeliveries.find((d) => d.documentId === invAmbig)?.status, 'unknown')
  }

  // 3b) Slice C S4: Disabling reminders globally while retries are pending (both clean and ambiguous).
  {
    const { storage, store, run } = createWorkspace('America/New_York')
    const { id: clientId } = await run({
      op: 'addClient',
      name: 'C3b',
      email: 'ap@c3b.example',
      rateCents: 10000,
    })
    await run({
      op: 'updateBilling',
      billing: {
        emailFrom: 'billing@studio.example',
        reminders: { enabled: true, daysAfterDue: [7], sendHourLocal: 9 },
      },
    })
    const idA = await seedInvoice(store, run, clientId)
    const idB = await seedInvoice(store, run, clientId)
    let calls = 0
    const claim1 = store.claimNextDueReminder(startMs, sender)!
    const invClean = claim1.invoiceId
    store.finalizeReminderAttempt(
      claim1,
      { kind: 'rate_limited', retryAfterMs: 60_000, error: '429' },
      startMs,
    )
    const claim2 = store.claimNextDueReminder(startMs, sender)!
    const invAmbig = claim2.invoiceId
    assert.deepEqual(new Set([invClean, invAmbig]), new Set([idA, idB]))
    store.finalizeReminderAttempt(claim2, { kind: 'ambiguous', error: '503' }, startMs)

    await run({
      op: 'updateBilling',
      billing: { reminders: { enabled: false, daysAfterDue: [7], sendHourLocal: 9 } },
    })
    const disabledTransport: EmailTransport = {
      async send() {
        calls++
        return { kind: 'sent', providerId: 're_never' }
      },
    }
    const res = await runDueReminders(store, disabledTransport, sender, startMs + 300_000)
    assert.equal(res.sent, 0)
    assert.equal(calls, 0)
    assert.equal(
      storage.db.prepare(`SELECT status FROM wb_invoice_reminders WHERE invoice_id=?`).get(invClean)?.status,
      'cancelled',
    )
    assert.equal(
      storage.db.prepare(`SELECT status FROM wb_invoice_reminders WHERE invoice_id=?`).get(invAmbig)?.status,
      'unknown',
    )
    assert.equal(store.read().emailDeliveries.find((d) => d.documentId === invAmbig)?.status, 'unknown')
  }

  // 4) Issued invoice not marked sent -> 0 sends; markSent -> 1 send.
  {
    const { store, run } = createWorkspace('America/New_York')
    const { id: clientId } = await run({
      op: 'addClient',
      name: 'C4',
      email: 'ap@c4.example',
      rateCents: 10000,
    })
    await run({
      op: 'updateBilling',
      billing: {
        emailFrom: 'billing@studio.example',
        reminders: { enabled: true, daysAfterDue: [7], sendHourLocal: 9 },
      },
    })
    const invId = await seedInvoice(store, run, clientId, { markSent: false })
    let calls = 0
    const transport: EmailTransport = {
      async send() {
        calls++
        return { kind: 'sent', providerId: 're_4' }
      },
    }
    assert.equal((await runDueReminders(store, transport, sender, startMs)).sent, 0)
    assert.equal(calls, 0)
    await run({ op: 'markSent', id: invId })
    assert.equal((await runDueReminders(store, transport, sender, startMs)).sent, 1)
    assert.equal(calls, 1)
  }

  // 5) Client with blank email -> 0 sends; adding email -> 1 send.
  {
    const { store, run } = createWorkspace('America/New_York')
    const { id: clientId } = await run({ op: 'addClient', name: 'C5', email: '', rateCents: 10000 })
    await run({
      op: 'updateBilling',
      billing: {
        emailFrom: 'billing@studio.example',
        reminders: { enabled: true, daysAfterDue: [7], sendHourLocal: 9 },
      },
    })
    await seedInvoice(store, run, clientId)
    let calls = 0
    const transport: EmailTransport = {
      async send() {
        calls++
        return { kind: 'sent', providerId: 're_5' }
      },
    }
    assert.equal((await runDueReminders(store, transport, sender, startMs)).sent, 0)
    assert.equal(calls, 0)
    await run({ op: 'editClient', id: clientId, email: 'ap@c5.example' })
    assert.equal((await runDueReminders(store, transport, sender, startMs)).sent, 1)
    assert.equal(calls, 1)
  }
})

test('reminders enforce non-vacuous B1 superseding, 97-day grace boundary, 08:59:59 gate, and activeFrom reset on daysAfterDue change (P4-B3, N1, P1-S6)', async (t) => {
  const march1Ms = Date.parse('2026-03-01T15:00:00Z')
  t.mock.timers.enable({ apis: ['Date'], now: march1Ms })
  const { store, run } = createWorkspace('America/New_York')
  const { id: clientId } = await run({
    op: 'addClient',
    name: 'Boundary Co',
    email: 'ap@boundary.example',
    rateCents: 10000,
  })
  await run({
    op: 'updateBilling',
    billing: {
      emailFrom: 'billing@studio.example',
      reminders: { enabled: true, daysAfterDue: [7, 14, 30], sendHourLocal: 9 },
    },
  })
  assert.equal(store.read().billing.reminders.activeFrom, '2026-03-01')

  async function addIssued(dueDate: string) {
    const { id } = await run({
      op: 'draftInvoice',
      clientId,
      design: {
        issueDate: '2026-02-01',
        dueDate,
        lineItems: [
          { id: `lb-${seq}`, title: 'Work', description: '', quantity: 1, unit: '', rateCents: 10000 },
        ],
      },
    })
    await run({ op: 'issueInvoice', id })
    await run({ op: 'markSent', id })
    return id
  }

  // Due 2026-05-25: on 2026-06-15 (21d overdue), BOTH step 7 (2026-06-01) and step 14 (2026-06-08) are >= activeFrom!
  const invSuperseded = await addIssued('2026-05-25')
  // Due 2026-03-10: on 2026-06-15 = exactly 97 days overdue -> eligible (step 30).
  const inv97 = await addIssued('2026-03-10')
  // Due 2026-03-09: on 2026-06-15 = 98 days overdue -> excluded (> 97d cutoff).
  const inv98 = await addIssued('2026-03-09')
  // Due 2026-03-01: on 2026-06-15 = 106 days overdue -> excluded.
  const inv106 = await addIssued('2026-03-01')

  const keys: string[] = []
  const transport: EmailTransport = {
    async send(_p, key) {
      keys.push(key)
      return { kind: 'sent', providerId: `re_${keys.length}` }
    },
  }

  // N1: 12:59:59Z = 08:59:59 EDT (1 second before sendHourLocal=9) -> 0 sends!
  const beforeNineMs = Date.parse('2026-06-15T12:59:59Z')
  t.mock.timers.setTime(beforeNineMs)
  assert.equal((await runDueReminders(store, transport, sender, beforeNineMs)).sent, 0)
  assert.equal(keys.length, 0)

  // 13:00:00Z = 09:00:00 EDT -> invSuperseded sends ONLY step 14 (superseding step 7), inv97 sends step 30, inv98 & inv106 send 0!
  const atNineMs = Date.parse('2026-06-15T13:00:00Z')
  t.mock.timers.setTime(atNineMs)
  const firstRun = await runDueReminders(store, transport, sender, atNineMs)
  assert.equal(firstRun.sent, 2)
  assert.deepEqual(
    [...keys].sort(),
    [`wb-rem-${inv97}-2026-03-10-s30`, `wb-rem-${invSuperseded}-2026-05-25-s14`].sort(),
  )
  assert(!keys.some((k) => k.includes(inv98) || k.includes(inv106)))

  // Second run sends 0 (step 7 is permanently superseded by step 14).
  assert.equal((await runDueReminders(store, transport, sender, atNineMs + 60_000)).sent, 0)
  assert.equal(keys.length, 2)

  // P1-S6: Changing daysAfterDue from [30] to [7] resets activeFrom to today so 7-29d overdue backlog is NOT emailed!
  const { store: s2, run: run2 } = createWorkspace('America/New_York')
  t.mock.timers.setTime(march1Ms)
  const { id: c2 } = await run2({ op: 'addClient', name: 'S6 Co', email: 'ap@s6.example', rateCents: 10000 })
  await run2({
    op: 'updateBilling',
    billing: {
      emailFrom: 'billing@studio.example',
      reminders: { enabled: true, daysAfterDue: [30], sendHourLocal: 9 },
    },
  })
  const { id: backlogInv } = await run2({
    op: 'draftInvoice',
    clientId: c2,
    design: {
      issueDate: '2026-05-20',
      dueDate: '2026-06-01', // 14 days overdue on 2026-06-15
      lineItems: [{ id: 's6-l', title: 'Work', description: '', quantity: 1, unit: '', rateCents: 10000 }],
    },
  })
  await run2({ op: 'issueInvoice', id: backlogInv })
  await run2({ op: 'markSent', id: backlogInv })

  t.mock.timers.setTime(atNineMs)
  await run2({
    op: 'updateBilling',
    billing: { reminders: { enabled: true, daysAfterDue: [7], sendHourLocal: 9 } },
  })
  assert.equal(s2.read().billing.reminders.activeFrom, '2026-06-15')
  const s6Keys: string[] = []
  const s6Res = await runDueReminders(
    s2,
    {
      async send(_p, k) {
        s6Keys.push(k)
        return { kind: 'sent', providerId: 're_s6' }
      },
    },
    sender,
    atNineMs,
  )
  assert.equal(s6Res.sent, 0)
  assert.equal(s6Keys.length, 0)
})

test('reminders handle P1-S1/S2 drift, P1-S3/P4-B4 409/422/400 table, P2-B1 invalid API key, and P4-B5 pending/unknown backup round-trip', async (t) => {
  const startMs = Date.parse('2026-06-15T13:00:00Z')
  t.mock.timers.enable({ apis: ['Date'], now: startMs })
  const { storage, store, run } = createWorkspace('America/New_York')
  const { id: clientId } = await run({
    op: 'addClient',
    name: 'Drift Co',
    email: 'ap@drift.example',
    rateCents: 10000,
  })
  await run({
    op: 'updateBilling',
    billing: {
      defaultPaymentUrl: 'https://pay.example.com/v1',
      emailFrom: 'billing@studio.example',
      reminders: { enabled: true, daysAfterDue: [7], sendHourLocal: 9 },
    },
  })

  async function addDue(label: string) {
    const { id } = await run({
      op: 'draftInvoice',
      clientId,
      design: {
        issueDate: '2026-06-01',
        dueDate: '2026-06-08',
        lineItems: [
          { id: `ld-${seq}`, title: label, description: '', quantity: 1, unit: '', rateCents: 10000 },
        ],
      },
    })
    await run({ op: 'issueInvoice', id })
    await run({ op: 'markSent', id })
    return id
  }

  // P1-S1: Non-ambiguous 429 followed by updating defaultPaymentUrl rebuilds fresh payload with the new payment URL!
  const invFresh = await addDue('Fresh retry')
  const sentTexts: string[] = []
  let mode: ReminderFinalizeInput = { kind: 'rate_limited', retryAfterMs: 60_000, error: '429' }
  const transport: EmailTransport = {
    async send(payload) {
      sentTexts.push(payload.text)
      return mode
    },
  }
  await runDueReminders(store, transport, sender, startMs)
  assert(sentTexts[0].includes('https://pay.example.com/v1'))
  await run({ op: 'updateBilling', billing: { defaultPaymentUrl: 'https://pay.example.com/v2' } })
  mode = { kind: 'sent', providerId: 're_v2' }
  const retryFresh = await runDueReminders(store, transport, sender, startMs + 60_000)
  assert.equal(retryFresh.sent, 1)
  assert(sentTexts[1].includes('https://pay.example.com/v2'))
  assert(!sentTexts[1].includes('https://pay.example.com/v1'))
  assert.equal(
    storage.db.prepare(`SELECT status FROM wb_invoice_reminders WHERE invoice_id=?`).get(invFresh)?.status,
    'sent',
  )

  // P1-S2 (a): Ambiguous 503 followed by updating defaultPaymentUrl marks 'unknown' without resending AND does not block next due invoice!
  const invUrlDrift = await addDue('URL drift')
  mode = { kind: 'ambiguous', error: '503' }
  await runDueReminders(store, transport, sender, startMs)
  await run({ op: 'updateBilling', billing: { defaultPaymentUrl: 'https://pay.example.com/v3' } })
  const invSiblingA = await addDue('Sibling A')
  const sentBeforeUrlDrift = sentTexts.length
  mode = { kind: 'sent', providerId: 're_sib_a' }
  const afterUrlDrift = await runDueReminders(store, transport, sender, startMs + 300_000)
  assert.equal(afterUrlDrift.sent, 1)
  assert.equal(sentTexts.length, sentBeforeUrlDrift + 1)
  assert.equal(
    storage.db.prepare(`SELECT status FROM wb_invoice_reminders WHERE invoice_id=?`).get(invUrlDrift)?.status,
    'unknown',
  )
  assert.equal(
    storage.db.prepare(`SELECT status FROM wb_invoice_reminders WHERE invoice_id=?`).get(invSiblingA)?.status,
    'sent',
  )

  // P1-S2 (b): Ambiguous 503 followed by updating emailFrom marks 'unknown' without resending AND does not block next due invoice!
  const invFromDrift = await addDue('From drift')
  mode = { kind: 'ambiguous', error: '503' }
  await runDueReminders(store, transport, sender, startMs)
  await run({ op: 'updateBilling', billing: { emailFrom: 'accounts@verified.example' } })
  const newSender = { fromEmail: 'accounts@verified.example', replyTo: sender.replyTo }
  const invSiblingB = await addDue('Sibling B')
  const sentBeforeFromDrift = sentTexts.length
  mode = { kind: 'sent', providerId: 're_sib_b' }
  const afterFromDrift = await runDueReminders(store, transport, newSender, startMs + 300_000)
  assert.equal(afterFromDrift.sent, 1)
  assert.equal(sentTexts.length, sentBeforeFromDrift + 1)
  assert.equal(
    storage.db.prepare(`SELECT status FROM wb_invoice_reminders WHERE invoice_id=?`).get(invFromDrift)
      ?.status,
    'unknown',
  )
  assert.equal(
    storage.db.prepare(`SELECT status FROM wb_invoice_reminders WHERE invoice_id=?`).get(invSiblingB)?.status,
    'sent',
  )

  // P4-B4 table: rejected (first attempt -> failed), rejected (after ambiguous -> unknown), concurrent_conflict -> pending retry same key, idempotency_mismatch -> unknown + delivery row.
  const invRejClean = await addDue('Rejected clean')
  const claimClean = store.claimNextDueReminder(startMs, newSender)!
  assert.equal(claimClean.invoiceId, invRejClean)
  store.finalizeReminderAttempt(claimClean, { kind: 'rejected', error: 'Bad recipient' }, startMs)
  assert.equal(
    storage.db.prepare(`SELECT status FROM wb_invoice_reminders WHERE invoice_id=?`).get(invRejClean)?.status,
    'failed',
  )

  const invRejAmbig = await addDue('Rejected after ambiguous')
  const claimAmbig1 = store.claimNextDueReminder(startMs, newSender)!
  assert.equal(claimAmbig1.invoiceId, invRejAmbig)
  store.finalizeReminderAttempt(claimAmbig1, { kind: 'ambiguous', error: '503' }, startMs)
  const claimAmbig2 = store.claimNextDueReminder(startMs + 300_000, newSender)!
  assert.equal(claimAmbig2.invoiceId, invRejAmbig)
  assert.equal(claimAmbig2.hadAmbiguousAttempt, true)
  store.finalizeReminderAttempt(claimAmbig2, { kind: 'rejected', error: '422' }, startMs + 300_000)
  assert.equal(
    storage.db.prepare(`SELECT status FROM wb_invoice_reminders WHERE invoice_id=?`).get(invRejAmbig)?.status,
    'unknown',
  )
  assert.equal(store.read().emailDeliveries.find((d) => d.documentId === invRejAmbig)?.status, 'unknown')

  const invConcurrent = await addDue('Concurrent 409')
  const claimConc1 = store.claimNextDueReminder(startMs, newSender)!
  assert.equal(claimConc1.invoiceId, invConcurrent)
  store.finalizeReminderAttempt(
    claimConc1,
    { kind: 'concurrent_conflict', retryAfterMs: 60_000, error: '409 concurrent' },
    startMs,
  )
  assert.equal(
    storage.db.prepare(`SELECT status FROM wb_invoice_reminders WHERE invoice_id=?`).get(invConcurrent)
      ?.status,
    'pending',
  )
  const claimConc2 = store.claimNextDueReminder(startMs + 60_000, newSender)!
  assert.equal(claimConc2.invoiceId, invConcurrent)
  assert.equal(claimConc2.idempotencyKey, claimConc1.idempotencyKey)
  assert.deepEqual(claimConc2.payload, claimConc1.payload)
  store.finalizeReminderAttempt(claimConc2, { kind: 'sent', providerId: 're_conc' }, startMs + 60_000)
  assert.equal(
    storage.db.prepare(`SELECT status FROM wb_invoice_reminders WHERE invoice_id=?`).get(invConcurrent)
      ?.status,
    'sent',
  )

  const invMismatch = await addDue('Idempotency mismatch 409')
  const claimMis = store.claimNextDueReminder(startMs, newSender)!
  assert.equal(claimMis.invoiceId, invMismatch)
  store.finalizeReminderAttempt(
    claimMis,
    { kind: 'idempotency_mismatch', error: 'invalid_idempotent_request' },
    startMs,
  )
  assert.equal(
    storage.db.prepare(`SELECT status FROM wb_invoice_reminders WHERE invoice_id=?`).get(invMismatch)?.status,
    'unknown',
  )
  assert.equal(store.read().emailDeliveries.find((d) => d.documentId === invMismatch)?.status, 'unknown')

  // P2-B1: HTTP 400 "API key is invalid" classified as config_error stops batch without consuming step!
  const invBadKey = await addDue('Bad API key')
  const badKeyTransport: EmailTransport = {
    async send() {
      return classifyResendResponse(
        400,
        JSON.stringify({ name: 'validation_error', message: 'API key is invalid' }),
        new Headers(),
        startMs,
      )
    },
  }
  const badKeyRun = await runDueReminders(store, badKeyTransport, newSender, startMs)
  assert.equal(badKeyRun.stoppedEarly, true)
  assert(store.emailHealth().configError)
  assert.equal(
    storage.db.prepare(`SELECT COUNT(*) AS n FROM wb_invoice_reminders WHERE invoice_id=?`).get(invBadKey)?.n,
    0,
  )
  await run({ op: 'updateBilling', billing: { emailFrom: 'accounts@verified.example' } })
  // Slice C N-3: Saving email settings clears configError and the unconsumed invBadKey reminder sends on the next run!
  assert.equal(store.emailHealth().configError, undefined)
  mode = { kind: 'sent', providerId: 're_bad_key_recovered' }
  const recoveredBadKey = await runDueReminders(store, transport, newSender, startMs)
  assert.equal(recoveredBadKey.sent, 1)
  assert.equal(
    storage.db.prepare(`SELECT status FROM wb_invoice_reminders WHERE invoice_id=?`).get(invBadKey)?.status,
    'sent',
  )

  // Slice A V1: Expired crash lease (claim_id non-null, finalize never called) is treated as ambiguous on reclaim:
  // preserves exact idempotencyKey + payload across midnight and marks unknown if payment URL changed!
  {
    const { storage: v1Storage, store: v1Store, run: v1Run } = createWorkspace('America/New_York')
    const { id: v1Client } = await v1Run({
      op: 'addClient',
      name: 'Crash Co',
      email: 'ap@crash.example',
      rateCents: 10000,
    })
    await v1Run({
      op: 'updateBilling',
      billing: {
        defaultPaymentUrl: 'https://pay.example.com/crash-v1',
        emailFrom: 'billing@studio.example',
        reminders: { enabled: true, daysAfterDue: [7], sendHourLocal: 9 },
      },
    })
    const makeCrashInv = async (label: string) => {
      const { id } = await v1Run({
        op: 'draftInvoice',
        clientId: v1Client,
        design: {
          issueDate: '2026-06-01',
          dueDate: '2026-06-08',
          lineItems: [
            { id: `lv1-${seq}`, title: label, description: '', quantity: 1, unit: '', rateCents: 10000 },
          ],
        },
      })
      await v1Run({ op: 'issueInvoice', id })
      await v1Run({ op: 'markSent', id })
      return id
    }
    const invCrashSame = await makeCrashInv('Crash replay')
    const crashClaim1 = v1Store.claimNextDueReminder(startMs, sender)!
    assert.equal(crashClaim1.invoiceId, invCrashSame)
    assert.equal(crashClaim1.hadAmbiguousAttempt, false)
    // Crash before finalize! Reclaim after 15-min lease expiry (even +18h across midnight) MUST keep exact key + payload!
    const crashReclaim = v1Store.claimNextDueReminder(startMs + 18 * 3_600_000, sender)!
    assert.equal(crashReclaim.invoiceId, invCrashSame)
    assert.equal(crashReclaim.hadAmbiguousAttempt, true)
    assert.notEqual(crashReclaim.claimId, crashClaim1.claimId)
    assert.equal(crashReclaim.idempotencyKey, crashClaim1.idempotencyKey)
    assert.deepEqual(crashReclaim.payload, crashClaim1.payload)
    v1Store.finalizeReminderAttempt(
      crashReclaim,
      { kind: 'sent', providerId: 're_crash_ok' },
      startMs + 18 * 3_600_000,
    )

    // Crash before finalize + payment URL changes before lease expires -> MUST mark unknown (never rebuild & double-send)!
    const invCrashDrift = await makeCrashInv('Crash drift')
    const driftClaim = v1Store.claimNextDueReminder(startMs, sender)!
    assert.equal(driftClaim.invoiceId, invCrashDrift)
    await v1Run({ op: 'updateBilling', billing: { defaultPaymentUrl: 'https://pay.example.com/crash-v2' } })
    assert.equal(v1Store.claimNextDueReminder(startMs + 16 * 60_000, sender), null)
    assert.equal(
      v1Storage.db.prepare(`SELECT status FROM wb_invoice_reminders WHERE invoice_id=?`).get(invCrashDrift)
        ?.status,
      'unknown',
    )
    assert.equal(
      v1Store.read().emailDeliveries.find((d) => d.documentId === invCrashDrift)?.status,
      'unknown',
    )
  }

  // Slice A S1: Clearing a client's email while a non-ambiguous 429 retry is pending deletes the row instead of cancelling,
  // so restoring the email still delivers the step!
  {
    const { storage: s1Storage, store: s1Store, run: s1Run } = createWorkspace('America/New_York')
    const { id: s1Client } = await s1Run({
      op: 'addClient',
      name: 'Email Edit Co',
      email: 'ap@edit.example',
      rateCents: 10000,
    })
    await s1Run({
      op: 'updateBilling',
      billing: {
        emailFrom: 'billing@studio.example',
        reminders: { enabled: true, daysAfterDue: [7], sendHourLocal: 9 },
      },
    })
    const { id: invS1 } = await s1Run({
      op: 'draftInvoice',
      clientId: s1Client,
      design: {
        issueDate: '2026-06-01',
        dueDate: '2026-06-08',
        lineItems: [
          { id: 'ls1', title: 'Edit email', description: '', quantity: 1, unit: '', rateCents: 10000 },
        ],
      },
    })
    await s1Run({ op: 'issueInvoice', id: invS1 })
    await s1Run({ op: 'markSent', id: invS1 })
    const c1 = s1Store.claimNextDueReminder(startMs, sender)!
    s1Store.finalizeReminderAttempt(c1, { kind: 'rate_limited', retryAfterMs: 60_000, error: '429' }, startMs)
    await s1Run({ op: 'editClient', id: s1Client, email: '' })
    assert.equal(s1Store.claimNextDueReminder(startMs + 60_000, sender), null)
    assert.equal(
      s1Storage.db.prepare(`SELECT COUNT(*) AS n FROM wb_invoice_reminders WHERE invoice_id=?`).get(invS1)?.n,
      0,
    )
    await s1Run({ op: 'editClient', id: s1Client, email: 'fixed@edit.example' })
    const resent = await runDueReminders(
      s1Store,
      {
        async send(payload) {
          assert.equal(payload.to, 'fixed@edit.example')
          return { kind: 'sent', providerId: 're_fixed_email' }
        },
      },
      sender,
      startMs + 120_000,
    )
    assert.equal(resent.sent, 1)
  }

  // P4-B5: Pending + unknown reminder rows both export in consumedReminders (pending as unknown),
  // survive restore, and produce 0 sends when reminders are re-enabled!
  const { storage: b5Storage, store: b5Store, run: b5Run } = createWorkspace('America/New_York')
  const { id: b5ClientId } = await b5Run({
    op: 'addClient',
    name: 'B5 Co',
    email: 'ap@b5.example',
    rateCents: 10000,
  })
  await b5Run({
    op: 'updateBilling',
    billing: {
      emailFrom: 'billing@studio.example',
      reminders: { enabled: true, daysAfterDue: [7], sendHourLocal: 9 },
    },
  })
  const makeB5Inv = async (label: string) => {
    const { id } = await b5Run({
      op: 'draftInvoice',
      clientId: b5ClientId,
      design: {
        issueDate: '2026-06-01',
        dueDate: '2026-06-08',
        lineItems: [
          { id: `lb5-${seq}`, title: label, description: '', quantity: 1, unit: '', rateCents: 10000 },
        ],
      },
    })
    await b5Run({ op: 'issueInvoice', id })
    await b5Run({ op: 'markSent', id })
    return id
  }
  const idB5A = await makeB5Inv('Pending B5')
  const idB5B = await makeB5Inv('Unknown B5')

  const claimP = b5Store.claimNextDueReminder(startMs, sender)!
  assert(claimP)
  const invPendingB5 = claimP.invoiceId
  b5Store.finalizeReminderAttempt(claimP, { kind: 'ambiguous', error: '503 leaving pending' }, startMs)
  const claimU = b5Store.claimNextDueReminder(startMs, sender)!
  assert(claimU)
  const invUnknownB5 = claimU.invoiceId
  assert.deepEqual(new Set([invPendingB5, invUnknownB5]), new Set([idB5A, idB5B]))
  b5Store.finalizeReminderAttempt(claimU, { kind: 'idempotency_mismatch', error: '409 mismatch' }, startMs)
  assert.equal(
    b5Storage.db.prepare(`SELECT status FROM wb_invoice_reminders WHERE invoice_id=?`).get(invPendingB5)
      ?.status,
    'pending',
  )
  assert.equal(
    b5Storage.db.prepare(`SELECT status FROM wb_invoice_reminders WHERE invoice_id=?`).get(invUnknownB5)
      ?.status,
    'unknown',
  )

  const snap = b5Store.backup()
  assert.deepEqual(snap.invoices.find((i) => i.id === invPendingB5)?.consumedReminders, [
    { dueDate: '2026-06-08', step: 7, status: 'unknown' },
  ])
  assert.deepEqual(snap.invoices.find((i) => i.id === invUnknownB5)?.consumedReminders, [
    { dueDate: '2026-06-08', step: 7, status: 'unknown' },
  ])

  const restored = new Store(memoryStorage(), 'America/New_York')
  restored.restore(snap)
  await restored.run({
    op: 'updateBilling',
    requestId: 'p4b5-reenable',
    billing: { reminders: { enabled: true, daysAfterDue: [7], sendHourLocal: 9 } },
  })
  let restoredCalls = 0
  const afterRestore = await runDueReminders(
    restored,
    {
      async send() {
        restoredCalls++
        return { kind: 'sent', providerId: 're_never' }
      },
    },
    sender,
    startMs + 300_000,
  )
  assert.equal(afterRestore.sent, 0)
  assert.equal(restoredCalls, 0)
})
