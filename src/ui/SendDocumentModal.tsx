import { useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import { Textarea } from '@ui-sdk/react/textarea'
import { Check, Copy, Link2, Mail, Send } from 'lucide-react'
import {
  buildEstimateEmailDraft,
  buildInvoiceEmailDraft,
  buildMailtoHref,
  formatFromHeader,
  isValidBareEmail,
} from '../lib/email'
import { resolveInvoicePaymentUrl } from '../lib/invoice'
import type { EmailDelivery, Estimate, Invoice } from '../lib/types'
import { Modal } from './Account'
import { useConfirmation } from './DocumentPaperEditor'
import { CopyLink, useTask } from './shared'
import { useWorkspace } from './Workspace'

const DELIVERY_STATUS_LABELS: Record<EmailDelivery['status'], string> = {
  sent: 'Sent',
  pending: 'Pending',
  failed: 'Failed',
  unknown: 'Unconfirmed',
}

export function EmailDeliveryHistory({
  deliveries,
  showWhenEmpty,
}: {
  deliveries: EmailDelivery[]
  showWhenEmpty: boolean
}) {
  if (deliveries.length === 0 && !showWhenEmpty) return null
  return (
    <section className="panel inset stack">
      <h3>Email delivery</h3>
      {deliveries.length === 0 ? (
        <p className="small">No emails sent from WaveBook for this document yet.</p>
      ) : (
        <div className="delivery-list stack">
          {deliveries.map((entry) => (
            <div key={entry.id} className="delivery-row">
              <div className="row between wrap">
                <strong>
                  {entry.kind === 'overdue_reminder'
                    ? `Overdue reminder (+${entry.reminderStep ?? 0}d)`
                    : 'Manual email'}
                </strong>
                <span className={'badge delivery-status ' + entry.status}>
                  {DELIVERY_STATUS_LABELS[entry.status]}
                </span>
              </div>
              <div className="small">
                To {entry.recipient} · {(entry.sentAt || entry.createdAt).slice(0, 16).replace('T', ' ')} UTC
              </div>
              {entry.errorMessage && (
                <div className="small delivery-error" role="status">
                  {entry.errorMessage}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

type SendDocumentProps =
  | { kind: 'invoice'; invoice: Invoice; close: () => void }
  | { kind: 'estimate'; estimate: Estimate; close: () => void }

export function SendDocumentModal(props: SendDocumentProps) {
  const { state, run, refresh } = useWorkspace()
  const { act, busy, error } = useTask()
  const [ask, confirmation] = useConfirmation()

  const clientId = props.kind === 'invoice' ? props.invoice.clientId : props.estimate.clientId
  const client = state.clients.find((c) => c.id === clientId)
  const activeLink = props.kind === 'invoice' ? props.invoice.activeLink : props.estimate.activeLink
  const docId = props.kind === 'invoice' ? props.invoice.id : props.estimate.id
  const paymentUrl = props.kind === 'invoice' ? resolveInvoicePaymentUrl(props.invoice, state.billing) : ''

  const initialDraft = useMemo(() => {
    if (props.kind === 'invoice') {
      return buildInvoiceEmailDraft({
        invoice: props.invoice,
        billing: state.billing,
        paymentUrl,
      })
    }
    return buildEstimateEmailDraft({
      estimate: props.estimate,
      billing: state.billing,
    })
  }, [props, state.billing, paymentUrl])

  const [to, setTo] = useState(client?.email?.trim() ?? '')
  const [subject, setSubject] = useState(initialDraft.subject)
  const [body, setBody] = useState(initialDraft.body)
  const [mintedUrl, setMintedUrl] = useState('')
  const [copiedMessage, setCopiedMessage] = useState(false)
  const [copyError, setCopyError] = useState('')
  const [promptMarkSent, setPromptMarkSent] = useState(false)
  const [markedSent, setMarkedSent] = useState(false)

  // Direct email state (opt-in Resend)
  const [requestId, setRequestId] = useState(() => crypto.randomUUID())
  const [retryable, setRetryable] = useState(false)
  const [sendBusy, setSendBusy] = useState(false)
  const [sendError, setSendError] = useState('')
  const [sentNotice, setSentNotice] = useState('')

  const { emailConfigured, envEmailFrom } = state.capabilities
  const effectiveFrom = state.billing.emailFrom.trim() || envEmailFrom.trim()
  const directReady = emailConfigured && isValidBareEmail(effectiveFrom)

  const mailto = useMemo(() => buildMailtoHref({ to: to.trim(), subject, body }), [to, subject, body])
  // P3-N2: Estimates only open SendDocumentModal when already sent; invoices may still be unsent.
  const needsMarkSent = props.kind === 'invoice' && !props.invoice.sentAt

  function resetSendAttempt() {
    setRequestId(crypto.randomUUID())
    setRetryable(false)
    setSendError('')
    setSentNotice('')
  }

  function updateField(setter: (v: string) => void, value: string) {
    setter(value)
    resetSendAttempt()
  }

  // P3-S2: Use functional setBody and replace the previously minted link instead of stacking two links.
  function insertLinkIntoBody(url: string, previousUrl: string) {
    const label = props.kind === 'invoice' ? `View invoice: ${url}` : `Review estimate: ${url}`
    setBody((prev) => {
      if (previousUrl && prev.includes(previousUrl)) {
        return prev.replaceAll(previousUrl, url)
      }
      if (prev.includes(url)) return prev
      const replaced = prev.replace(/^([^\n]+\n\n)/, `$1${label}\n\n`)
      return replaced === prev ? `${label}\n\n${prev}` : replaced
    })
    resetSendAttempt()
  }

  async function mintAndInsertLink() {
    if (sendBusy) return
    if (
      activeLink &&
      !(await ask({
        action: 'Replace link',
        description: 'Replacing creates a new link and invalidates earlier links.',
      }))
    ) {
      return
    }
    const previousUrl = mintedUrl
    const result =
      props.kind === 'invoice'
        ? await run({ op: 'invoiceLink', id: docId })
        : await run({ op: 'estimateLink', id: docId })
    const prefix = props.kind === 'invoice' ? '/i/' : '/e/'
    const url = location.origin + prefix + result.token
    setMintedUrl(url)
    insertLinkIntoBody(url, previousUrl)
  }

  async function copyMessage() {
    const formatted = `Subject: ${subject}\n\n${body}`
    setCopyError('')
    try {
      await navigator.clipboard.writeText(formatted)
      setCopiedMessage(true)
      setPromptMarkSent(true)
      setTimeout(() => setCopiedMessage(false), 2400)
    } catch {
      setCopyError('Could not copy to clipboard. Select and copy the message text manually.')
    }
  }

  async function confirmMarkSent() {
    if (props.kind === 'invoice') {
      await run({ op: 'markSent', id: props.invoice.id })
      setMarkedSent(true)
    }
  }

  async function sendDirect() {
    if (sendBusy) return
    setSendBusy(true)
    setSendError('')
    setSentNotice('')
    try {
      const res = await fetch('/api/send-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId,
          documentKind: props.kind,
          documentId: docId,
          to: to.trim(),
          subject: subject.trim(),
          text: body,
        }),
      })
      const data = (await res.json()) as {
        ok?: boolean
        error?: string
        retryable?: boolean
      }
      await refresh()
      if (res.ok && data.ok) {
        setRetryable(false)
        setSentNotice(`Sent to ${to.trim()}.`)
        return
      }
      if (data.retryable) {
        // Keep the same requestId so retrying uses the exact same Idempotency-Key.
        setRetryable(true)
      } else {
        setRetryable(false)
        setRequestId(crypto.randomUUID())
      }
      setSendError(data.error ?? 'Could not send email.')
    } catch {
      setRetryable(true)
      setSendError('Could not reach the server. You can safely retry this exact message.')
    } finally {
      setSendBusy(false)
    }
  }

  const title =
    props.kind === 'invoice'
      ? `Send invoice ${props.invoice.number ?? ''}`.trim()
      : `Send estimate ${props.estimate.number ?? ''}`.trim()
  const validTo = isValidBareEmail(to.trim())

  return (
    <Modal title={title} className="send-doc-dialog" onClose={props.close}>
      <div className="stack">
        <label>
          Recipient email
          <Input
            className="field"
            type="email"
            required
            disabled={sendBusy}
            placeholder="client@example.com"
            value={to}
            onValueChange={(v) => updateField(setTo, v)}
          />
        </label>

        <div className="send-link-box stack">
          <div className="row between wrap">
            <span className="field-label">
              {props.kind === 'invoice' ? 'Invoice share link' : 'Estimate share link'}
            </span>
            <Button
              type="button"
              className="btn"
              disabled={busy || sendBusy}
              onClick={() => act(mintAndInsertLink)}
            >
              <Link2 size={15} aria-hidden />
              {activeLink ? 'Replace link & insert' : 'Create link & insert'}
            </Button>
          </div>
          {mintedUrl ? (
            <CopyLink key={mintedUrl} url={mintedUrl} />
          ) : activeLink ? (
            <p className="small">
              An active share link exists. Replacing creates a new link and invalidates earlier links.
            </p>
          ) : (
            <p className="small">
              Optional. Create a private {props.kind === 'invoice' ? '/i/' : '/e/'} link to include in this
              message.
            </p>
          )}
        </div>

        <label>
          Subject
          <Input
            className="field"
            maxLength={200}
            disabled={sendBusy}
            value={subject}
            onValueChange={(v) => updateField(setSubject, v)}
          />
        </label>

        <label>
          Message
          <Textarea
            className="field"
            rows={7}
            maxLength={20000}
            disabled={sendBusy}
            value={body}
            onValueChange={(v) => updateField(setBody, v)}
          />
        </label>

        {mailto.tooLong && (
          <p className="small" role="status">
            This message is too long for some email apps in mailto links. Use Copy message to paste it
            cleanly.
          </p>
        )}

        {emailConfigured && !directReady && (
          <p className="summary-box">
            Direct email is available once you set a sender address in{' '}
            <Link className="text-link" to="/settings" onClick={props.close}>
              Settings
            </Link>
            .
          </p>
        )}

        {directReady && (
          <p className="small">From: {formatFromHeader(state.billing.businessName, effectiveFrom)}</p>
        )}

        {error}
        {copyError && (
          <p className="warning" role="alert">
            {copyError}
          </p>
        )}
        {sendError && (
          <p className="warning" role="alert">
            {sendError}
          </p>
        )}
        {sentNotice && (
          <p className="summary-box" role="status">
            {sentNotice}
          </p>
        )}

        <div className="row actions wrap">
          {directReady && (
            <Button
              type="button"
              className="btn primary"
              disabled={sendBusy || busy || !validTo || !subject.trim() || !body.trim()}
              onClick={() => void sendDirect()}
            >
              <Send size={16} aria-hidden />
              {sendBusy ? 'Sending…' : retryable ? 'Retry send' : 'Send email'}
            </Button>
          )}

          {!mailto.tooLong && validTo ? (
            <a
              className={directReady ? 'btn' : 'btn primary'}
              href={mailto.href}
              onClick={() => setPromptMarkSent(true)}
            >
              <Mail size={16} aria-hidden />
              Open in email app
            </a>
          ) : (
            <Button
              type="button"
              className={directReady ? 'btn' : 'btn primary'}
              disabled={!validTo || mailto.tooLong}
            >
              <Mail size={16} aria-hidden />
              Open in email app
            </Button>
          )}

          <Button type="button" className="btn" onClick={() => void copyMessage()}>
            {copiedMessage ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
            {copiedMessage ? 'Copied' : 'Copy message'}
          </Button>
        </div>

        {promptMarkSent && needsMarkSent && !markedSent && !sentNotice && (
          <div className="summary-box row between wrap" role="status">
            <span>Did you send it?</span>
            <Button
              type="button"
              className="btn primary"
              disabled={busy}
              onClick={() => act(confirmMarkSent)}
            >
              Mark as sent
            </Button>
          </div>
        )}

        {markedSent && (
          <p className="summary-box" role="status">
            Marked as sent.
          </p>
        )}

        <div className="row between wrap">
          <span />
          <Button type="button" className="btn" onClick={props.close}>
            Done
          </Button>
        </div>
      </div>
      {confirmation}
    </Modal>
  )
}
