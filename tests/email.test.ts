import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import {
  buildMailtoHref,
  formatFromHeader,
  hasForbiddenHeaderChars,
  isValidBareEmail,
  MAX_MAILTO_LENGTH,
} from '../src/lib/email'
import {
  classifyResendResponse,
  DEFAULT_RESEND_URL,
  resendTransport,
  resolveEmailSender,
  resolveResendBaseUrl,
  sendManualEmail,
  type EmailTransport,
} from '../src/server/email'
import { Store, type StoreStorage } from '../src/server/store'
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
async function setup() {
  const storage = memoryStorage()
  const store = new Store(storage, 'America/New_York')
  const run = (a: Action) => store.run({ ...a, requestId: `em-${++seq}` })
  const { id: clientId } = await run({
    op: 'addClient',
    name: 'Acme Co',
    email: 'ap@acme.example',
    rateCents: 10000,
  })
  const { id: invId } = await run({
    op: 'draftInvoice',
    clientId,
    design: {
      issueDate: '2026-06-01',
      dueDate: '2026-06-15',
      lineItems: [{ id: 'l1', title: 'Design', description: '', quantity: 2, unit: 'hrs', rateCents: 10000 }],
    },
  })
  await run({ op: 'issueInvoice', id: invId })
  const { id: draftInvId } = await run({
    op: 'draftInvoice',
    clientId,
    design: {
      lineItems: [{ id: 'l2', title: 'Draft work', description: '', quantity: 1, unit: '', rateCents: 5000 }],
    },
  })
  const { id: estDraftId } = await run({
    op: 'draftEstimate',
    clientId,
    design: {
      issueDate: '2026-06-10',
      dueDate: '2026-07-10',
      lineItems: [{ id: 'e1', title: 'Proposal', description: '', quantity: 1, unit: '', rateCents: 40000 }],
    },
  })
  return { storage, store, run, clientId, invId, draftInvId, estDraftId }
}

test('header sanitization, email validation, sender precedence, mailto encoding, and Resend URL gate', () => {
  // Reject C0, DEL, C1, U+2028, U+2029 control characters.
  for (const ch of ['\r', '\n', '\0', '\t', '\x1f', '\x7f', '\u0085', '\u009b', '\u2028', '\u2029']) {
    assert.equal(hasForbiddenHeaderChars('ok' + ch + 'bad'), true)
    assert.equal(isValidBareEmail('a@b.com' + ch), false)
  }
  assert.equal(isValidBareEmail('billing@example.com'), true)
  assert.equal(isValidBareEmail('Alice <billing@example.com>'), false)
  assert.equal(
    formatFromHeader('Studio "North" \r\nBcc: x', 'billing@studio.example'),
    '"Studio North Bcc: x" <billing@studio.example>',
  )

  // Sender precedence: billing.emailFrom overrides env.WAVEBOOK_EMAIL_FROM.
  const fromSettings = resolveEmailSender(
    { emailFrom: 'custom@studio.example', emailReplyTo: 'reply@studio.example' },
    { RESEND_API_KEY: 're_test_123', WAVEBOOK_EMAIL_FROM: 'env@studio.example' },
  )
  assert.equal(fromSettings.ready, true)
  assert.equal(fromSettings.fromEmail, 'custom@studio.example')
  assert.equal(fromSettings.replyTo, 'reply@studio.example')

  const fromEnv = resolveEmailSender(
    { emailFrom: '', emailReplyTo: '' },
    { RESEND_API_KEY: 're_test_123', WAVEBOOK_EMAIL_FROM: 'env@studio.example' },
  )
  assert.equal(fromEnv.ready, true)
  assert.equal(fromEnv.fromEmail, 'env@studio.example')

  const missingKey = resolveEmailSender(
    { emailFrom: 'custom@studio.example', emailReplyTo: '' },
    { RESEND_API_KEY: '' },
  )
  assert.equal(missingKey.emailConfigured, false)
  assert.equal(missingKey.ready, false)

  // mailto encoding uses %0D%0A and %20 (never +) and flags >1800 chars.
  const m = buildMailtoHref({
    to: 'ap@acme.example',
    subject: 'Invoice INV-0001',
    body: 'Hi Acme,\n\nView invoice: https://example.com/i/abc\nThanks',
  })
  assert.equal(m.tooLong, false)
  assert.match(m.href, /^mailto:ap@acme\.example\?subject=Invoice%20INV-0001&body=/)
  assert(m.href.includes('%0D%0A%0D%0AView%20invoice'))
  assert(!m.href.includes('+'))

  const longMailto = buildMailtoHref({
    to: 'ap@acme.example',
    subject: 'Long',
    body: 'x'.repeat(MAX_MAILTO_LENGTH + 50),
  })
  assert.equal(longMailto.tooLong, true)

  // WAVEBOOK_RESEND_URL gate: strictly test-* + http://127.0.0.1 without credentials/query/hash.
  assert.equal(resolveResendBaseUrl({ WORKSPACE_ID: 'business' }), DEFAULT_RESEND_URL)
  assert.equal(
    resolveResendBaseUrl({ WORKSPACE_ID: 'test-123', WAVEBOOK_RESEND_URL: 'http://127.0.0.1:18443/' }),
    'http://127.0.0.1:18443',
  )
  for (const bad of [
    { WORKSPACE_ID: 'business', WAVEBOOK_RESEND_URL: 'http://127.0.0.1:18443' },
    { WORKSPACE_ID: 'test-1', WAVEBOOK_RESEND_URL: 'https://127.0.0.1:18443' },
    { WORKSPACE_ID: 'test-1', WAVEBOOK_RESEND_URL: 'http://localhost:18443' },
    { WORKSPACE_ID: 'test-1', WAVEBOOK_RESEND_URL: 'http://evil.example:18443' },
    { WORKSPACE_ID: 'test-1', WAVEBOOK_RESEND_URL: 'http://u:p@127.0.0.1:18443' },
    { WORKSPACE_ID: 'test-1', WAVEBOOK_RESEND_URL: 'http://127.0.0.1:18443?x=1' },
    { WORKSPACE_ID: 'test-1', WAVEBOOK_RESEND_URL: 'http://127.0.0.1:18443#frag' },
    { WORKSPACE_ID: 'test-1', WAVEBOOK_RESEND_URL: 'not-a-url' },
  ]) {
    assert.throws(() => resolveResendBaseUrl(bad), /WAVEBOOK_RESEND_URL/)
  }
})

test('classifyResendResponse and resendTransport classify all HTTP error branches accurately (B4)', async () => {
  const now = Date.parse('2026-06-15T12:00:00Z')
  assert.deepEqual(classifyResendResponse(200, JSON.stringify({ id: 're_msg_1' }), new Headers(), now), {
    kind: 'sent',
    providerId: 're_msg_1',
  })
  assert.equal(
    classifyResendResponse(
      401,
      JSON.stringify({ name: 'invalid_api_key', message: 'Bad key' }),
      new Headers(),
      now,
    ).kind,
    'config_error',
  )
  assert.equal(
    classifyResendResponse(
      403,
      JSON.stringify({ name: 'validation_error', message: 'Domain not verified' }),
      new Headers(),
      now,
    ).kind,
    'config_error',
  )

  const rateLimited = classifyResendResponse(
    429,
    JSON.stringify({ name: 'rate_limit_exceeded', message: 'Too fast' }),
    new Headers({ 'retry-after': '120' }),
    now,
  )
  assert.equal(rateLimited.kind, 'rate_limited')
  if (rateLimited.kind === 'rate_limited') assert.equal(rateLimited.retryAfterMs, 120_000)

  const dailyQuota = classifyResendResponse(
    429,
    JSON.stringify({ name: 'daily_quota_exceeded', message: 'Daily limit reached' }),
    new Headers({ 'retry-after': 'Mon, 15 Jun 2026 15:00:00 GMT' }),
    now,
  )
  assert.equal(dailyQuota.kind, 'quota_exceeded')
  if (dailyQuota.kind === 'quota_exceeded') assert.equal(dailyQuota.retryAfterMs, 3 * 3_600_000)

  const monthlyQuota = classifyResendResponse(
    429,
    JSON.stringify({ name: 'monthly_quota_exceeded', message: 'Monthly limit reached' }),
    new Headers(),
    now,
  )
  assert.equal(monthlyQuota.kind, 'quota_exceeded')

  assert.equal(
    classifyResendResponse(
      409,
      JSON.stringify({ name: 'concurrent_idempotent_requests', message: 'Busy' }),
      new Headers(),
      now,
    ).kind,
    'concurrent_conflict',
  )
  assert.equal(
    classifyResendResponse(
      409,
      JSON.stringify({ name: 'invalid_idempotent_request', message: 'Body changed' }),
      new Headers(),
      now,
    ).kind,
    'idempotency_mismatch',
  )
  assert.equal(
    classifyResendResponse(
      422,
      JSON.stringify({ name: 'validation_error', message: 'Bad to' }),
      new Headers(),
      now,
    ).kind,
    'rejected',
  )
  assert.equal(classifyResendResponse(503, 'Service unavailable', new Headers(), now).kind, 'ambiguous')

  // Transport catches network timeout -> ambiguous and blocks header injection pre-network.
  let called = 0
  const t = resendTransport({
    apiKey: 're_test',
    baseUrl: 'http://127.0.0.1:9999',
    fetchImpl: async () => {
      called++
      throw new DOMException('timed out', 'TimeoutError')
    },
  })
  const injected = await t.send(
    { from: 'a@b.co', to: 'c@d.co', subject: 'Hi\r\nBcc: evil@x.co', text: 'Body' },
    'key-1',
  )
  assert.equal(injected.kind, 'rejected')
  assert.equal(called, 0)

  const timedOut = await t.send({ from: 'a@b.co', to: 'c@d.co', subject: 'Hi', text: 'Body' }, 'key-2')
  assert.equal(timedOut.kind, 'ambiguous')
  assert.equal(called, 1)
})

test('sendManualEmail enforces B6 crash/replay protocol, stores hash only, sets sent_at on 2xx only, and enforces daily cap', async (t) => {
  const startMs = Date.parse('2026-06-15T14:00:00Z')
  t.mock.timers.enable({ apis: ['Date'], now: startMs })
  const { storage, store, invId, draftInvId, estDraftId } = await setup()
  const sender = resolveEmailSender(
    { emailFrom: 'billing@studio.example', emailReplyTo: '' },
    { RESEND_API_KEY: 're_test_key' },
  )

  const sentCalls: { key: string; subject: string }[] = []
  let nextOutcome: Awaited<ReturnType<EmailTransport['send']>> = { kind: 'sent', providerId: 're_1' }
  const transport: EmailTransport = {
    async send(payload, key) {
      sentCalls.push({ key, subject: payload.subject })
      return nextOutcome
    },
  }

  // Rejects draft invoices before calling transport.
  const draftRes = await sendManualEmail({
    store,
    transport,
    sender,
    nowMs: startMs,
    rawBody: {
      requestId: 'req-draft',
      documentKind: 'invoice',
      documentId: draftInvId,
      to: 'ap@acme.example',
      subject: 'Draft',
      text: 'Hello',
    },
  })
  assert.equal(draftRes.status, 409)
  assert.equal(sentCalls.length, 0)

  // Ambiguous 5xx/timeout keeps pending, does NOT set sent_at, allows safe retry with same requestId.
  const secretTokenBody = 'View invoice: https://studio.example/i/SECRET_TOKEN_NEVER_STORED_IN_DB'
  nextOutcome = { kind: 'ambiguous', error: 'Upstream timeout' }
  const firstTry = await sendManualEmail({
    store,
    transport,
    sender,
    nowMs: startMs,
    rawBody: {
      requestId: 'req-inv-1',
      documentKind: 'invoice',
      documentId: invId,
      to: 'ap@acme.example',
      subject: 'Invoice INV-0001',
      text: secretTokenBody,
    },
  })
  assert.equal(firstTry.status, 502)
  assert.equal('retryable' in firstTry.body && firstTry.body.retryable, true)
  assert.equal(store.read().invoices.find((i) => i.id === invId)?.sentAt, undefined)
  // Verify raw email body / secret token NEVER exists anywhere in wb_email_deliveries!
  const rawDbRows = JSON.stringify(storage.db.prepare('SELECT * FROM wb_email_deliveries').all())
  assert(!rawDbRows.includes('SECRET_TOKEN_NEVER_STORED_IN_DB'))

  // Hash mismatch on same requestId -> 409 conflict.
  const mismatch = await sendManualEmail({
    store,
    transport,
    sender,
    nowMs: startMs + 5_000,
    rawBody: {
      requestId: 'req-inv-1',
      documentKind: 'invoice',
      documentId: invId,
      to: 'ap@acme.example',
      subject: 'Invoice INV-0001',
      text: 'Modified body',
    },
  })
  assert.equal(mismatch.status, 409)

  // Retry with identical payload succeeds -> marks sent_at and returns 200; subsequent replay returns replayed:true without transport call!
  nextOutcome = { kind: 'sent', providerId: 're_ok_1' }
  const retryOk = await sendManualEmail({
    store,
    transport,
    sender,
    nowMs: startMs + 10_000,
    rawBody: {
      requestId: 'req-inv-1',
      documentKind: 'invoice',
      documentId: invId,
      to: 'ap@acme.example',
      subject: 'Invoice INV-0001',
      text: secretTokenBody,
    },
  })
  assert.equal(retryOk.status, 200)
  assert(store.read().invoices.find((i) => i.id === invId)?.sentAt)
  assert.equal(sentCalls.length, 2)
  assert.equal(sentCalls[0].key, 'wb-send-req-inv-1')
  assert.equal(sentCalls[1].key, 'wb-send-req-inv-1')

  const replaySent = await sendManualEmail({
    store,
    transport,
    sender,
    nowMs: startMs + 20_000,
    rawBody: {
      requestId: 'req-inv-1',
      documentKind: 'invoice',
      documentId: invId,
      to: 'ap@acme.example',
      subject: 'Invoice INV-0001',
      text: secretTokenBody,
    },
  })
  assert.equal(replaySent.status, 200)
  assert.equal('replayed' in replaySent.body && replaySent.body.replayed, true)
  assert.equal(sentCalls.length, 2)

  // Active in-flight pending lease (<60s) -> 409; stale pending >=23h -> transitions to unknown and 409.
  const claimOnly = store.claimManualEmail({
    requestId: 'req-inflight',
    documentKind: 'invoice',
    documentId: invId,
    recipient: 'ap@acme.example',
    subject: 'Inflight',
    payloadSha256: 'hash-inflight',
    nowMs: startMs,
  })
  assert.equal(claimOnly.state, 'claimed')
  const concurrentConflict = store.claimManualEmail({
    requestId: 'req-inflight',
    documentKind: 'invoice',
    documentId: invId,
    recipient: 'ap@acme.example',
    subject: 'Inflight',
    payloadSha256: 'hash-inflight',
    nowMs: startMs + 10_000,
  })
  assert.equal(concurrentConflict.state, 'conflict')
  const expiredPending = store.claimManualEmail({
    requestId: 'req-inflight',
    documentKind: 'invoice',
    documentId: invId,
    recipient: 'ap@acme.example',
    subject: 'Inflight',
    payloadSha256: 'hash-inflight',
    nowMs: startMs + 23 * 3_600_000 + 1,
  })
  assert.equal(expiredPending.state, 'conflict')
  assert.equal(expiredPending.delivery?.status, 'unknown')

  // Estimate draft -> sent transitions ONLY on 2xx finalize.
  nextOutcome = { kind: 'rejected', error: 'Invalid recipient' }
  const estFail = await sendManualEmail({
    store,
    transport,
    sender,
    nowMs: startMs + 30_000,
    rawBody: {
      requestId: 'req-est-fail',
      documentKind: 'estimate',
      documentId: estDraftId,
      to: 'ap@acme.example',
      subject: 'Estimate',
      text: 'Please review',
    },
  })
  assert.equal(estFail.status, 422)
  assert.equal(store.read().estimates.find((e) => e.id === estDraftId)?.status, 'draft')

  nextOutcome = { kind: 'sent', providerId: 're_est_ok' }
  const estOk = await sendManualEmail({
    store,
    transport,
    sender,
    nowMs: startMs + 35_000,
    rawBody: {
      requestId: 'req-est-ok',
      documentKind: 'estimate',
      documentId: estDraftId,
      to: 'ap@acme.example',
      subject: 'Estimate',
      text: 'Please review',
    },
  })
  assert.equal(estOk.status, 200)
  const sentEst = store.read().estimates.find((e) => e.id === estDraftId)!
  assert.equal(sentEst.status, 'sent')
  assert(sentEst.number?.startsWith('EST-'))

  // Daily cap (using maxPerDay: 3 here to test cleanly alongside existing 3 counted sends today) rejects new sends with 429 while allowing replay!
  const capped = await sendManualEmail({
    store,
    transport,
    sender,
    nowMs: startMs + 40_000,
    maxPerDay: 3,
    rawBody: {
      requestId: 'req-over-cap',
      documentKind: 'invoice',
      documentId: invId,
      to: 'ap@acme.example',
      subject: 'Over cap',
      text: 'Should be blocked',
    },
  })
  assert.equal(capped.status, 429)

  // Replaying an already-sent requestId still returns 200 even when at daily cap!
  const replayAtCap = await sendManualEmail({
    store,
    transport,
    sender,
    nowMs: startMs + 45_000,
    maxPerDay: 3,
    rawBody: {
      requestId: 'req-inv-1',
      documentKind: 'invoice',
      documentId: invId,
      to: 'ap@acme.example',
      subject: 'Invoice INV-0001',
      text: secretTokenBody,
    },
  })
  assert.equal(replayAtCap.status, 200)
})
