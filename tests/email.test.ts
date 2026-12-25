import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import {
  buildInvoiceEmailDraft,
  buildMailtoHref,
  buildOverdueReminderEmail,
  extractReminderPaymentUrl,
  formatFromHeader,
  hasForbiddenHeaderChars,
  isValidBareEmail,
  MAX_MAILTO_LENGTH,
  sanitizeDisplayName,
  sanitizeEmailHeaderText,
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

function assertNoTableContains(db: DatabaseSync, needle: string) {
  const tables = db
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`)
    .all() as { name: string }[]
  assert(tables.length > 0)
  for (const { name } of tables) {
    const dump = JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all())
    assert(!dump.includes(needle), `table ${name} leaked secret string`)
  }
}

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
  assert.equal(
    formatFromHeader('Studio North: Design', 'billing@studio.example'),
    '"Studio North: Design" <billing@studio.example>',
  )

  // P2-S1 & Slice A N1: UTF-16 bounded surrogate-safe truncation never splits surrogate pairs, stays within UTF-16 max,
  // and never throws URIError in buildMailtoHref.
  const longEmojiSubject = 'a'.repeat(198) + '🚀' + 'tail'
  const truncatedSubject = sanitizeEmailHeaderText(longEmojiSubject, 200)
  assert.equal(truncatedSubject.length, 200)
  assert(truncatedSubject.endsWith('🚀'))
  const boundaryEmojiSubject = sanitizeEmailHeaderText('a'.repeat(199) + '🚀' + 'tail', 200)
  assert.equal(boundaryEmojiSubject, 'a'.repeat(199))
  const allEmojiSubject = sanitizeEmailHeaderText('🚀'.repeat(250), 200)
  assert.equal(allEmojiSubject.length, 200)
  const truncatedName = sanitizeDisplayName('a'.repeat(78) + '🚀' + 'tail')
  assert.equal(truncatedName.length, 80)
  assert(truncatedName.endsWith('🚀'))
  const emojiReminder = buildOverdueReminderEmail({
    invoice: {
      number: 'INV-0001',
      client: 'Acme',
      currency: 'USD',
      details: 'a'.repeat(1998) + '🚀' + 'extra',
      business: 'Studio',
      design: { dueDate: '2026-06-01' } as never,
    },
    billing: { businessName: 'Studio', businessDetails: '' },
    balanceDueCents: 1000,
    daysOverdue: 7,
  })
  assert(emojiReminder.text.includes('🚀'))
  assert(!emojiReminder.text.includes('extra'))
  assert.doesNotThrow(() =>
    buildMailtoHref({ to: 'ap@acme.example', subject: boundaryEmojiSubject, body: emojiReminder.text }),
  )

  // P2-S1 / Nits: Invalid ISO date falls back to raw string, $0 unpaid invoice never says "paid in full",
  // and extractReminderPaymentUrl ignores URLs inside Payment instructions.
  const zeroDraft = buildInvoiceEmailDraft({
    invoice: {
      number: 'INV-0000',
      client: 'Acme',
      currency: 'USD',
      amountCents: 0,
      paidTotalCents: 0,
      balanceDueCents: 0,
      business: 'Studio',
      design: { customNumber: '', dueDate: 'not-a-date' } as never,
    },
    billing: { businessName: 'Studio', businessDetails: '' },
  })
  assert(!zeroDraft.body.includes('paid in full'))
  assert(!zeroDraft.body.includes('Invalid Date'))
  assert(zeroDraft.body.includes('not-a-date'))
  assert.equal(
    extractReminderPaymentUrl(
      'Hi,\n\nPay invoice online: https://pay.example.com/ok\n\nPayment instructions:\nPay invoice online: https://evil.example/fake',
    ),
    'https://pay.example.com/ok',
  )
  assert.equal(
    extractReminderPaymentUrl('Hi,\n\nPayment instructions:\nPay invoice online: https://evil.example/fake'),
    '',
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

  // P2-S2: mailto recipient encodes # and %0D%0A while keeping literal @.
  const hashMailto = buildMailtoHref({ to: 'a#b@acme.example', subject: 'Hi', body: 'Hello' })
  assert(hashMailto.href.startsWith('mailto:a%23b@acme.example?'))
  const pctMailto = buildMailtoHref({ to: 'a%0D%0A@acme.example', subject: 'Hi', body: 'Hello' })
  assert(pctMailto.href.startsWith('mailto:a%250D%250A@acme.example?'))

  // WAVEBOOK_RESEND_URL gate: strictly test-* + http://127.0.0.1 without credentials/query/hash,
  // and P2-S8 test-* without WAVEBOOK_RESEND_URL refuses live Resend.
  assert.equal(resolveResendBaseUrl({ WORKSPACE_ID: 'business' }), DEFAULT_RESEND_URL)
  assert.equal(
    resolveResendBaseUrl({ WORKSPACE_ID: 'test-123', WAVEBOOK_RESEND_URL: 'http://127.0.0.1:18443/' }),
    'http://127.0.0.1:18443',
  )
  assert.throws(() => resolveResendBaseUrl({ WORKSPACE_ID: 'test-1' }), /live Resend/)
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
  // P2-B1: 400/422 workspace-wide API key / domain / from errors map to config_error, and 404/405 map to rejected.
  assert.equal(
    classifyResendResponse(
      400,
      JSON.stringify({ name: 'validation_error', message: 'API key is invalid' }),
      new Headers(),
      now,
    ).kind,
    'config_error',
  )
  assert.equal(
    classifyResendResponse(
      422,
      JSON.stringify({ name: 'validation_error', message: 'The studio.example domain is not verified' }),
      new Headers(),
      now,
    ).kind,
    'config_error',
  )
  assert.equal(
    classifyResendResponse(
      422,
      JSON.stringify({ name: 'validation_error', message: 'Invalid `from` field' }),
      new Headers(),
      now,
    ).kind,
    'config_error',
  )
  assert.equal(classifyResendResponse(404, 'Not found', new Headers(), now).kind, 'rejected')
  assert.equal(classifyResendResponse(405, 'Method not allowed', new Headers(), now).kind, 'rejected')
  // P4-S10: 200 malformed JSON -> sent with empty providerId; 429 without Retry-After -> 60s; unknown 409 -> idempotency_mismatch.
  assert.deepEqual(classifyResendResponse(200, 'not-json', new Headers(), now), {
    kind: 'sent',
    providerId: '',
  })
  const noRetryHeader = classifyResendResponse(
    429,
    JSON.stringify({ name: 'rate_limit_exceeded', message: 'Too fast' }),
    new Headers(),
    now,
  )
  assert.equal(noRetryHeader.kind, 'rate_limited')
  if (noRetryHeader.kind === 'rate_limited') assert.equal(noRetryHeader.retryAfterMs, 60_000)
  assert.equal(
    classifyResendResponse(
      409,
      JSON.stringify({ name: 'unexpected_conflict', message: 'Conflict' }),
      new Headers(),
      now,
    ).kind,
    'idempotency_mismatch',
  )
  assert.equal(classifyResendResponse(503, 'Service unavailable', new Headers(), now).kind, 'ambiguous')

  // P4-S10 & P2-B1: Inspect exact fetchImpl args on resendTransport, and handle 2xx body read failure as sent.
  let capturedUrl = ''
  let capturedInit: RequestInit | undefined
  const okTransport = resendTransport({
    apiKey: 're_live_key',
    baseUrl: 'http://127.0.0.1:18443',
    fetchImpl: async (input, init) => {
      capturedUrl = String(input)
      capturedInit = init
      return new Response(JSON.stringify({ id: 're_captured' }), { status: 200 })
    },
  })
  const okResult = await okTransport.send(
    {
      from: 'Studio <billing@studio.example>',
      to: 'ap@acme.example',
      replyTo: 'owner@studio.example',
      subject: 'Invoice INV-0001',
      text: 'Hello there',
    },
    'wb-send-cap-1',
  )
  assert.deepEqual(okResult, { kind: 'sent', providerId: 're_captured' })
  assert.equal(capturedUrl, 'http://127.0.0.1:18443/emails')
  assert.equal(capturedInit?.method, 'POST')
  const sentHeaders = capturedInit?.headers as Record<string, string>
  assert.equal(sentHeaders.Authorization, 'Bearer re_live_key')
  assert.equal(sentHeaders['Idempotency-Key'], 'wb-send-cap-1')
  assert.equal(sentHeaders['Content-Type'], 'application/json')
  assert.deepEqual(JSON.parse(String(capturedInit?.body)), {
    from: 'Studio <billing@studio.example>',
    to: ['ap@acme.example'],
    reply_to: 'owner@studio.example',
    subject: 'Invoice INV-0001',
    text: 'Hello there',
  })

  const brokenReadTransport = resendTransport({
    apiKey: 're_live_key',
    baseUrl: 'http://127.0.0.1:18443',
    fetchImpl: async () =>
      ({
        ok: true,
        status: 200,
        headers: new Headers(),
        async text() {
          throw new Error('stream closed after 200')
        },
      }) as unknown as Response,
  })
  assert.deepEqual(
    await brokenReadTransport.send({ from: 'a@b.co', to: 'c@d.co', subject: 'Hi', text: 'Body' }, 'key-ok'),
    { kind: 'sent', providerId: '' },
  )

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
  // Verify raw email body / secret token NEVER exists anywhere in ANY SQLite table (after failure)!
  assertNoTableContains(storage.db, 'SECRET_TOKEN_NEVER_STORED_IN_DB')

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
  // Secret token must still be absent from every SQLite table after 2xx success!
  assertNoTableContains(storage.db, 'SECRET_TOKEN_NEVER_STORED_IN_DB')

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

  // Active in-flight pending lease (<60s) -> 409; >60s lease expiry rotates claimId; just under 23h still reclaims; >=23h transitions to unknown.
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
  // P4-S9: Crash lease expiry (>60s) reclaims with a rotated claimId.
  const leasedReclaim = store.claimManualEmail({
    requestId: 'req-inflight',
    documentKind: 'invoice',
    documentId: invId,
    recipient: 'ap@acme.example',
    subject: 'Inflight',
    payloadSha256: 'hash-inflight',
    nowMs: startMs + 61_000,
  })
  assert.equal(leasedReclaim.state, 'claimed')
  assert.notEqual(leasedReclaim.claimId, claimOnly.claimId)
  // P4-S9: Just under 23h (after another lease expiry) still succeeds.
  const justUnder23h = store.claimManualEmail({
    requestId: 'req-inflight',
    documentKind: 'invoice',
    documentId: invId,
    recipient: 'ap@acme.example',
    subject: 'Inflight',
    payloadSha256: 'hash-inflight',
    nowMs: startMs + 23 * 3_600_000 - 1_000,
  })
  assert.equal(justUnder23h.state, 'claimed')
  assert.notEqual(justUnder23h.claimId, leasedReclaim.claimId)
  // After the active 60s lease from justUnder23h expires past the 23h window, reclaim marks status='unknown'.
  const expiredPending = store.claimManualEmail({
    requestId: 'req-inflight',
    documentKind: 'invoice',
    documentId: invId,
    recipient: 'ap@acme.example',
    subject: 'Inflight',
    payloadSha256: 'hash-inflight',
    nowMs: startMs + 23 * 3_600_000 + 60_000,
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

  // P4-S8: Daily cap allows 4th send under maxPerDay: 4, blocks 5th with 429 without calling transport,
  // still replays already-sent requestIds with replayed: true, and resets cleanly on the next local day!
  const callsBefore4th = sentCalls.length
  nextOutcome = { kind: 'sent', providerId: 're_4th' }
  const fourthOk = await sendManualEmail({
    store,
    transport,
    sender,
    nowMs: startMs + 38_000,
    maxPerDay: 4,
    rawBody: {
      requestId: 'req-4th-ok',
      documentKind: 'invoice',
      documentId: invId,
      to: 'ap@acme.example',
      subject: '4th send',
      text: 'Within cap',
    },
  })
  assert.equal(fourthOk.status, 200)
  assert.equal(sentCalls.length, callsBefore4th + 1)

  const callsBeforeCap = sentCalls.length
  const capped = await sendManualEmail({
    store,
    transport,
    sender,
    nowMs: startMs + 40_000,
    maxPerDay: 4,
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
  assert.equal(sentCalls.length, callsBeforeCap)

  // Replaying an already-sent requestId still returns 200 with replayed:true and zero transport calls!
  const replayAtCap = await sendManualEmail({
    store,
    transport,
    sender,
    nowMs: startMs + 45_000,
    maxPerDay: 4,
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
  assert.equal('replayed' in replayAtCap.body && replayAtCap.body.replayed, true)
  assert.equal(sentCalls.length, callsBeforeCap)

  // Slice C N-4: Local-midnight daily cap reset in America/New_York (EDT = UTC-4):
  // 2026-06-16T03:59:59Z = 2026-06-15 23:59:59 EDT (still capped 429); 04:00:00Z = 2026-06-16 00:00:00 EDT (allowed 200)!
  const beforeMidnightMs = Date.parse('2026-06-16T03:59:59Z')
  t.mock.timers.setTime(beforeMidnightMs)
  const stillCapped = await sendManualEmail({
    store,
    transport,
    sender,
    nowMs: beforeMidnightMs,
    maxPerDay: 4,
    rawBody: {
      requestId: 'req-before-midnight',
      documentKind: 'invoice',
      documentId: invId,
      to: 'ap@acme.example',
      subject: 'Still capped',
      text: 'One second before local midnight',
    },
  })
  assert.equal(stillCapped.status, 429)
  assert.equal(sentCalls.length, callsBeforeCap)

  const atMidnightMs = Date.parse('2026-06-16T04:00:00Z')
  t.mock.timers.setTime(atMidnightMs)
  const nextDayOk = await sendManualEmail({
    store,
    transport,
    sender,
    nowMs: atMidnightMs,
    maxPerDay: 4,
    rawBody: {
      requestId: 'req-next-day',
      documentKind: 'invoice',
      documentId: invId,
      to: 'ap@acme.example',
      subject: 'Next day send',
      text: 'Allowed right at local midnight',
    },
  })
  assert.equal(nextDayOk.status, 200)
  assert.equal(sentCalls.length, callsBeforeCap + 1)
})

test('sendManualEmail preserves ambiguous history (P1-B1), guards estimate number collision (P1-S4), and reaps abandoned pending rows (P1-S5)', async (t) => {
  const startMs = Date.parse('2026-06-15T14:00:00Z')
  t.mock.timers.enable({ apis: ['Date'], now: startMs })
  const { storage, store, run, clientId, invId, estDraftId } = await setup()
  const sender = resolveEmailSender(
    { emailFrom: 'billing@studio.example', emailReplyTo: '' },
    { RESEND_API_KEY: 're_test_key' },
  )

  let nextOutcome: Awaited<ReturnType<EmailTransport['send']>> = { kind: 'ambiguous', error: '503 upstream' }
  const keys: string[] = []
  const transport: EmailTransport = {
    async send(_payload, key) {
      keys.push(key)
      return nextOutcome
    },
  }

  // P1-B1 (a): Ambiguous 5xx -> retry same requestId hits 429 rate_limited -> stays pending & retryable:true -> retry hits 200 sent!
  const bodyA = {
    requestId: 'req-p1b1-429',
    documentKind: 'invoice' as const,
    documentId: invId,
    to: 'ap@acme.example',
    subject: 'Invoice retry',
    text: 'Please see attached.',
  }
  const r1 = await sendManualEmail({ store, transport, sender, nowMs: startMs, rawBody: bodyA })
  assert.equal(r1.status, 502)

  // Even under the exact same frozen timestamp (startMs), reclaim sets claimed_at > first_attempt_at so priorAmbiguous is true!
  nextOutcome = { kind: 'rate_limited', retryAfterMs: 60_000, error: 'Too many requests' }
  const r2 = await sendManualEmail({ store, transport, sender, nowMs: startMs, rawBody: bodyA })
  assert.equal(r2.status, 429)
  assert.equal('retryable' in r2.body && r2.body.retryable, true)
  assert.equal(
    storage.db
      .prepare(`SELECT status, claim_id FROM wb_email_deliveries WHERE request_id=?`)
      .get(bodyA.requestId)?.status,
    'pending',
  )

  nextOutcome = { kind: 'sent', providerId: 're_after_429' }
  const r3 = await sendManualEmail({ store, transport, sender, nowMs: startMs + 1000, rawBody: bodyA })
  assert.equal(r3.status, 200)
  assert.deepEqual(keys, ['wb-send-req-p1b1-429', 'wb-send-req-p1b1-429', 'wb-send-req-p1b1-429'])
  assert(store.read().invoices.find((i) => i.id === invId)?.sentAt)

  // P1-B1 (b): Ambiguous 5xx -> retry same requestId hits 422 rejected -> becomes unknown (NOT failed) with 409!
  const bodyB = {
    requestId: 'req-p1b1-422',
    documentKind: 'invoice' as const,
    documentId: invId,
    to: 'ap@acme.example',
    subject: 'Invoice uncertain',
    text: 'Second send.',
  }
  nextOutcome = { kind: 'ambiguous', error: 'Connection reset' }
  assert.equal(
    (await sendManualEmail({ store, transport, sender, nowMs: startMs + 2000, rawBody: bodyB })).status,
    502,
  )
  nextOutcome = { kind: 'rejected', error: 'Validation rejected' }
  const r422 = await sendManualEmail({ store, transport, sender, nowMs: startMs + 3000, rawBody: bodyB })
  assert.equal(r422.status, 409)
  assert.equal(
    storage.db.prepare(`SELECT status FROM wb_email_deliveries WHERE request_id=?`).get(bodyB.requestId)
      ?.status,
    'unknown',
  )

  // P1-S4: Draft estimate custom number collision while Resend is in flight falls back to auto-numbering so sent commits!
  await run({
    op: 'editEstimate',
    id: estDraftId,
    expectedRevision: 1,
    design: { customNumber: 'EST-COLLIDE' },
  })
  const collisionTransport: EmailTransport = {
    async send() {
      // Another action claims EST-COLLIDE while Resend HTTP call is in flight!
      const { id: otherEstId } = await run({
        op: 'draftEstimate',
        clientId,
        design: {
          customNumber: 'EST-COLLIDE',
          issueDate: '2026-06-10',
          dueDate: '2026-07-10',
          lineItems: [{ id: 'ec1', title: 'Other', description: '', quantity: 1, unit: '', rateCents: 1000 }],
        },
      })
      await run({ op: 'sendEstimate', id: otherEstId })
      return { kind: 'sent', providerId: 're_est_collision_ok' }
    },
  }
  const estRes = await sendManualEmail({
    store,
    transport: collisionTransport,
    sender,
    nowMs: startMs + 5000,
    rawBody: {
      requestId: 'req-est-collision',
      documentKind: 'estimate',
      documentId: estDraftId,
      to: 'ap@acme.example',
      subject: 'Estimate',
      text: 'Proposal attached',
    },
  })
  assert.equal(estRes.status, 200)
  const sentEst = store.read().estimates.find((e) => e.id === estDraftId)!
  assert.equal(sentEst.status, 'sent')
  assert.notEqual(sentEst.number, 'EST-COLLIDE')
  assert.equal(sentEst.design.customNumber, '')
  assert(sentEst.number?.startsWith('EST-'))

  // P1-S5, Slice A S2 & Slice C S5: Abandoned pending manual send is NOT reaped early (<23h),
  // NOT reaped while an in-flight retry lease is still active, and IS persisted as unknown once both expire!
  const abandonedBody = {
    requestId: 'req-abandoned',
    documentKind: 'invoice' as const,
    documentId: invId,
    to: 'ap@acme.example',
    subject: 'Abandoned',
    text: 'Never retried',
  }
  nextOutcome = { kind: 'ambiguous', error: 'Timeout' }
  assert.equal(
    (await sendManualEmail({ store, transport, sender, nowMs: startMs + 6000, rawBody: abandonedBody }))
      .status,
    502,
  )
  const after23h = startMs + 6000 + 23 * 3_600_000 + 1
  // Slice C S5: Too early (<23h) -> reaps 0 and stays pending.
  assert.equal(store.reapExpiredManualDeliveries(after23h - 2), 0)
  assert.equal(
    storage.db.prepare(`SELECT status FROM wb_email_deliveries WHERE request_id=?`).get('req-abandoned')
      ?.status,
    'pending',
  )
  t.mock.timers.setTime(after23h)
  const readDelivery = store.read().emailDeliveries.find((d) => d.subject === 'Abandoned')
  assert.equal(readDelivery?.status, 'unknown')
  assert.equal(
    storage.db.prepare(`SELECT status FROM wb_email_deliveries WHERE request_id=?`).get('req-abandoned')
      ?.status,
    'pending',
  )
  const reaped = store.reapExpiredManualDeliveries(after23h)
  assert.equal(reaped, 1)
  assert.equal(
    storage.db.prepare(`SELECT status FROM wb_email_deliveries WHERE request_id=?`).get('req-abandoned')
      ?.status,
    'unknown',
  )

  // Slice A S2: Active in-flight retry lease claimed at T+22h59m55s is NOT reaped at T+23h00m05s so finalize succeeds!
  const leaseBaseMs = startMs + 10_000
  const inFlightClaim1 = store.claimManualEmail({
    requestId: 'req-inflight-edge',
    documentKind: 'invoice',
    documentId: invId,
    recipient: 'ap@acme.example',
    subject: 'Edge retry',
    payloadSha256: 'hash-edge',
    nowMs: leaseBaseMs,
  })
  assert.equal(inFlightClaim1.state, 'claimed')
  store.finalizeManualEmail({
    deliveryId: inFlightClaim1.deliveryId,
    claimId: inFlightClaim1.claimId,
    documentKind: 'invoice',
    documentId: invId,
    outcome: { kind: 'ambiguous', error: 'timeout' },
    nowMs: leaseBaseMs + 1_000,
  })
  const retryClaimAtEdge = store.claimManualEmail({
    requestId: 'req-inflight-edge',
    documentKind: 'invoice',
    documentId: invId,
    recipient: 'ap@acme.example',
    subject: 'Edge retry',
    payloadSha256: 'hash-edge',
    nowMs: leaseBaseMs + 23 * 3_600_000 - 5_000,
  })
  assert.equal(retryClaimAtEdge.state, 'claimed')
  // Reaper fires 10s later (past 23h, but within the 60s active lease) -> MUST NOT reap!
  assert.equal(store.reapExpiredManualDeliveries(leaseBaseMs + 23 * 3_600_000 + 5_000), 0)
  const edgeFin = store.finalizeManualEmail({
    deliveryId: retryClaimAtEdge.deliveryId,
    claimId: retryClaimAtEdge.claimId,
    documentKind: 'invoice',
    documentId: invId,
    outcome: { kind: 'sent', providerId: 're_edge_ok' },
    nowMs: leaseBaseMs + 23 * 3_600_000 + 6_000,
  })
  assert.equal(edgeFin.applied, true)
  assert.equal(edgeFin.delivery?.status, 'sent')
})
