import type { EmailTransport } from './email'
import type { Store } from './store'

export const DEFAULT_REMINDER_BATCH_SIZE = 10

export interface ReminderRunResult {
  processed: number
  sent: number
  stoppedEarly: boolean
  hasMore: boolean
}

/**
 * Claims and dispatches overdue invoice reminders one at a time up to `maxBatch`.
 * Each claim writes its immutable payload snapshot and Idempotency-Key before the
 * network call and finalizes with a `claim_id` fence afterwards.
 */
export async function runDueReminders(
  store: Store,
  transport: EmailTransport,
  sender: { fromEmail: string; replyTo?: string },
  now: number | (() => number) = () => Date.now(),
  maxBatch = DEFAULT_REMINDER_BATCH_SIZE,
): Promise<ReminderRunResult> {
  const getNow = typeof now === 'function' ? now : () => now
  let processed = 0
  let sent = 0
  for (let i = 0; i < maxBatch; i++) {
    const claim = store.claimNextDueReminder(getNow(), sender)
    if (!claim) {
      return { processed, sent, stoppedEarly: false, hasMore: false }
    }
    processed++
    const outcome = await transport.send(claim.payload, claim.idempotencyKey)
    const fin = store.finalizeReminderAttempt(claim, outcome, getNow())
    if (fin.applied && outcome.kind === 'sent') sent++
    if (fin.stopBatch) {
      return { processed, sent, stoppedEarly: true, hasMore: false }
    }
  }
  return { processed, sent, stoppedEarly: false, hasMore: processed >= maxBatch }
}
