import { formatFromHeader, hasForbiddenHeaderChars, isValidBareEmail, normalizeEmailBody } from '../lib/email'
import type { BillingProfile, EmailDelivery } from '../lib/types'
import { manualEmailSendSchema } from './store-schema'
import { MANUAL_DAILY_EMAIL_LIMIT, sha256, type ReminderFinalizeInput, type Store } from './store'

export const DEFAULT_RESEND_URL = 'https://api.resend.com'
const DEFAULT_TIMEOUT_MS = 10_000
const MAX_RETRY_AFTER_MS = 86_400_000

export interface EmailPayload {
  from: string
  to: string
  replyTo?: string
  subject: string
  text: string
}

export interface EmailTransport {
  send(payload: EmailPayload, idempotencyKey: string): Promise<ReminderFinalizeInput>
}

export interface ResolvedEmailSender {
  emailConfigured: boolean
  apiKey: string
  fromEmail: string
  replyTo: string
  envEmailFrom: string
  ready: boolean
}

export function resolveEmailSender(
  billing: Pick<BillingProfile, 'emailFrom' | 'emailReplyTo'>,
  env: { RESEND_API_KEY?: string; WAVEBOOK_EMAIL_FROM?: string },
): ResolvedEmailSender {
  const apiKey = (env.RESEND_API_KEY ?? '').trim()
  const emailConfigured = apiKey.length > 0
  const envEmailFrom = (env.WAVEBOOK_EMAIL_FROM ?? '').trim()
  const fromEmail = (billing.emailFrom ?? '').trim() || envEmailFrom
  const replyTo = (billing.emailReplyTo ?? '').trim()
  const ready = emailConfigured && isValidBareEmail(fromEmail) && (!replyTo || isValidBareEmail(replyTo))
  return { emailConfigured, apiKey, fromEmail, replyTo, envEmailFrom, ready }
}

/**
 * Resolves the Resend API base URL. Only test workspaces (`test-*`) may override it,
 * and only to an unauthenticated plain `http://127.0.0.1` loopback URL. Test workspaces
 * without `WAVEBOOK_RESEND_URL` refuse to call live `api.resend.com`.
 */
export function resolveResendBaseUrl(env: { WORKSPACE_ID?: string; WAVEBOOK_RESEND_URL?: string }): string {
  const raw = (env.WAVEBOOK_RESEND_URL ?? '').trim()
  if (!raw) {
    if (env.WORKSPACE_ID?.startsWith('test-')) {
      throw new Error('Test workspaces must configure WAVEBOOK_RESEND_URL instead of calling live Resend.')
    }
    return DEFAULT_RESEND_URL
  }
  if (!env.WORKSPACE_ID?.startsWith('test-')) {
    throw new Error('WAVEBOOK_RESEND_URL override is only allowed in test-* workspaces.')
  }
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('Invalid WAVEBOOK_RESEND_URL override.')
  }
  if (
    parsed.protocol !== 'http:' ||
    parsed.hostname !== '127.0.0.1' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    throw new Error('WAVEBOOK_RESEND_URL must use http://127.0.0.1 without credentials, query, or hash.')
  }
  return (parsed.origin + parsed.pathname).replace(/\/+$/, '')
}

export function parseRetryAfterMs(header: string | null, nowMs: number, fallbackMs: number): number {
  const raw = header?.trim()
  if (!raw) return fallbackMs
  let deltaMs: number
  if (/^\d+$/.test(raw)) {
    deltaMs = Number(raw) * 1_000
  } else {
    const parsedDate = Date.parse(raw)
    if (!Number.isFinite(parsedDate)) return fallbackMs
    deltaMs = parsedDate - nowMs
  }
  if (!Number.isFinite(deltaMs) || deltaMs <= 0) return fallbackMs
  return Math.min(Math.max(deltaMs, 1_000), MAX_RETRY_AFTER_MS)
}

function cleanProviderError(message: string): string {
  return message
    .replace(/[\p{Cc}\u2028\u2029]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240)
}

export function classifyResendResponse(
  status: number,
  bodyText: string,
  headers: Headers,
  nowMs = Date.now(),
): ReminderFinalizeInput {
  let id = ''
  let name = ''
  let message = ''
  if (bodyText) {
    try {
      const parsed = JSON.parse(bodyText) as { id?: unknown; name?: unknown; message?: unknown }
      if (typeof parsed.id === 'string') id = parsed.id
      if (typeof parsed.name === 'string') name = parsed.name
      if (typeof parsed.message === 'string') message = parsed.message
    } catch {
      // Non-JSON response body.
    }
  }
  const detail = cleanProviderError(message)

  if (status >= 200 && status < 300) {
    return { kind: 'sent', providerId: id }
  }
  if (status === 401 || status === 403) {
    return {
      kind: 'config_error',
      error:
        detail ||
        'Resend rejected the API key or sender domain. Verify RESEND_API_KEY and your sender address in Settings.',
    }
  }
  if (status === 429) {
    const combined = `${name} ${message}`
    if (
      name === 'daily_quota_exceeded' ||
      name === 'monthly_quota_exceeded' ||
      /daily[\s_-]?quota|monthly[\s_-]?quota/i.test(combined)
    ) {
      return {
        kind: 'quota_exceeded',
        retryAfterMs: parseRetryAfterMs(headers.get('retry-after'), nowMs, 3_600_000),
        error: detail || 'Resend sending quota reached. Delivery paused temporarily.',
      }
    }
    return {
      kind: 'rate_limited',
      retryAfterMs: parseRetryAfterMs(headers.get('retry-after'), nowMs, 60_000),
      error: detail || 'Resend rate limit reached. Please try again shortly.',
    }
  }
  if (status === 409) {
    const combined = `${name} ${message}`
    if (name === 'concurrent_idempotent_requests' || /concurrent_idempotent/i.test(combined)) {
      return {
        kind: 'concurrent_conflict',
        retryAfterMs: parseRetryAfterMs(headers.get('retry-after'), nowMs, 60_000),
        error: detail || 'Email delivery is already in progress.',
      }
    }
    return {
      kind: 'idempotency_mismatch',
      error: detail || 'Email provider reported an idempotency mismatch.',
    }
  }
  if (status === 400 || status === 422) {
    const combined = `${name} ${message}`
    if (
      /api key is invalid/i.test(combined) ||
      /domain is not verified/i.test(combined) ||
      /invalid\s+`?from`?\s+field/i.test(combined)
    ) {
      return {
        kind: 'config_error',
        error:
          detail ||
          'Resend rejected the API key or sender address. Verify RESEND_API_KEY and your sender address in Settings.',
      }
    }
    return {
      kind: 'rejected',
      error: detail || 'Email provider rejected this message.',
    }
  }
  if (status === 404 || status === 405) {
    return {
      kind: 'rejected',
      error: detail || `Email provider returned HTTP ${status}.`,
    }
  }
  return {
    kind: 'ambiguous',
    error: detail || `Email provider returned HTTP ${status}.`,
  }
}

export function resendTransport(options: {
  apiKey: string
  baseUrl?: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
  now?: () => number
}): EmailTransport {
  const baseUrl = (options.baseUrl ?? DEFAULT_RESEND_URL).replace(/\/+$/, '')
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const now = options.now ?? Date.now

  return {
    async send(payload, idempotencyKey): Promise<ReminderFinalizeInput> {
      if (
        hasForbiddenHeaderChars(payload.from) ||
        hasForbiddenHeaderChars(payload.to) ||
        (payload.replyTo && hasForbiddenHeaderChars(payload.replyTo)) ||
        hasForbiddenHeaderChars(payload.subject) ||
        hasForbiddenHeaderChars(idempotencyKey)
      ) {
        return { kind: 'rejected', error: 'Email headers contain invalid control characters.' }
      }
      let res: Response
      try {
        res = await fetchImpl(`${baseUrl}/emails`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${options.apiKey}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': idempotencyKey,
          },
          body: JSON.stringify({
            from: payload.from,
            to: [payload.to],
            ...(payload.replyTo ? { reply_to: payload.replyTo } : {}),
            subject: payload.subject,
            text: payload.text,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        })
      } catch {
        return {
          kind: 'ambiguous',
          error: 'Email provider timed out or could not be reached.',
        }
      }
      let text = ''
      try {
        text = await res.text()
      } catch {
        if (res.ok) return { kind: 'sent', providerId: '' }
        return { kind: 'ambiguous', error: 'Email provider response could not be read.' }
      }
      return classifyResendResponse(res.status, text, res.headers, now())
    },
  }
}

export type ManualSendHttpResult =
  | { status: 200; body: { ok: true; delivery: EmailDelivery; replayed?: true } }
  | {
      status: 400 | 404 | 409 | 422 | 429 | 502 | 503
      body: { error: string; delivery?: EmailDelivery; retryable?: boolean }
    }

export async function sendManualEmail(params: {
  store: Store
  transport: EmailTransport
  sender: ResolvedEmailSender
  rawBody: unknown
  nowMs?: number | (() => number)
  maxPerDay?: number
}): Promise<ManualSendHttpResult> {
  const getNow =
    typeof params.nowMs === 'function'
      ? params.nowMs
      : params.nowMs !== undefined
        ? () => params.nowMs as number
        : () => Date.now()
  if (!params.sender.emailConfigured) {
    return { status: 503, body: { error: 'Direct email sending is not configured.' } }
  }
  if (!isValidBareEmail(params.sender.fromEmail)) {
    return {
      status: 400,
      body: { error: 'Configure a valid sender email address in Settings before sending.' },
    }
  }
  if (params.sender.replyTo && !isValidBareEmail(params.sender.replyTo)) {
    return {
      status: 400,
      body: { error: 'Configure a valid reply-to email address in Settings.' },
    }
  }

  const parsed = manualEmailSendSchema.safeParse(params.rawBody)
  if (!parsed.success) {
    return {
      status: 400,
      body: { error: parsed.error.issues[0]?.message || 'Invalid email request.' },
    }
  }
  const input = parsed.data

  const claimNowMs = getNow()
  const docCheck = params.store.validateManualEmailDocument(input.documentKind, input.documentId, claimNowMs)
  if (!docCheck.ok) {
    return { status: docCheck.status, body: { error: docCheck.error } }
  }

  const billing = params.store.billingProfile()
  const payload: EmailPayload = {
    from: formatFromHeader(billing.businessName, params.sender.fromEmail),
    to: input.to,
    ...(params.sender.replyTo ? { replyTo: params.sender.replyTo } : {}),
    subject: input.subject,
    text: normalizeEmailBody(input.text),
  }
  const payloadSha256 = await sha256(
    JSON.stringify({
      documentKind: input.documentKind,
      documentId: input.documentId,
      ...payload,
    }),
  )

  const claim = params.store.claimManualEmail({
    requestId: input.requestId,
    documentKind: input.documentKind,
    documentId: input.documentId,
    recipient: input.to,
    subject: input.subject,
    payloadSha256,
    nowMs: claimNowMs,
    maxPerDay: params.maxPerDay ?? MANUAL_DAILY_EMAIL_LIMIT,
  })
  if (claim.state === 'replay_sent') {
    return { status: 200, body: { ok: true, delivery: claim.delivery, replayed: true } }
  }
  if (claim.state === 'conflict') {
    return {
      status: claim.status,
      body: { error: claim.error, ...(claim.delivery ? { delivery: claim.delivery } : {}) },
    }
  }

  const outcome = await params.transport.send(payload, `wb-send-${input.requestId}`)
  const finalized = params.store.finalizeManualEmail({
    deliveryId: claim.deliveryId,
    claimId: claim.claimId,
    documentKind: input.documentKind,
    documentId: input.documentId,
    outcome,
    nowMs: getNow(),
  })

  if (outcome.kind === 'sent') {
    return { status: 200, body: { ok: true, delivery: finalized.delivery! } }
  }
  if (outcome.kind === 'rejected') {
    if (finalized.delivery?.status === 'unknown') {
      return {
        status: 409,
        body: {
          error: finalized.delivery.errorMessage || outcome.error,
          delivery: finalized.delivery,
        },
      }
    }
    return {
      status: 422,
      body: { error: outcome.error, ...(finalized.delivery ? { delivery: finalized.delivery } : {}) },
    }
  }
  if (outcome.kind === 'rate_limited' || outcome.kind === 'quota_exceeded') {
    return {
      status: 429,
      body: {
        error: outcome.error,
        ...(finalized.retryable ? { retryable: true } : {}),
        ...(finalized.delivery ? { delivery: finalized.delivery } : {}),
      },
    }
  }
  if (outcome.kind === 'idempotency_mismatch') {
    return {
      status: 409,
      body: { error: outcome.error, ...(finalized.delivery ? { delivery: finalized.delivery } : {}) },
    }
  }
  if (outcome.kind === 'config_error') {
    return {
      status: 502,
      body: {
        error: outcome.error,
        ...(finalized.retryable ? { retryable: true } : {}),
        ...(finalized.delivery ? { delivery: finalized.delivery } : {}),
      },
    }
  }
  return {
    status: 502,
    body: {
      error: outcome.error,
      retryable: true,
      ...(finalized.delivery ? { delivery: finalized.delivery } : {}),
    },
  }
}
