import { money } from './invoice'
import type { BillingProfile, Estimate, Invoice } from './types'

export const MAX_MAILTO_LENGTH = 1800
export const MAX_EMAIL_SUBJECT_LENGTH = 200
export const MAX_EMAIL_BODY_LENGTH = 10_000

const FORBIDDEN_HEADER_RE = /[\p{Cc}\u2028\u2029]/u
const BARE_EMAIL_FORBIDDEN_RE = /[\p{Cc}\s\u2028\u2029,;<>?&]/u
const BARE_EMAIL_SHAPE_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const RFC5322_SPECIALS_RE = /[()<>@,;:\\".[\]]/

function wellFormed(value: string): string {
  const fn = (value as string & { toWellFormed?: () => string }).toWellFormed
  return typeof fn === 'function' ? fn.call(value) : value
}

function sliceCodePoints(value: string, maxUnits: number): string {
  const clean = wellFormed(value)
  if (clean.length <= maxUnits) return clean
  let cut = clean.slice(0, maxUnits)
  if (cut.length > 0) {
    const last = cut.charCodeAt(cut.length - 1)
    if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1)
  }
  return cut
}

export function hasForbiddenHeaderChars(value: string): boolean {
  return FORBIDDEN_HEADER_RE.test(value)
}

export function isValidBareEmail(raw: string): boolean {
  if (hasForbiddenHeaderChars(raw)) return false
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 320) return false
  if (BARE_EMAIL_FORBIDDEN_RE.test(trimmed)) return false
  return BARE_EMAIL_SHAPE_RE.test(trimmed)
}

export function sanitizeEmailHeaderText(raw: string, maxLen = MAX_EMAIL_SUBJECT_LENGTH): string {
  const collapsed = raw
    .replace(/[\p{Cc}\u2028\u2029]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return sliceCodePoints(collapsed, maxLen)
}

export function sanitizeDisplayName(raw: string): string {
  const collapsed = raw
    .replace(/[\p{Cc}\u2028\u2029"<>\\,;]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return sliceCodePoints(collapsed, 80)
}

export function formatFromHeader(displayName: string, bareEmail: string): string {
  const email = bareEmail.trim()
  if (!isValidBareEmail(email)) throw new Error('Invalid sender email address')
  const name = sanitizeDisplayName(displayName)
  const formattedName =
    name && RFC5322_SPECIALS_RE.test(name)
      ? `"${name.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
      : name
  const header = formattedName ? `${formattedName} <${email}>` : email
  if (hasForbiddenHeaderChars(header)) throw new Error('Invalid sender header')
  return header
}

export function normalizeEmailBody(raw: string): string {
  return wellFormed(raw)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u2028\u2029]/g, '\n')
    .replace(/\p{Cc}/gu, (ch) => (ch === '\n' || ch === '\t' ? ch : ''))
    .trim()
}

export function buildMailtoHref({ to, subject, body }: { to: string; subject: string; body: string }): {
  href: string
  tooLong: boolean
} {
  const cleanTo = to.trim()
  const recipient =
    cleanTo && isValidBareEmail(cleanTo) ? encodeURIComponent(wellFormed(cleanTo)).replaceAll('%40', '@') : ''
  const cleanSubject = wellFormed(sanitizeEmailHeaderText(subject))
  const cleanBody = wellFormed(normalizeEmailBody(body).replaceAll('\n', '\r\n'))
  const params: string[] = []
  if (cleanSubject) params.push('subject=' + encodeURIComponent(cleanSubject))
  if (cleanBody) params.push('body=' + encodeURIComponent(cleanBody))
  const query = params.length ? '?' + params.join('&') : ''
  const href = `mailto:${recipient}${query}`
  return { href, tooLong: href.length > MAX_MAILTO_LENGTH }
}

/** Extracts the embedded payment link from an overdue reminder body (before any Payment instructions section). */
export function extractReminderPaymentUrl(text: string): string {
  const beforeInstructions = text.split('\nPayment instructions:\n', 1)[0] ?? text
  const match = beforeInstructions.match(/^Pay (?:invoice )?online: (\S+)$/m)
  return match ? match[1] : ''
}

function senderLabel(
  billing: Pick<BillingProfile, 'businessName' | 'businessDetails'>,
  docBusiness?: string,
) {
  const fromProfile = billing.businessName.trim()
  if (fromProfile) return sanitizeEmailHeaderText(fromProfile, 80)
  const firstLine = (docBusiness || billing.businessDetails || '').trim().split(/\r?\n/, 1)[0] ?? ''
  return sanitizeEmailHeaderText(firstLine, 80)
}

function formatIsoDate(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso.slice(0, 10))
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString('en-US', { dateStyle: 'medium', timeZone: 'UTC' })
}

export function buildInvoiceEmailDraft({
  invoice,
  billing,
  shareUrl,
  paymentUrl,
}: {
  invoice: Pick<
    Invoice,
    | 'number'
    | 'client'
    | 'currency'
    | 'amountCents'
    | 'paidTotalCents'
    | 'balanceDueCents'
    | 'design'
    | 'business'
  >
  billing: Pick<BillingProfile, 'businessName' | 'businessDetails'>
  shareUrl?: string
  paymentUrl?: string
}): { subject: string; body: string } {
  const num = sanitizeEmailHeaderText(invoice.number || invoice.design.customNumber || 'Invoice', 60)
  const sender = senderLabel(billing, invoice.business)
  const subject = sanitizeEmailHeaderText(sender ? `Invoice ${num} from ${sender}` : `Invoice ${num}`)
  const balance = money(invoice.balanceDueCents, invoice.currency)
  const total = money(invoice.amountCents, invoice.currency)
  const due = invoice.design.dueDate ? formatIsoDate(invoice.design.dueDate) : ''
  const lines: string[] = []
  lines.push(invoice.client ? `Hi ${sanitizeEmailHeaderText(invoice.client, 120)},` : 'Hello,')
  lines.push('')
  if (shareUrl) {
    lines.push(`View invoice ${num}: ${shareUrl}`)
    lines.push('')
  }
  if (invoice.paidTotalCents > 0 && invoice.balanceDueCents > 0) {
    lines.push(
      `Invoice ${num} has a remaining balance of ${balance} (total ${total})${due ? `, due ${due}` : ''}.`,
    )
  } else if (invoice.amountCents > 0 && invoice.balanceDueCents === 0) {
    lines.push(`Invoice ${num} (${total}) is paid in full.`)
  } else {
    lines.push(`Invoice ${num} for ${balance}${due ? ` is due on ${due}` : ' is ready'}.`)
  }
  if (paymentUrl && invoice.balanceDueCents > 0) {
    lines.push(`Pay online: ${paymentUrl}`)
  }
  lines.push('')
  lines.push('Thank you,')
  if (sender) lines.push(sender)
  return { subject, body: lines.join('\n') }
}

export function buildEstimateEmailDraft({
  estimate,
  billing,
  shareUrl,
}: {
  estimate: Pick<Estimate, 'number' | 'client' | 'currency' | 'amountCents' | 'design' | 'business'>
  billing: Pick<BillingProfile, 'businessName' | 'businessDetails'>
  shareUrl?: string
}): { subject: string; body: string } {
  const num = sanitizeEmailHeaderText(estimate.number || estimate.design.customNumber || 'Estimate', 60)
  const sender = senderLabel(billing, estimate.business)
  const subject = sanitizeEmailHeaderText(sender ? `Estimate ${num} from ${sender}` : `Estimate ${num}`)
  const total = money(estimate.amountCents, estimate.currency)
  const validUntil = estimate.design.dueDate ? formatIsoDate(estimate.design.dueDate) : ''
  const lines: string[] = []
  lines.push(estimate.client ? `Hi ${sanitizeEmailHeaderText(estimate.client, 120)},` : 'Hello,')
  lines.push('')
  if (shareUrl) {
    lines.push(`Review and respond to estimate ${num}: ${shareUrl}`)
    lines.push('')
  }
  lines.push(
    `Estimate ${num} for ${total} is ready for your review${validUntil ? ` (valid until ${validUntil})` : ''}.`,
  )
  lines.push('')
  lines.push('Please let me know if you have any questions.')
  if (sender) {
    lines.push('')
    lines.push(sender)
  }
  return { subject, body: lines.join('\n') }
}

export function buildOverdueReminderEmail({
  invoice,
  billing,
  balanceDueCents,
  daysOverdue,
  paymentUrl,
}: {
  invoice: Pick<Invoice, 'number' | 'client' | 'currency' | 'details' | 'design' | 'business'>
  billing: Pick<BillingProfile, 'businessName' | 'businessDetails'>
  balanceDueCents: number
  daysOverdue: number
  paymentUrl?: string
}): { subject: string; text: string } {
  const num = sanitizeEmailHeaderText(invoice.number || 'Invoice', 60)
  const sender = senderLabel(billing, invoice.business)
  const subject = sanitizeEmailHeaderText(
    sender ? `Friendly reminder: Invoice ${num} from ${sender}` : `Friendly reminder: Invoice ${num}`,
  )
  if (hasForbiddenHeaderChars(subject)) {
    throw new Error('Reminder subject contains invalid characters')
  }
  const amount = money(balanceDueCents, invoice.currency)
  const due = formatIsoDate(invoice.design.dueDate)
  const dayWord = daysOverdue === 1 ? '1 day' : `${daysOverdue} days`
  const lines: string[] = []
  lines.push(invoice.client ? `Hi ${sanitizeEmailHeaderText(invoice.client, 120)},` : 'Hello,')
  lines.push('')
  lines.push(
    `This is a gentle reminder that invoice ${num} has an open balance of ${amount} and was due on ${due} (${dayWord} past due).`,
  )
  if (paymentUrl) {
    lines.push('')
    lines.push(`Pay invoice online: ${paymentUrl}`)
  }
  const cleanDetails = normalizeEmailBody(invoice.details)
  if (cleanDetails) {
    lines.push('')
    lines.push('Payment instructions:')
    lines.push(sliceCodePoints(cleanDetails, 2000))
  }
  lines.push('')
  lines.push('If you have already sent payment, please disregard this note.')
  lines.push('')
  lines.push('Thank you,')
  if (sender) lines.push(sender)
  return { subject, text: normalizeEmailBody(lines.join('\n')) }
}
