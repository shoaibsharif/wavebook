import { afterEach, beforeEach, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { localToday } from '../src/lib/date-ranges'
import {
  applyPauseToRecurringDraft,
  localDateAlarmEpochMs,
  MAX_RETRY_ATTEMPTS,
  nextRecurringDate,
  RETRY_BACKOFF_MS,
} from '../src/lib/recurring'
import { InputError, Store, type StoreStorage } from '../src/server/store'
import type { Action, Outcome } from '../src/lib/types'
import { line } from './fixtures'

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
const rid = () => `rec-${++seq}`
const rejects = (promise: Promise<unknown>, match: RegExp) =>
  assert.rejects(promise, (e: unknown) => e instanceof InputError && match.test(e.message))

beforeEach(() => {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-24T12:00:00Z') })
})

afterEach(() => {
  mock.timers.reset()
})

async function setup(timeZone = 'UTC') {
  const storage = memoryStorage()
  const store = new Store(storage, timeZone)
  const run = (a: Action, requestId = rid()): Promise<Outcome> => store.run({ ...a, requestId })
  const { id: clientId } = await run({
    op: 'addClient',
    name: 'Northwind',
    email: 'ap@northwind.example',
    billingAddress: '10 Harbor Way',
    rateCents: 12000,
    paymentTermsDays: 14,
  })
  await run({
    op: 'updateBilling',
    billing: {
      businessName: 'Studio A',
      businessDetails: 'Studio A\nMain St',
      defaultDetails: 'Pay by ACH',
      invoicePrefix: 'INV-',
    },
  })
  return { storage, store, run, clientId }
}

test('nextRecurringDate handles weekly, biweekly, month-end clamping, quarterly and leap years', () => {
  assert.equal(nextRecurringDate('2026-01-31', 'weekly', null), '2026-02-07')
  assert.equal(nextRecurringDate('2026-01-31', 'biweekly', null), '2026-02-14')

  // Anchor day 31 clamps in short months and snaps back in 31-day months.
  assert.equal(nextRecurringDate('2026-01-31', 'monthly', 31), '2026-02-28')
  assert.equal(nextRecurringDate('2026-02-28', 'monthly', 31), '2026-03-31')
  assert.equal(nextRecurringDate('2026-03-31', 'monthly', 31), '2026-04-30')
  assert.equal(nextRecurringDate('2026-04-30', 'monthly', 31), '2026-05-31')

  // Leap year February 29.
  assert.equal(nextRecurringDate('2028-01-31', 'monthly', 31), '2028-02-29')
  assert.equal(nextRecurringDate('2028-02-29', 'monthly', 31), '2028-03-31')

  // Quarterly and yearly across year boundaries and leap years.
  assert.equal(nextRecurringDate('2026-11-30', 'quarterly', 31), '2027-02-28')
  assert.equal(nextRecurringDate('2027-02-28', 'quarterly', 31), '2027-05-31')
  assert.equal(nextRecurringDate('2028-02-29', 'yearly', 29), '2029-02-28')
  assert.equal(nextRecurringDate('2031-02-28', 'yearly', 29), '2032-02-29')
})

test('localDateAlarmEpochMs resolves midnight-DST spring-forward and fall-back zones with exact UTC instants', () => {
  const cases: [string, string][] = [
    ['2026-03-08', 'America/Havana'], // DST spring-forward at 00:00 -> 01:00
    ['2026-09-06', 'America/Santiago'], // DST spring-forward at 00:00 -> 01:00
    ['2026-11-01', 'America/Havana'], // Repeated midnight fall-back 01:00 -> 00:00
    ['2026-03-08', 'America/Chicago'],
    ['2026-11-01', 'America/New_York'], // Fall-back DST
    ['2026-05-01', 'Asia/Tokyo'],
    ['2026-01-01', 'UTC'],
  ]
  for (const [isoDate, tz] of cases) {
    const epoch = localDateAlarmEpochMs(isoDate, tz)
    assert.equal(localToday(tz, epoch), isoDate, `${isoDate} in ${tz}`)
    // Must land near the start of isoDate (at most 30 minutes past the first instant of isoDate).
    assert.notEqual(
      localToday(tz, epoch - 30 * 60_000),
      isoDate,
      `alarm instant should be near start of ${isoDate} in ${tz}`,
    )
  }
  assert.equal(
    new Date(localDateAlarmEpochMs('2026-03-08', 'America/Havana')).toISOString(),
    '2026-03-08T05:05:00.000Z',
  )
  assert.equal(
    new Date(localDateAlarmEpochMs('2026-09-06', 'America/Santiago')).toISOString(),
    '2026-09-06T04:05:00.000Z',
  )
  assert.equal(
    new Date(localDateAlarmEpochMs('2026-11-01', 'America/Havana')).toISOString(),
    '2026-11-01T04:05:00.000Z',
  )
})

test('createRecurring starts paused, rejects past nextRunDate, and sets anchorDay only for calendar cadences', async () => {
  const { store, run, clientId } = await setup()
  const today = store.currentDate()
  await rejects(
    run({
      op: 'createRecurring',
      clientId,
      cadence: 'monthly',
      nextRunDate: '2020-01-01',
      template: { lineItems: [line] },
    }),
    /past/,
  )
  const { id: weeklyId } = await run({
    op: 'createRecurring',
    clientId,
    cadence: 'weekly',
    nextRunDate: today,
    template: { lineItems: [line] },
  })
  const { id: monthlyId } = await run({
    op: 'createRecurring',
    clientId,
    cadence: 'monthly',
    nextRunDate: '2027-01-31',
    template: { lineItems: [line] },
  })
  const [weekly, monthly] = store.read().recurringSchedules
  assert.equal(weekly.id, weeklyId)
  assert.equal(weekly.active, false)
  assert.equal(weekly.anchorDay, null)
  assert.equal(weekly.runCount, 0)
  assert.equal(monthly.id, monthlyId)
  assert.equal(monthly.active, false)
  assert.equal(monthly.anchorDay, 31)
  assert.equal(store.nextWakeAt(), null)

  // Updating cadence without changing nextRunDate preserves anchorDay; updating nextRunDate updates anchorDay.
  await run({
    op: 'updateRecurring',
    id: monthlyId,
    expectedRevision: 1,
    mode: 'auto_issue',
  })
  assert.equal(store.read().recurringSchedules[1].anchorDay, 31)
  await run({
    op: 'updateRecurring',
    id: monthlyId,
    expectedRevision: 2,
    nextRunDate: '2027-03-15',
  })
  assert.equal(store.read().recurringSchedules[1].anchorDay, 15)
  await run({
    op: 'updateRecurring',
    id: monthlyId,
    expectedRevision: 3,
    cadence: 'biweekly',
  })
  assert.equal(store.read().recurringSchedules[1].anchorDay, null)
})

test('live client and billing resolution, overrides, fresh line IDs, auto_draft vs auto_issue, and issueDate = today', async () => {
  const { store, run, clientId } = await setup('UTC')
  const { id: draftSchedId } = await run({
    op: 'createRecurring',
    clientId,
    cadence: 'monthly',
    nextRunDate: '2027-01-31',
    mode: 'auto_draft',
    paymentTerms: { type: 'default' },
    template: { lineItems: [line] },
  })
  const { id: issueSchedId } = await run({
    op: 'createRecurring',
    clientId,
    cadence: 'monthly',
    nextRunDate: '2027-01-31',
    mode: 'auto_issue',
    paymentTerms: { type: 'days', days: 30 },
    businessOverride: 'Custom Business Override',
    detailsOverride: 'Custom Wire Override',
    billToOverride: 'Custom BillTo Override',
    template: { lineItems: [line] },
  })
  await run({ op: 'setRecurringActive', id: draftSchedId, expectedRevision: 1, active: true })
  await run({ op: 'setRecurringActive', id: issueSchedId, expectedRevision: 1, active: true })

  // Update client and billing profile AFTER creating schedules to verify live resolution (B9).
  await run({
    op: 'editClient',
    id: clientId,
    name: 'Northwind Renamed',
    billingAddress: '99 New Pier',
    paymentTermsDays: 7,
  })
  await run({
    op: 'updateBilling',
    billing: { businessName: 'Studio B', businessDetails: 'Studio B\n2nd Ave', defaultDetails: 'SEPA' },
  })

  // Execute late (catch-up on 2027-02-15): issueDate must be execution local date (2027-02-15), not 2027-01-31!
  const execMs = Date.parse('2027-02-15T12:00:00Z')
  const result = store.runDueJobs(execMs)
  assert.equal(result.processed, 2)
  assert.equal(result.hasMore, false)

  const state = store.read()
  assert.equal(state.invoices.length, 2)
  const [draftInv, issuedInv] = state.invoices
  assert.equal(draftInv.status, 'draft')
  assert.equal(draftInv.number, undefined)
  assert.equal(draftInv.client, 'Northwind Renamed')
  assert.equal(draftInv.business, 'Studio B\n2nd Ave')
  assert.equal(draftInv.details, 'SEPA')
  assert.equal(draftInv.design.businessName, 'Studio B')
  assert.equal(draftInv.design.billTo, 'Northwind Renamed\n99 New Pier\nap@northwind.example')
  assert.equal(draftInv.design.issueDate, '2027-02-15')
  assert.equal(draftInv.design.dueDate, '2027-02-22') // live client 7-day terms
  assert.notEqual(draftInv.design.lineItems[0].id, line.id)

  assert.equal(issuedInv.status, 'issued')
  assert.equal(issuedInv.number, 'INV-0001')
  assert.equal(issuedInv.sentAt, undefined)
  assert.equal(issuedInv.business, 'Custom Business Override')
  assert.equal(issuedInv.details, 'Custom Wire Override')
  assert.equal(issuedInv.design.billTo, 'Custom BillTo Override')
  assert.equal(issuedInv.design.issueDate, '2027-02-15')
  assert.equal(issuedInv.design.dueDate, '2027-03-17') // explicit 30-day terms
  assert.notEqual(issuedInv.design.lineItems[0].id, draftInv.design.lineItems[0].id)

  // Re-running runDueJobs at the same timestamp is a complete no-op (idempotent).
  const second = store.runDueJobs(execMs)
  assert.equal(second.processed, 0)
  assert.equal(store.read().invoices.length, 2)
  // Both schedules advanced to 2027-02-28 (clamped from anchorDay 31).
  assert.equal(store.read().recurringSchedules[0].nextRunDate, '2027-02-28')
  assert.equal(store.read().recurringSchedules[0].runCount, 1)
  assert.equal(store.read().recurringSchedules[0].lastRunDate, '2027-01-31')
  assert.equal(store.nextWakeAt(execMs), localDateAlarmEpochMs('2027-02-28', 'UTC'))
})

test('runRecurringNow executes pending occurrence early, guards nextRunDate <= lastRunDate, and respects pre/post end conditions', async () => {
  const { storage, store, run, clientId } = await setup('UTC')
  const { id } = await run({
    op: 'createRecurring',
    clientId,
    cadence: 'monthly',
    nextRunDate: '2027-03-01',
    endCondition: { type: 'after_count', maxRuns: 2 },
    mode: 'auto_draft',
    template: { lineItems: [line] },
  })
  await run({ op: 'setRecurringActive', id, expectedRevision: 1, active: true })

  // Run 1 early via runRecurringNow.
  const { id: inv1 } = await run({ op: 'runRecurringNow', id, expectedRevision: 2 })
  assert(inv1)
  let sched = store.read().recurringSchedules[0]
  assert.equal(sched.nextRunDate, '2027-04-01')
  assert.equal(sched.runCount, 1)
  assert.equal(sched.lastRunDate, '2027-03-01')
  assert.equal(sched.active, true)

  // Reject setting nextRunDate <= lastRunDate (B5).
  await rejects(
    run({ op: 'updateRecurring', id, expectedRevision: sched.revision, nextRunDate: '2027-03-01' }),
    /after the last run date/,
  )
  await rejects(
    run({ op: 'updateRecurring', id, expectedRevision: sched.revision, nextRunDate: '2027-02-15' }),
    /after the last run date/,
  )

  // If a (schedule_id, run_date) row already exists, alarm advances past it without duplicating an invoice (B5).
  storage.db.exec(
    `INSERT INTO wb_recurring_runs (schedule_id, run_date, invoice_id, executed_at)
     VALUES ('${id}', '2027-04-01', '${inv1}', '2027-03-02T00:00:00Z')`,
  )
  const beforeCount = store.read().invoices.length
  const advance = store.runDueJobs(Date.parse('2027-04-02T00:00:00Z'))
  assert.equal(advance.processed, 1)
  assert.equal(store.read().invoices.length, beforeCount)
  sched = store.read().recurringSchedules[0]
  assert.equal(sched.nextRunDate, '2027-05-01')
  // Pre-existing run brought runCount to 2 (== maxRuns), so post-check deactivated the schedule.
  assert.equal(sched.active, false)

  // Reject stale expectedRevision on runRecurringNow and updateRecurring (P4-S6).
  await rejects(run({ op: 'runRecurringNow', id, expectedRevision: 99 }), /Revision changed/)
  await rejects(
    run({ op: 'updateRecurring', id, expectedRevision: 99, mode: 'auto_issue' }),
    /Revision changed/,
  )

  // Attempting runRecurringNow once exhausted rejects cleanly without creating an invoice.
  await rejects(run({ op: 'runRecurringNow', id, expectedRevision: sched.revision }), /already completed/)
  assert.equal(store.read().invoices.length, beforeCount)
})

test('setRecurringActive requires explicit missed handling on stale schedules and restore forces paused', async () => {
  const { storage, store, run, clientId } = await setup('UTC')
  const { id } = await run({
    op: 'createRecurring',
    clientId,
    cadence: 'weekly',
    nextRunDate: store.currentDate(),
    template: { lineItems: [line] },
  })
  await run({ op: 'setRecurringActive', id, expectedRevision: 1, active: true })
  assert(store.read().recurringSchedules[0].active)

  // Backup and restore ALWAYS forces recurring schedules to active = false (B7).
  const backup = store.backup()
  assert.equal(backup.recurringSchedules[0].active, true)
  const restored = new Store(memoryStorage(), 'UTC')
  restored.restore(backup)
  assert.equal(restored.read().recurringSchedules[0].active, false)
  assert.equal(restored.nextWakeAt(), null)

  // Simulate a stale paused schedule whose nextRunDate is in the past.
  await run({ op: 'setRecurringActive', id, expectedRevision: 2, active: false })
  storage.db.exec(`UPDATE wb_recurring_schedules SET next_run_date = '2026-01-01' WHERE id = '${id}'`)

  // Activating without missed policy is rejected.
  await rejects(run({ op: 'setRecurringActive', id, expectedRevision: 3, active: true }), /missed run dates/i)

  // Activating with missed: 'skip' advances nextRunDate to >= today.
  await run({ op: 'setRecurringActive', id, expectedRevision: 3, active: true, missed: 'skip' })
  const skipped = store.read().recurringSchedules[0]
  assert.equal(skipped.active, true)
  assert(skipped.nextRunDate >= store.currentDate())

  // Pause and rewind again to test missed: 'run'.
  await run({ op: 'setRecurringActive', id, expectedRevision: skipped.revision, active: false })
  storage.db.exec(`UPDATE wb_recurring_schedules SET next_run_date = '2026-12-20' WHERE id = '${id}'`)
  await run({
    op: 'setRecurringActive',
    id,
    expectedRevision: skipped.revision + 1,
    active: true,
    missed: 'run',
  })
  assert.equal(store.read().recurringSchedules[0].nextRunDate, '2026-12-20')
  assert.equal(store.read().recurringSchedules[0].active, true)
})

test('archiving a client pauses active recurring schedules and blocks reactivation (S10)', async () => {
  const { store, run, clientId } = await setup('UTC')
  const { id } = await run({
    op: 'createRecurring',
    clientId,
    cadence: 'monthly',
    nextRunDate: '2027-05-01',
    template: { lineItems: [line] },
  })
  await run({ op: 'setRecurringActive', id, expectedRevision: 1, active: true })
  assert.equal(store.read().recurringSchedules[0].active, true)

  await run({ op: 'editClient', id: clientId, archived: true })
  const paused = store.read().recurringSchedules[0]
  assert.equal(paused.active, false)
  assert.equal(store.nextWakeAt(), null)

  await rejects(
    run({ op: 'setRecurringActive', id, expectedRevision: paused.revision, active: true }),
    /archived client/i,
  )
  await rejects(run({ op: 'runRecurringNow', id, expectedRevision: paused.revision }), /archived client/i)
})

test('alarm isolates per-schedule failures with exponential backoff and auto-pauses after 5 attempts without throwing (B4)', async () => {
  const { storage, store, run, clientId } = await setup('UTC')
  const { id: badId } = await run({
    op: 'createRecurring',
    clientId,
    cadence: 'monthly',
    nextRunDate: '2027-01-01',
    mode: 'auto_issue',
    template: { lineItems: [line] },
  })
  const { id: goodId } = await run({
    op: 'createRecurring',
    clientId,
    cadence: 'monthly',
    nextRunDate: '2027-01-01',
    mode: 'auto_issue',
    template: { lineItems: [line] },
  })
  await run({ op: 'setRecurringActive', id: badId, expectedRevision: 1, active: true })
  await run({ op: 'setRecurringActive', id: goodId, expectedRevision: 1, active: true })

  // Inject a transient SQLite failure strictly for badId's run insert.
  storage.db.exec(`
    CREATE TRIGGER fail_bad_schedule BEFORE INSERT ON wb_recurring_runs
    WHEN NEW.schedule_id = '${badId}'
    BEGIN SELECT RAISE(ABORT, 'simulated transient io error'); END
  `)

  const t0 = Date.parse('2027-01-01T01:00:00Z')
  const firstPass = store.runDueJobs(t0)
  // Healthy schedule still succeeded while badId failed cleanly without throwing or leaving a sequence gap.
  assert.equal(firstPass.bySource.recurring.processed, 1)
  assert.equal(firstPass.bySource.recurring.failed, 1)
  assert.equal(store.read().invoices.length, 1)
  assert.equal(store.read().invoices[0].number, 'INV-0001')

  let bad = store.read().recurringSchedules.find((s) => s.id === badId)!
  assert.equal(bad.active, true)
  assert.equal(bad.attemptCount, 1)
  assert.equal(bad.retryAtMs, t0 + RETRY_BACKOFF_MS[0])
  assert(bad.lastError.length > 0)
  // nextWakeAt respects retryAtMs (max of run time and retryAtMs).
  assert.equal(store.nextWakeAt(t0), bad.retryAtMs)

  // Calling runDueJobs before retryAtMs skips badId cleanly.
  assert.equal(store.runDueJobs(t0 + 10_000).bySource.recurring.failed, 0)

  // Exhaust remaining retry attempts up to MAX_RETRY_ATTEMPTS = 5; auto-pauses on attempt 5.
  let now = t0
  for (let attempt = 2; attempt <= MAX_RETRY_ATTEMPTS; attempt++) {
    now = store.read().recurringSchedules.find((s) => s.id === badId)!.retryAtMs!
    const pass = store.runDueJobs(now)
    assert.equal(pass.bySource.recurring.failed, 1)
    bad = store.read().recurringSchedules.find((s) => s.id === badId)!
    assert.equal(bad.attemptCount, attempt)
    if (attempt < MAX_RETRY_ATTEMPTS) {
      assert.equal(bad.active, true)
      assert.equal(bad.retryAtMs, now + RETRY_BACKOFF_MS[attempt - 1])
    } else {
      assert.equal(bad.active, false)
      assert.equal(bad.retryAtMs, null)
      assert.match(bad.lastError, /Paused after 5 failed attempts/)
    }
  }
  // Transaction rollback left zero orphan invoices and zero sequence gaps from badId.
  assert.equal(store.read().invoices.length, 1)
  storage.db.exec('DROP TRIGGER fail_bad_schedule')

  // Reactivating after auto-pause resets error state and issues INV-0002 with no gap (P4-S5).
  await run({
    op: 'setRecurringActive',
    id: badId,
    expectedRevision: bad.revision,
    active: true,
    missed: 'run',
  })
  const recovered = store.read().recurringSchedules.find((s) => s.id === badId)!
  assert.equal(recovered.active, true)
  assert.equal(recovered.attemptCount, 0)
  assert.equal(recovered.retryAtMs, null)
  assert.equal(recovered.lastError, '')
  const recoveryPass = store.runDueJobs(now)
  assert.equal(recoveryPass.processed, 1)
  assert.equal(store.read().invoices.length, 2)
  assert.equal(store.read().invoices[1].number, 'INV-0002')
})

test('out-of-range dates, past updateRecurring guard, blank auto_issue guard, and retry reset on edit', async () => {
  const { storage, store, run, clientId } = await setup('UTC')

  // P1-B1: Reject out-of-range years on create, update, and activate.
  for (const badDate of ['2926-01-01', '0202-06-01']) {
    await rejects(
      run({
        op: 'createRecurring',
        clientId,
        cadence: 'monthly',
        nextRunDate: badDate,
        template: { lineItems: [line] },
      }),
      /2000-01-01 and 2100-12-31/,
    )
    await rejects(
      run({
        op: 'createRecurring',
        clientId,
        cadence: 'monthly',
        nextRunDate: '2027-01-01',
        endCondition: { type: 'on_date', endDate: badDate },
        template: { lineItems: [line] },
      }),
      /2000-01-01 and 2100-12-31/,
    )
  }

  const { id } = await run({
    op: 'createRecurring',
    clientId,
    cadence: 'monthly',
    nextRunDate: '2027-02-01',
    template: { lineItems: [line] },
  })
  for (const badDate of ['2926-01-01', '0202-06-01']) {
    await rejects(
      run({ op: 'updateRecurring', id, expectedRevision: 1, nextRunDate: badDate }),
      /2000-01-01 and 2100-12-31/,
    )
    await rejects(
      run({ op: 'setRecurringActive', id, expectedRevision: 1, active: true, nextRunDate: badDate }),
      /2000-01-01 and 2100-12-31/,
    )
  }

  // P1-B2: Active never-run schedule cannot move nextRunDate into the past via updateRecurring.
  await run({ op: 'setRecurringActive', id, expectedRevision: 1, active: true })
  await rejects(
    run({ op: 'updateRecurring', id, expectedRevision: 2, nextRunDate: '2026-12-20' }),
    /cannot be in the past/,
  )

  // Already-overdue schedule remains editable on other fields when nextRunDate is unchanged.
  storage.db.exec(
    `UPDATE wb_recurring_schedules SET next_run_date = '2026-12-20', attempt_count = 2, retry_at_ms = 9999999999999, last_error = 'Temp fail' WHERE id = '${id}'`,
  )
  await run({ op: 'updateRecurring', id, expectedRevision: 2, mode: 'auto_issue' })
  // P1-S8: Editing clears retry_at_ms, attempt_count, and last_error.
  const edited = store.read().recurringSchedules.find((s) => s.id === id)!
  assert.equal(edited.attemptCount, 0)
  assert.equal(edited.retryAtMs, null)
  assert.equal(edited.lastError, '')

  // P1-B1: Corrupted DB rows do not break nextWakeAt() for healthy schedules.
  const { id: healthyId } = await run({
    op: 'createRecurring',
    clientId,
    cadence: 'monthly',
    nextRunDate: '2027-06-01',
    template: { lineItems: [line] },
  })
  await run({ op: 'setRecurringActive', id: healthyId, expectedRevision: 1, active: true })
  await run({ op: 'setRecurringActive', id, expectedRevision: edited.revision, active: false })
  storage.db.exec(`
    INSERT INTO wb_recurring_schedules (id, client_id, client_name, cadence, anchor_day, next_run_date, end_type, mode, payment_terms_mode, active, currency, show_hours, template, revision)
    VALUES ('corrupt-high', NULL, 'Bad', 'monthly', 1, '2926-01-01', 'never', 'auto_draft', 'default', 1, 'USD', 1, '${JSON.stringify(edited.template).replaceAll("'", "''")}', 1),
           ('corrupt-low', NULL, 'Bad', 'monthly', 1, '0202-06-01', 'never', 'auto_draft', 'default', 1, 'USD', 1, '${JSON.stringify(edited.template).replaceAll("'", "''")}', 1)
  `)
  assert.equal(store.nextWakeAt(Date.now()), localDateAlarmEpochMs('2027-06-01', 'UTC'))
  // When only corrupt schedules remain active, nextWakeAt returns null cleanly.
  await run({ op: 'setRecurringActive', id: healthyId, expectedRevision: 2, active: false })
  assert.equal(store.nextWakeAt(Date.now()), null)

  // P1-S6: Blank placeholder line item cannot activate, run now, or be saved onto an active auto_issue schedule.
  const blankLine = { id: 'blank-1', title: '', description: '', quantity: 1, unit: '', rateCents: 0 }
  const { id: blankId } = await run({
    op: 'createRecurring',
    clientId,
    cadence: 'monthly',
    nextRunDate: '2027-03-01',
    mode: 'auto_issue',
    template: { lineItems: [blankLine] },
  })
  await rejects(
    run({ op: 'setRecurringActive', id: blankId, expectedRevision: 1, active: true }),
    /line item/i,
  )
  await rejects(run({ op: 'runRecurringNow', id: blankId, expectedRevision: 1 }), /line item/i)

  const { id: activeAutoId } = await run({
    op: 'createRecurring',
    clientId,
    cadence: 'monthly',
    nextRunDate: '2027-03-01',
    mode: 'auto_issue',
    template: { lineItems: [line] },
  })
  await run({ op: 'setRecurringActive', id: activeAutoId, expectedRevision: 1, active: true })
  await rejects(
    run({
      op: 'updateRecurring',
      id: activeAutoId,
      expectedRevision: 2,
      template: { ...edited.template, lineItems: [blankLine] },
    }),
    /line item/i,
  )

  // Pausing with a stale unsaved draft must preserve conflict detection; pausing a current draft stays saveable.
  const staleDraft = {
    ...store.read().recurringSchedules.find((s) => s.id === activeAutoId)!,
    template: { ...edited.template, lineItems: [{ ...line, rateCents: 100_00 }] },
  }
  await run({
    op: 'updateRecurring',
    id: activeAutoId,
    expectedRevision: staleDraft.revision,
    template: { ...edited.template, lineItems: [{ ...line, rateCents: 500_00 }] },
  })
  const remoteRev = store.read().recurringSchedules.find((s) => s.id === activeAutoId)!.revision
  await run({ op: 'setRecurringActive', id: activeAutoId, expectedRevision: remoteRev, active: false })
  const pausedStaleDraft = applyPauseToRecurringDraft(staleDraft, remoteRev)!
  assert.equal(pausedStaleDraft.active, false)
  assert.equal(pausedStaleDraft.revision, staleDraft.revision)
  await rejects(
    run({
      op: 'updateRecurring',
      id: activeAutoId,
      expectedRevision: pausedStaleDraft.revision,
      template: pausedStaleDraft.template,
    }),
    /Revision changed/,
  )

  await run({ op: 'setRecurringActive', id: activeAutoId, expectedRevision: remoteRev + 1, active: true })
  const currentDraft = store.read().recurringSchedules.find((s) => s.id === activeAutoId)!
  await run({
    op: 'setRecurringActive',
    id: activeAutoId,
    expectedRevision: currentDraft.revision,
    active: false,
  })
  const pausedCurrentDraft = applyPauseToRecurringDraft(currentDraft, currentDraft.revision)!
  assert.equal(pausedCurrentDraft.revision, currentDraft.revision + 1)
  await run({
    op: 'updateRecurring',
    id: activeAutoId,
    expectedRevision: pausedCurrentDraft.revision,
    template: { ...pausedCurrentDraft.template, lineItems: [{ ...line, rateCents: 600_00 }] },
  })
  assert.equal(
    store.read().recurringSchedules.find((s) => s.id === activeAutoId)!.template.lineItems[0].rateCents,
    600_00,
  )
})

test('multi-week catch-up loops with hasMore, respects maxRuns and on_date, and uses local workspace timezone', async () => {
  // P4-S2: 4-week catch-up with maxRunsPerSource = 2 returns hasMore: true then completes cleanly.
  const { store, run, clientId } = await setup('UTC')
  const { id: weeklyId } = await run({
    op: 'createRecurring',
    clientId,
    cadence: 'weekly',
    nextRunDate: '2027-01-01',
    endCondition: { type: 'on_date', endDate: '2027-01-22' },
    mode: 'auto_draft',
    template: { lineItems: [line] },
  })
  await run({ op: 'setRecurringActive', id: weeklyId, expectedRevision: 1, active: true })

  const catchUpNow = Date.parse('2027-02-01T12:00:00Z')
  const pass1 = store.runDueJobs(catchUpNow, 2)
  assert.equal(pass1.processed, 2)
  assert.equal(pass1.hasMore, true)
  const pass2 = store.runDueJobs(catchUpNow, 2)
  assert.equal(pass2.processed, 2)
  assert.equal(pass2.hasMore, false)

  const weekly = store.read().recurringSchedules.find((s) => s.id === weeklyId)!
  assert.equal(weekly.runCount, 4)
  assert.equal(weekly.active, false) // exhausted by on_date (2027-01-29 > 2027-01-22)
  assert.deepEqual(
    weekly.runs.map((r) => r.runDate),
    ['2027-01-01', '2027-01-08', '2027-01-15', '2027-01-22'],
  )

  // after_count exhaustion during catch-up.
  const { id: cappedId } = await run({
    op: 'createRecurring',
    clientId,
    cadence: 'weekly',
    nextRunDate: '2027-01-01',
    endCondition: { type: 'after_count', maxRuns: 3 },
    mode: 'auto_draft',
    template: { lineItems: [line] },
  })
  await run({ op: 'setRecurringActive', id: cappedId, expectedRevision: 1, active: true })
  const capPass = store.runDueJobs(catchUpNow)
  assert.equal(capPass.processed, 3)
  assert.equal(capPass.hasMore, false)
  const capped = store.read().recurringSchedules.find((s) => s.id === cappedId)!
  assert.equal(capped.runCount, 3)
  assert.equal(capped.active, false)

  // P4-S3: Non-UTC workspace timezone (America/Chicago) respects local midnight and local issueDate.
  const chicago = await setup('America/Chicago')
  const { id: chiId } = await chicago.run({
    op: 'createRecurring',
    clientId: chicago.clientId,
    cadence: 'monthly',
    nextRunDate: '2027-01-31',
    mode: 'auto_draft',
    template: { lineItems: [line] },
  })
  await chicago.run({ op: 'setRecurringActive', id: chiId, expectedRevision: 1, active: true })
  // 2027-01-31T05:59:00Z is 2027-01-30 23:59 CST (1 minute before local midnight).
  assert.equal(chicago.store.runDueJobs(Date.parse('2027-01-31T05:59:00Z')).processed, 0)
  // 2027-02-01T03:00:00Z is 2027-01-31 21:00 CST (still Jan 31 locally, though Feb 1 in UTC).
  assert.equal(chicago.store.runDueJobs(Date.parse('2027-02-01T03:00:00Z')).processed, 1)
  assert.equal(chicago.store.read().invoices[0].design.issueDate, '2027-01-31')
})
