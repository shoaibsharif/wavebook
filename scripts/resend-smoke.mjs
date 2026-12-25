import { chromium, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

export async function verifyResendFixture({ origin, api, login, mockResend }) {
  const run = (action, status) => api('run', { ...action, requestId: randomUUID() }, status)
  const statusRes = await (await fetch(origin + '/api/status')).json()
  assert.equal(statusRes.test, true)
  const { today } = statusRes
  const offset = (days) => new Date(Date.parse(today) + days * 86400000).toISOString().slice(0, 10)

  // Seed client, one invoice for manual sending, and two overdue sent invoices (one active, one paused) for reminders.
  const { id: clientId } = await run({
    op: 'addClient',
    name: 'Resend Client Co',
    email: 'ap@resend-client.example',
    rateCents: 10000,
  })
  await run({
    op: 'updateBilling',
    billing: {
      businessName: 'Resend Studio',
      defaultPaymentUrl: 'https://buy.stripe.com/resend_fixture_pay',
    },
  })

  const { id: manualInvId } = await run({
    op: 'draftInvoice',
    clientId,
    design: {
      issueDate: today,
      dueDate: offset(14),
      lineItems: [
        { id: 'm1', title: 'Consulting', description: '', quantity: 3, unit: 'hrs', rateCents: 10000 },
      ],
    },
  })
  await run({ op: 'issueInvoice', id: manualInvId })

  const { id: overdueActiveId } = await run({
    op: 'draftInvoice',
    clientId,
    design: {
      issueDate: offset(-21),
      dueDate: offset(-7),
      lineItems: [
        { id: 'o1', title: 'Overdue Sprint', description: '', quantity: 2, unit: 'hrs', rateCents: 15000 },
      ],
    },
  })
  await run({ op: 'issueInvoice', id: overdueActiveId })

  const { id: overduePausedId } = await run({
    op: 'draftInvoice',
    clientId,
    design: {
      issueDate: offset(-21),
      dueDate: offset(-7),
      lineItems: [
        { id: 'o2', title: 'Paused Sprint', description: '', quantity: 1, unit: 'hrs', rateCents: 10000 },
      ],
    },
  })
  await run({ op: 'issueInvoice', id: overduePausedId })
  await run({ op: 'setInvoiceRemindersPaused', id: overduePausedId, paused: true })

  // P5-S8: Historical 30-day-old overdue invoice (step 7 fell before activeFrom today -> backlog guard must skip).
  const { id: overdueBacklogId } = await run({
    op: 'draftInvoice',
    clientId,
    design: {
      issueDate: offset(-45),
      dueDate: offset(-30),
      lineItems: [
        { id: 'o3', title: 'Old Backlog', description: '', quantity: 1, unit: 'hrs', rateCents: 12000 },
      ],
    },
  })
  await run({ op: 'issueInvoice', id: overdueBacklogId })

  // P5-S8: Paid overdue invoice (due 7 days ago, paid in full -> must never be reminded).
  const { id: overduePaidId } = await run({
    op: 'draftInvoice',
    clientId,
    design: {
      issueDate: offset(-21),
      dueDate: offset(-7),
      lineItems: [
        { id: 'o4', title: 'Paid Overdue', description: '', quantity: 1, unit: 'hrs', rateCents: 9000 },
      ],
    },
  })
  await run({ op: 'issueInvoice', id: overduePaidId })
  await run({
    op: 'recordPayment',
    invoiceId: overduePaidId,
    amountCents: 9000,
    paidAt: today,
    method: 'card',
  })

  // 1. Verify 401 config error from Resend surfaces alert banner in Settings and does NOT mark invoice sent.
  mockResend.enqueueResponse(401, { name: 'invalid_api_key', message: 'API key is invalid' })
  const badSend = await api(
    'send-email',
    {
      requestId: randomUUID(),
      documentKind: 'invoice',
      documentId: manualInvId,
      to: 'ap@resend-client.example',
      subject: 'Should fail 401',
      text: 'Testing 401 handling',
    },
    502,
  )
  assert.match(badSend.error, /API key is invalid/)
  const manualInvAfter401 = (await api('workspace')).invoices.find((i) => i.id === manualInvId)
  assert(manualInvAfter401, 'expected manualInvId in workspace')
  assert.equal(manualInvAfter401.sentAt, undefined, '401 send failure must not set sentAt')

  // 2. Playwright browser verification: Settings unlocked + 401 banner + save clears banner + 320/360/390px + direct Send email!
  mockResend.setNextResponse(200, { id: 're_mock_manual_1' })
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  try {
    const page = await browser.newPage({ viewport: { width: 1360, height: 960 } })
    page.setDefaultTimeout(12000)
    await page.goto(origin + '/settings')
    await page.getByLabel('Email').fill(login.email)
    await page.getByLabel('Password').fill(login.password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()

    // Opt-in Resend controls are unlocked AND the 401 config error banner is visible!
    await expect(page.getByRole('alert')).toContainText('API key is invalid')
    await expect(page.getByText(/WAVEBOOK_EMAIL_FROM \(billing@mock-studio\.example\)/)).toBeVisible()
    await page.getByRole('checkbox', { name: /Send gentle overdue invoice reminders/ }).click()
    await page.getByLabel('Days after due date (up to 3, max 90)').fill('7')
    await page.getByRole('combobox', { name: /Send hour/ }).click()
    await page.getByRole('option', { name: '12:00 AM', exact: true }).click()
    for (const width of [320, 360, 390]) {
      await page.setViewportSize({ width, height: 844 })
      assert(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        `opt-in settings overflows at ${width}px`,
      )
    }
    await page.setViewportSize({ width: 1360, height: 960 })
    await page.getByRole('button', { name: 'Save billing defaults', exact: true }).click()
    await expect(page.getByRole('status')).toHaveText('Billing defaults saved.')
    await expect(page.getByRole('alert')).toHaveCount(0)

    // Open manualInvId, open Send invoice modal, verify 320/360/390px bounding box fit, and send directly!
    await page.goto(origin + '/invoices/' + manualInvId)
    await page.getByRole('button', { name: 'Send invoice', exact: true }).first().click()
    const dlg = page.getByRole('dialog')
    await expect(dlg).toBeVisible()
    for (const width of [320, 360, 390]) {
      await page.setViewportSize({ width, height: 844 })
      const fit = await dlg.evaluate((el) => {
        const rect = el.getBoundingClientRect()
        return {
          ok: el.scrollWidth <= el.clientWidth + 1 && rect.left >= -1 && rect.right <= window.innerWidth + 1,
        }
      })
      assert(fit.ok, `opt-in Send modal overflows at ${width}px`)
    }
    await page.setViewportSize({ width: 1360, height: 960 })
    await dlg.getByRole('button', { name: 'Send email', exact: true }).click()
    await expect(dlg.getByText('Sent to ap@resend-client.example.')).toBeVisible()
    await dlg.getByRole('button', { name: 'Done', exact: true }).click()
    await expect(page.locator('.invoice-lock')).toContainText('Sent and locked')
    await expect(page.locator('.delivery-row').first()).toContainText('Manual email')
    await expect(page.locator('.delivery-row').first()).toContainText('Sent')

    // Verify mock Resend captured the manual email with proper method, path, Bearer auth & Idempotency-Key.
    const manualReqs = mockResend.requests.filter((r) => r.idempotencyKey.startsWith('wb-send-'))
    assert.equal(manualReqs.length, 2) // 1st was the 401 probe, 2nd was the 200 browser send
    const sentReq = manualReqs[1]
    assert.equal(sentReq.method, 'POST')
    assert.equal(sentReq.url, '/emails')
    assert.equal(sentReq.auth, 'Bearer re_mock_test_key')
    assert.equal(sentReq.body.from, 'Resend Studio <billing@mock-studio.example>')
    assert.deepEqual(sentReq.body.to, ['ap@resend-client.example'])
    assert(sentReq.body.text.includes('https://buy.stripe.com/resend_fixture_pay'))

    // P5-S10: Manual send-email replay with the same requestId produces ONLY 1 upstream Resend call!
    const replayReqId = randomUUID()
    const replayPayload = {
      requestId: replayReqId,
      documentKind: 'invoice',
      documentId: manualInvId,
      to: 'ap@resend-client.example',
      subject: 'Replay test invoice',
      text: 'Testing exact manual send idempotency replay',
    }
    const replayFirst = await api('send-email', replayPayload, 200)
    assert.equal(replayFirst.ok, true)
    const replaySecond = await api('send-email', replayPayload, 200)
    assert.equal(replaySecond.ok, true)
    assert.equal(replaySecond.replayed, true)
    assert.equal(
      mockResend.requests.filter((r) => r.idempotencyKey === `wb-send-${replayReqId}`).length,
      1,
      'Replayed manual send-email must not hit Resend twice',
    )

    // 3. Mark the 4 overdue test invoices sent ONLY after queueing the 500 response, then drive real DO alarms deterministically.
    async function waitIdleAlarmState() {
      let state = await api('test/alarm-state')
      for (let i = 0; i < 30 && state.running; i++) {
        await new Promise((r) => setTimeout(r, 150))
        state = await api('test/alarm-state')
      }
      assert.equal(state.running, false, 'Previous alarm still running before test trigger')
      return state
    }

    async function waitForNextAlarm(beforeRunCount) {
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 250))
        const cur = await api('test/alarm-state')
        if (cur.runCount > beforeRunCount && !cur.running) return cur
      }
      throw new Error('Timed out waiting for Durable Object alarm to complete')
    }

    async function triggerRealAlarmAndWait(body = {}) {
      const before = await waitIdleAlarmState()
      await api('test/alarm', body)
      return waitForNextAlarm(before.runCount)
    }

    // P5-S9: First alarm hits Resend 500 -> stays pending; second alarm retries with EXACT same Idempotency-Key & body -> 200 sent!
    const before500 = await waitIdleAlarmState()
    mockResend.enqueueResponse(500, { name: 'application_error', message: 'Temporary upstream outage' })
    mockResend.setNextResponse(200, { id: 're_mock_reminder_1' })
    await run({ op: 'markSent', id: overdueActiveId })
    await run({ op: 'markSent', id: overduePausedId })
    await run({ op: 'markSent', id: overdueBacklogId })
    await run({ op: 'markSent', id: overduePaidId })
    await api('test/alarm', {})
    await waitForNextAlarm(before500.runCount)
    const remReqsAfter500 = mockResend.requests.filter((r) => r.idempotencyKey.startsWith('wb-rem-'))
    assert.equal(remReqsAfter500.length, 1, 'Expected 1 reminder attempt on initial 500 alarm run')
    assert.equal(remReqsAfter500[0].idempotencyKey, `wb-rem-${overdueActiveId}-${offset(-7)}-s7`)

    await triggerRealAlarmAndWait({ fastForwardPending: true })
    const remReqsAfterRetry = mockResend.requests.filter((r) => r.idempotencyKey.startsWith('wb-rem-'))
    assert.equal(remReqsAfterRetry.length, 2, 'Expected exact retry attempt on second DO alarm run')
    assert.equal(remReqsAfterRetry[1].method, 'POST')
    assert.equal(remReqsAfterRetry[1].url, '/emails')
    assert.equal(remReqsAfterRetry[1].auth, 'Bearer re_mock_test_key')
    assert.equal(remReqsAfterRetry[1].idempotencyKey, remReqsAfter500[0].idempotencyKey)
    assert.deepEqual(remReqsAfterRetry[1].body, remReqsAfter500[0].body)
    assert.equal(remReqsAfterRetry[1].body.from, 'Resend Studio <billing@mock-studio.example>')
    assert.deepEqual(remReqsAfterRetry[1].body.to, ['ap@resend-client.example'])
    assert(remReqsAfterRetry[1].body.text.includes('$300.00'))
    assert(remReqsAfterRetry[1].body.text.includes('https://buy.stripe.com/resend_fixture_pay'))
    assert(!remReqsAfterRetry[1].body.text.includes('/i/'))
    assert(!remReqsAfterRetry[1].body.text.includes('/c/'))

    // Trigger DO alarm a THIRD time -> idempotent: 0 additional sends, 0 for paused/backlog/paid invoices!
    await triggerRealAlarmAndWait()
    const remReqsAfter3 = mockResend.requests.filter((r) => r.idempotencyKey.startsWith('wb-rem-'))
    assert.equal(remReqsAfter3.length, 2, 'Third DO alarm must NOT duplicate overdue reminder')
    // Total upstream Resend requests: 401 probe (1) + browser send (1) + manual replay (1) + alarm 500 (1) + alarm 200 retry (1) = 5.
    assert.equal(mockResend.requests.length, 5)
    for (const req of mockResend.requests) {
      assert.equal(req.method, 'POST')
      assert.equal(req.url, '/emails')
    }

    // Confirm delivery log appears on the active overdue invoice UI and NOT on paused, backlog, or paid invoices.
    await page.goto(origin + '/invoices/' + overdueActiveId)
    await expect(page.locator('.delivery-row').first()).toContainText('Overdue reminder (+7d)')
    await expect(page.locator('.delivery-row').first()).toContainText('Sent')
    for (const silentId of [overduePausedId, overdueBacklogId, overduePaidId]) {
      await page.goto(origin + '/invoices/' + silentId)
      await expect(page.getByText('No emails sent from WaveBook for this document yet.')).toBeVisible()
    }
    await page.goto(origin + '/invoices/' + overduePausedId)
    await expect(page.getByRole('button', { name: 'Resume reminders', exact: true })).toBeVisible()
  } finally {
    await browser.close()
  }
  console.log(
    'Opt-in Resend fixture (401 banner, Settings unlock, manual send + replay, real DO alarm 500->200 retry + idempotency + pause/backlog/paid guards) ok',
  )
}
