import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { localToday } from '../src/lib/date-ranges'
import {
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

let seq = 0
const rid = () => `rec-${++seq}`
const rejects = (promise: Promise<unknown>, match: RegExp) =>
  assert.rejects(promise, (e: unknown) => e instanceof InputError && match.test(e.message))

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

test('localDateAlarmEpochMs resolves midnight-DST spring-forward zones (Havana and Santiago) cleanly', () => {
  const cases: [string, string][] = [
    ['2026-03-08', 'America/Havana'], // DST spring-forward at 00:00 -> 01:00
    ['2026-09-06', 'America/Santiago'], // DST spring-forward at 00:00 -> 01:00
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
})

test('alarm isolates per-schedule failures with exponential backoff and auto-pauses after 5 attempts without throwing (B4)', async () => {
  const { storage, store, run, clientId } = await setup('UTC')
  const { id: badId } = await run({
    op: 'createRecurring',
    clientId,
    cadence: 'monthly',
    nextRunDate: '2027-01-01',
    template: { lineItems: [line] },
  })
  const { id: goodId } = await run({
    op: 'createRecurring',
    clientId,
    cadence: 'monthly',
    nextRunDate: '2027-01-01',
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
  // Healthy schedule still succeeded while badId failed cleanly without throwing.
  assert.equal(firstPass.bySource.recurring.processed, 1)
  assert.equal(firstPass.bySource.recurring.failed, 1)
  assert.equal(store.read().invoices.length, 1)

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
  // Transaction rollback left zero orphan invoices from badId.
  assert.equal(store.read().invoices.length, 1)
  storage.db.exec('DROP TRIGGER fail_bad_schedule')
})
