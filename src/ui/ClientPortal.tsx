import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import { Textarea } from '@ui-sdk/react/textarea'
import { Archive, CircleAlert, CircleCheck, ExternalLink, Eye, Info, MessageSquare, X } from 'lucide-react'
import {
  estimateDisplayStatus,
  invoiceDisplayStatus,
  invoicePaymentSummary,
  money,
  paymentUrlHost,
  safePaymentUrl,
} from '../lib/invoice'
import type {
  PublicClientPortal,
  PublicEstimate,
  PublicInvoice,
  PublicPortalEstimate,
  PublicPortalInvoice,
} from '../lib/types'
import { Modal } from './Account'
import {
  DownloadEstimate,
  DownloadInvoice,
  EstimateSheet,
  EstimateStatusBadge,
  InvoiceSheet,
  StatusBadge,
} from './InvoiceSheet'
import { saveFile } from './shared'

function formatDate(iso: string) {
  return new Date(iso.slice(0, 10)).toLocaleDateString('en-US', { dateStyle: 'medium', timeZone: 'UTC' })
}

function hydrateInvoice(inv: PublicPortalInvoice, logos: string[], today: string): PublicInvoice {
  const logoDataUrl = inv.logoIndex !== undefined ? (logos[inv.logoIndex] ?? '') : ''
  return {
    ...inv,
    today,
    design: {
      ...inv.design,
      logoDataUrl,
    },
  }
}

function hydrateEstimate(est: PublicPortalEstimate, logos: string[], today: string): PublicEstimate {
  const logoDataUrl = est.logoIndex !== undefined ? (logos[est.logoIndex] ?? '') : ''
  return {
    ...est,
    today,
    design: {
      ...est.design,
      logoDataUrl,
    },
  }
}

function zipFilename(clientName: string) {
  const slug = clientName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return (slug || 'client') + '-invoices.zip'
}

function PortalEstimateStatusBanner({ estimate, today }: { estimate: PublicPortalEstimate; today: string }) {
  const display = estimateDisplayStatus(estimate, today)
  const amount = money(estimate.amountCents, estimate.currency)
  const { dueDate } = estimate.design

  function banner(tone: string, text: string, Icon = Info) {
    return (
      <div className={'public-invoice-banner row no-print ' + tone} role="status">
        <Icon size={20} aria-hidden />
        <span>{text}</span>
      </div>
    )
  }

  if (display === 'accepted') {
    const datePart = estimate.respondedAt ? ` on ${formatDate(estimate.respondedAt)}` : ''
    if (estimate.responseSource === 'owner') {
      return banner('paid', `Marked accepted by the sender${datePart} · ${amount}`, CircleCheck)
    }
    const whoPart =
      estimate.responseSource === 'client' && estimate.responderName ? ` by ${estimate.responderName}` : ''
    return banner('paid', `Accepted${datePart}${whoPart} · ${amount}`, CircleCheck)
  }
  if (display === 'changes_requested') {
    const datePart = estimate.respondedAt ? ` on ${formatDate(estimate.respondedAt)}` : ''
    const label =
      estimate.responseSource === 'owner'
        ? `Changes recorded by the sender${datePart}`
        : `Changes requested${datePart}`
    return banner('neutral', label, MessageSquare)
  }
  if (display === 'declined') {
    const datePart = estimate.respondedAt ? ` on ${formatDate(estimate.respondedAt)}` : ''
    const label =
      estimate.responseSource === 'owner' ? `Marked declined by the sender${datePart}` : `Declined${datePart}`
    return banner('overdue', label, CircleAlert)
  }
  if (display === 'expired' && dueDate) {
    return banner('overdue', `This estimate expired on ${formatDate(dueDate)}`, CircleAlert)
  }
  if (dueDate) {
    return banner('due', `Estimate for ${amount} · Valid until ${formatDate(dueDate)}`)
  }
  return banner('neutral', `Estimate for ${amount}`)
}

function PortalEstimateModal({
  token,
  estimate,
  logos,
  today,
  onPortalUpdated,
  onPortalNotice,
  close,
}: {
  token: string
  estimate: PublicPortalEstimate
  logos: string[]
  today: string
  onPortalUpdated: (next: PublicClientPortal) => void
  onPortalNotice: (message: string) => void
  close: () => void
}) {
  const [mode, setMode] = useState<'idle' | 'accept' | 'other'>('idle')
  const [reviewedRevision, setReviewedRevision] = useState(estimate.revision)
  const [acknowledgedRevision, setAcknowledgedRevision] = useState(estimate.revision)
  const [otherAction, setOtherAction] = useState<'request_changes' | 'decline'>('request_changes')
  const [signerName, setSignerName] = useState('')
  const [note, setNote] = useState('')
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(false)

  // P3-S7 / Slice B S2: Purely derive update alert when revision advances; remains pending until user returns to idle.
  const updatedBanner =
    !busy && mode === 'idle' && estimate.status === 'sent' && estimate.revision !== acknowledgedRevision
      ? 'This estimate was updated. Please review the latest terms before responding.'
      : ''
  const alertMessage = feedback || updatedBanner

  const hydrated = useMemo(() => hydrateEstimate(estimate, logos, today), [estimate, logos, today])
  const expired = estimateDisplayStatus(estimate, today) === 'expired'

  async function submit(action: 'accept' | 'request_changes' | 'decline') {
    if (busy) return
    setBusy(true)
    setFeedback('')
    try {
      const res = await fetch(`/api/portal/${token}/respond`, {
        method: 'POST',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ref: estimate.ref,
          revision: reviewedRevision,
          action,
          signerName: signerName.trim() || undefined,
          note: note.trim() || undefined,
        }),
      })
      const data = (await res.json()) as Partial<PublicClientPortal> & {
        error?: string
        portal?: PublicClientPortal
      }
      if (res.ok && data.client) {
        const nextPortal = data as PublicClientPortal
        const refreshedEst = nextPortal.estimates.find((e) => e.ref === estimate.ref)
        if (refreshedEst) setAcknowledgedRevision(refreshedEst.revision)
        onPortalUpdated(nextPortal)
        setMode('idle')
        setFeedback('')
        return
      }
      if (res.status === 409 && data.portal) {
        const refreshedEst = data.portal.estimates.find((e) => e.ref === estimate.ref)
        if (refreshedEst) {
          setAcknowledgedRevision(refreshedEst.revision)
        } else {
          // P3-S1: Preserve error visibility if the estimate disappeared from the updated portal.
          onPortalNotice(data.error ?? 'This estimate is no longer available.')
        }
        onPortalUpdated(data.portal)
        setMode('idle')
      }
      setFeedback(data.error ?? 'Could not submit your response. Please try again.')
    } catch {
      setFeedback('Could not submit your response. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title={`Estimate ${estimate.number}`} className="portal-doc-dialog" onClose={close}>
      <div className="stack">
        <div className="row between wrap actions">
          <div className="row wrap">
            <EstimateStatusBadge status={estimateDisplayStatus(estimate, today)} />
            <strong>{money(estimate.amountCents, estimate.currency)}</strong>
          </div>
          <div className="row actions wrap">
            <DownloadEstimate estimate={hydrated} today={today} />
          </div>
        </div>
        <PortalEstimateStatusBanner estimate={estimate} today={today} />
        {alertMessage && (
          <p className="warning" role="alert">
            {alertMessage}
          </p>
        )}
        {estimate.status === 'sent' && (
          <section className="panel public-pay-card public-estimate-actions stack">
            {mode === 'idle' && (
              <div className="row between wrap">
                <div>
                  <h2>Respond to this estimate</h2>
                  <p className="small">
                    {expired
                      ? 'This estimate has expired. Request updated terms or decline below.'
                      : 'Accept this estimate to approve the scope and pricing, or request changes.'}
                  </p>
                </div>
                <div className="row actions wrap">
                  <Button
                    className="btn"
                    disabled={busy}
                    onClick={() => {
                      setFeedback('')
                      setReviewedRevision(estimate.revision)
                      setAcknowledgedRevision(estimate.revision)
                      setMode('other')
                    }}
                  >
                    Request changes / Decline
                  </Button>
                  <Button
                    className="btn primary"
                    disabled={busy || expired}
                    onClick={() => {
                      setFeedback('')
                      setReviewedRevision(estimate.revision)
                      setAcknowledgedRevision(estimate.revision)
                      setMode('accept')
                    }}
                  >
                    Accept estimate
                  </Button>
                </div>
              </div>
            )}
            {mode === 'accept' && (
              <form
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault()
                  void submit('accept')
                }}
              >
                <h2>Accept estimate</h2>
                <label>
                  Your name
                  <Input
                    className="field"
                    required
                    maxLength={200}
                    placeholder="Full name"
                    value={signerName}
                    onValueChange={setSignerName}
                  />
                </label>
                <label>
                  Note (optional)
                  <Textarea
                    className="field"
                    rows={2}
                    maxLength={2000}
                    placeholder="PO reference, preferred start date, or comments"
                    value={note}
                    onValueChange={setNote}
                  />
                </label>
                <div className="row actions wrap">
                  <Button type="button" className="btn" disabled={busy} onClick={() => setMode('idle')}>
                    Cancel
                  </Button>
                  <Button type="submit" className="btn primary" disabled={busy || !signerName.trim()}>
                    {busy ? 'Submitting…' : 'Confirm acceptance'}
                  </Button>
                </div>
              </form>
            )}
            {mode === 'other' && (
              <form
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault()
                  void submit(otherAction)
                }}
              >
                <div className="row between wrap">
                  <h2>{otherAction === 'request_changes' ? 'Request changes' : 'Decline estimate'}</h2>
                  <div className="time-switch" role="group" aria-label="Response type">
                    <Button
                      type="button"
                      aria-pressed={otherAction === 'request_changes'}
                      onClick={() => setOtherAction('request_changes')}
                    >
                      Request changes
                    </Button>
                    <Button
                      type="button"
                      aria-pressed={otherAction === 'decline'}
                      onClick={() => setOtherAction('decline')}
                    >
                      Decline
                    </Button>
                  </div>
                </div>
                <label>
                  Your name (optional)
                  <Input
                    className="field"
                    maxLength={200}
                    placeholder="Full name"
                    value={signerName}
                    onValueChange={setSignerName}
                  />
                </label>
                <label>
                  {otherAction === 'request_changes' ? 'What needs to change?' : 'Reason (optional)'}
                  <Textarea
                    className="field"
                    rows={3}
                    required={otherAction === 'request_changes'}
                    maxLength={2000}
                    placeholder={
                      otherAction === 'request_changes'
                        ? 'Describe requested scope, quantity, or timeline updates'
                        : 'Optional note for the sender'
                    }
                    value={note}
                    onValueChange={setNote}
                  />
                </label>
                <div className="row actions wrap">
                  <Button type="button" className="btn" disabled={busy} onClick={() => setMode('idle')}>
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    className={otherAction === 'decline' ? 'btn danger' : 'btn primary'}
                    disabled={busy || (otherAction === 'request_changes' && !note.trim())}
                  >
                    {busy
                      ? 'Submitting…'
                      : otherAction === 'request_changes'
                        ? 'Send change request'
                        : 'Decline estimate'}
                  </Button>
                </div>
              </form>
            )}
          </section>
        )}
        {estimate.status !== 'sent' && estimate.responseSource === 'client' && estimate.responseNote && (
          <section className="panel public-pay-card">
            <h2>Recorded note</h2>
            <p>{estimate.responseNote}</p>
          </section>
        )}
        <EstimateSheet estimate={hydrated} today={today} />
      </div>
    </Modal>
  )
}

function PortalInvoiceModal({
  invoice,
  logos,
  today,
  close,
}: {
  invoice: PublicPortalInvoice
  logos: string[]
  today: string
  close: () => void
}) {
  const hydrated = useMemo(() => hydrateInvoice(invoice, logos, today), [invoice, logos, today])
  const summary = invoicePaymentSummary(hydrated)
  const payHref = safePaymentUrl(invoice.paymentUrl)
  const payHost = payHref ? paymentUrlHost(payHref) : ''
  const showPayButton = !!payHref && summary.state !== 'paid' && summary.balanceDueCents > 0

  return (
    <Modal title={`Invoice ${invoice.number}`} className="portal-doc-dialog" onClose={close}>
      <div className="stack">
        <div className="row between wrap actions">
          <div className="row wrap">
            <StatusBadge status={invoiceDisplayStatus(hydrated, today)} />
            <strong>{money(invoice.amountCents, invoice.currency)}</strong>
          </div>
          <div className="row actions wrap">
            <DownloadInvoice invoice={hydrated} today={today} />
          </div>
        </div>
        {showPayButton && (
          <section className="panel public-pay-action row between wrap">
            <div>
              <div className="small">
                {summary.state === 'partial' ? 'Remaining balance' : 'Amount due'}
                {payHost ? ` · Opens ${payHost}` : ''}
              </div>
              <strong className="pay-action-amount">
                {money(summary.balanceDueCents, invoice.currency)}
              </strong>
            </div>
            <a
              className="btn primary"
              href={payHref}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Pay invoice ${invoice.number}`}
            >
              Pay invoice
              <ExternalLink size={16} aria-hidden />
            </a>
          </section>
        )}
        {invoice.details.trim() && (
          <section className="panel public-pay-card">
            <h2>How to pay</h2>
            <p>{invoice.details}</p>
          </section>
        )}
        <InvoiceSheet invoice={hydrated} today={today} />
      </div>
    </Modal>
  )
}

export function ClientPortal({
  token,
  portal,
  onPortalUpdated,
}: {
  token: string
  portal: PublicClientPortal
  onPortalUpdated: (next: PublicClientPortal) => void
}) {
  const [selectedEstimateRef, setSelectedEstimateRef] = useState<string | null>(null)
  const [selectedInvoiceNumber, setSelectedInvoiceNumber] = useState<string | null>(null)
  const [portalNotice, setPortalNotice] = useState('')
  const [zipBusy, setZipBusy] = useState(false)
  const [zipProgress, setZipProgress] = useState('')
  const [zipMessage, setZipMessage] = useState('')
  const zipAbort = useRef<AbortController | null>(null)

  useEffect(() => {
    return () => {
      zipAbort.current?.abort()
    }
  }, [])

  const hydratedInvoices = useMemo(
    () => portal.invoices.map((inv) => hydrateInvoice(inv, portal.logos, portal.today)),
    [portal.invoices, portal.logos, portal.today],
  )
  const openInvoices = useMemo(
    () => portal.invoices.filter((inv) => invoicePaymentSummary(inv).state !== 'paid'),
    [portal.invoices],
  )
  const paidInvoices = useMemo(
    () => portal.invoices.filter((inv) => invoicePaymentSummary(inv).state === 'paid'),
    [portal.invoices],
  )
  const selectedEstimate = selectedEstimateRef
    ? (portal.estimates.find((e) => e.ref === selectedEstimateRef) ?? null)
    : null
  const selectedInvoice = selectedInvoiceNumber
    ? (portal.invoices.find((inv) => inv.number === selectedInvoiceNumber) ?? null)
    : null

  // Slice B S1: Clear stale selection and surface a notice during render if an open estimate disappears on refresh or 409.
  if (selectedEstimateRef && !selectedEstimate) {
    setSelectedEstimateRef(null)
    if (!portalNotice) setPortalNotice('This estimate is no longer available.')
  }

  const businessLogo =
    portal.business.headerStyle === 'logo' && portal.business.logoIndex !== undefined
      ? (portal.logos[portal.business.logoIndex] ?? '')
      : ''
  const senderLabel = portal.business.name.trim() || portal.business.details.trim().split(/\r?\n/, 1)[0] || ''

  const totalOverdue = portal.summary.currencies.reduce((sum, c) => sum + c.overdueCount, 0)
  const totalOpenInvoices = portal.summary.currencies.reduce((sum, c) => sum + c.openInvoiceCount, 0)
  const totalPaidInvoices = portal.summary.currencies.reduce((sum, c) => sum + c.paidInvoiceCount, 0)
  const openBalances = portal.summary.currencies.filter((c) => c.openBalanceCents > 0)

  async function downloadAllZip() {
    if (zipBusy || hydratedInvoices.length === 0) return
    const controller = new AbortController()
    zipAbort.current = controller
    setZipBusy(true)
    setZipMessage('')
    setZipProgress(`Preparing 0 of ${hydratedInvoices.length}…`)
    try {
      const { bulkInvoicesZip } = await import('../lib/download')
      const result = await bulkInvoicesZip(hydratedInvoices, portal.today, {
        signal: controller.signal,
        onProgress: (done, total) => setZipProgress(`Preparing ${done} of ${total}…`),
      })
      if (result.cancelled) {
        setZipMessage('Download cancelled.')
        return
      }
      if (result.zip) {
        saveFile(zipFilename(portal.client.name), result.zip, 'application/zip')
      }
      if (result.succeeded === 0 && result.failed.length > 0) {
        setZipMessage(`Could not build invoice PDFs: ${result.failed.map((f) => f.label).join(', ')}.`)
      } else if (result.failed.length > 0) {
        setZipMessage(
          `Downloaded ${result.succeeded} invoice PDFs. Could not include: ${result.failed.map((f) => f.label).join(', ')}.`,
        )
      }
    } catch {
      setZipMessage('Could not prepare ZIP download. Please try again.')
    } finally {
      setZipBusy(false)
      setZipProgress('')
      zipAbort.current = null
    }
  }

  return (
    <>
      <header className="public-invoice-bar row wrap no-print">
        <div className="row wrap portal-brand">
          {businessLogo ? (
            <img className="portal-logo" src={businessLogo} alt={senderLabel || 'Business logo'} />
          ) : (
            senderLabel && <strong>{senderLabel}</strong>
          )}
        </div>
        <div className="row actions wrap">
          {portal.invoices.length >= 2 &&
            (zipBusy ? (
              <>
                <span className="small" role="status">
                  {zipProgress}
                </span>
                <Button className="btn" onClick={() => zipAbort.current?.abort()}>
                  <X size={16} aria-hidden />
                  Cancel
                </Button>
              </>
            ) : (
              <Button className="btn" onClick={() => void downloadAllZip()}>
                <Archive size={16} aria-hidden />
                {portal.summary.invoicesTruncated
                  ? 'Download recent PDFs (.zip)'
                  : 'Download all PDFs (.zip)'}
              </Button>
            ))}
        </div>
      </header>
      <main className="main public-portal stack">
        <div className="portal-head">
          <h1>{portal.client.name}</h1>
          {senderLabel && <p className="small">Billing summary from {senderLabel}</p>}
        </div>

        {portalNotice && (
          <p className="warning no-print" role="alert">
            {portalNotice}
          </p>
        )}

        {zipMessage && (
          <p className="summary-box no-print" role="status">
            {zipMessage}
          </p>
        )}

        <dl className="portal-kpis">
          <div className="panel">
            <dt>Open balance</dt>
            <dd>
              {openBalances.length === 0
                ? money(0, portal.client.currency)
                : openBalances.map((c) => money(c.openBalanceCents, c.currency)).join(' · ')}
            </dd>
            <dd className="small">
              {totalOpenInvoices} open {totalOpenInvoices === 1 ? 'invoice' : 'invoices'}
            </dd>
          </div>
          <div className={'panel' + (totalOverdue > 0 ? ' portal-kpi-overdue' : '')}>
            <dt>Overdue</dt>
            <dd>{totalOverdue}</dd>
            <dd className="small">
              {totalOverdue === 0 ? 'All current' : totalOverdue === 1 ? 'Needs attention' : 'Need attention'}
            </dd>
          </div>
          <div className="panel">
            <dt>Open estimates</dt>
            <dd>{portal.summary.openEstimateCount}</dd>
            <dd className="small">
              {portal.summary.openEstimateCount === 1 ? 'Awaiting response' : 'Awaiting responses'}
            </dd>
          </div>
          <div className="panel">
            <dt>Paid invoices</dt>
            <dd>{totalPaidInvoices}</dd>
            <dd className="small">Receipts available</dd>
          </div>
        </dl>

        {portal.estimates.length > 0 && (
          <section className="panel">
            <div className="row between wrap time-heading">
              <h2>Estimates</h2>
              {portal.summary.estimatesTruncated && (
                <span className="small">Showing most recent {portal.estimates.length} estimates</span>
              )}
            </div>
            <div className="portal-list">
              {portal.estimates.map((est) => {
                const display = estimateDisplayStatus(est, portal.today)
                const hydrated = hydrateEstimate(est, portal.logos, portal.today)
                return (
                  <div key={est.ref} className="portal-row">
                    <div className="portal-row-main">
                      <div className="row wrap">
                        <strong>{est.number}</strong>
                        <EstimateStatusBadge status={display} />
                      </div>
                      <div className="small">
                        {est.design.dueDate ? `Valid until ${formatDate(est.design.dueDate)}` : 'Estimate'}
                        {est.design.subtitle ? ` · ${est.design.subtitle}` : ''}
                      </div>
                    </div>
                    <div className="portal-row-amount">
                      <strong>{money(est.amountCents, est.currency)}</strong>
                    </div>
                    <div className="row actions wrap">
                      <Button
                        className={est.status === 'sent' ? 'btn primary' : 'btn'}
                        aria-label={
                          est.status === 'sent'
                            ? `Review & respond to estimate ${est.number}`
                            : `View estimate ${est.number}`
                        }
                        onClick={() => {
                          setPortalNotice('')
                          setSelectedEstimateRef(est.ref)
                        }}
                      >
                        {est.status === 'sent' ? 'Review & respond' : 'View'}
                      </Button>
                      <DownloadEstimate estimate={hydrated} today={portal.today} compact />
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        )}

        <section className="panel">
          <div className="row between wrap time-heading">
            <h2>Open invoices</h2>
            {portal.summary.invoicesTruncated && (
              <span className="small">Showing most recent {portal.invoices.length} invoices</span>
            )}
          </div>
          {openInvoices.length === 0 ? (
            <p className="time-empty small">No open invoices right now.</p>
          ) : (
            <div className="portal-list">
              {openInvoices.map((inv) => {
                const idx = portal.invoices.indexOf(inv)
                const hydrated = hydratedInvoices[idx]
                const display = invoiceDisplayStatus(hydrated, portal.today)
                const summary = invoicePaymentSummary(hydrated)
                const payHref = safePaymentUrl(inv.paymentUrl)
                const payHost = payHref ? paymentUrlHost(payHref) : ''
                const showPay = !!payHref && summary.state !== 'paid' && summary.balanceDueCents > 0
                return (
                  <div key={inv.number} className="portal-row">
                    <div className="portal-row-main">
                      <div className="row wrap">
                        <strong>{inv.number}</strong>
                        <StatusBadge status={display} />
                      </div>
                      <div className="small">
                        Issued {formatDate(inv.design.issueDate || inv.issuedAt)}
                        {inv.design.dueDate ? ` · Due ${formatDate(inv.design.dueDate)}` : ''}
                      </div>
                      {showPay && payHost && (
                        <div className="small">
                          Balance {money(summary.balanceDueCents, inv.currency)} · Opens {payHost}
                        </div>
                      )}
                    </div>
                    <div className="portal-row-amount">
                      <strong>{money(summary.balanceDueCents, inv.currency)}</strong>
                      {summary.state === 'partial' && (
                        <div className="small">of {money(inv.amountCents, inv.currency)}</div>
                      )}
                    </div>
                    <div className="row actions wrap">
                      {showPay && (
                        <a
                          className="btn primary"
                          href={payHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Pay invoice ${inv.number}`}
                        >
                          Pay invoice
                          <ExternalLink size={15} aria-hidden />
                        </a>
                      )}
                      <Button
                        className="btn"
                        aria-label={`View invoice ${inv.number}`}
                        onClick={() => {
                          setPortalNotice('')
                          setSelectedInvoiceNumber(inv.number)
                        }}
                      >
                        <Eye size={15} aria-hidden />
                        View
                      </Button>
                      <DownloadInvoice invoice={hydrated} today={portal.today} compact />
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>

        {paidInvoices.length > 0 && (
          <section className="panel">
            <div className="row between wrap time-heading">
              <h2>Paid invoices</h2>
            </div>
            <div className="portal-list">
              {paidInvoices.map((inv) => {
                const idx = portal.invoices.indexOf(inv)
                const hydrated = hydratedInvoices[idx]
                return (
                  <div key={inv.number} className="portal-row">
                    <div className="portal-row-main">
                      <div className="row wrap">
                        <strong>{inv.number}</strong>
                        <StatusBadge status="paid" />
                      </div>
                      <div className="small">
                        Issued {formatDate(inv.design.issueDate || inv.issuedAt)}
                        {inv.paidAt ? ` · Paid ${formatDate(inv.paidAt)}` : ''}
                      </div>
                    </div>
                    <div className="portal-row-amount">
                      <strong>{money(inv.amountCents, inv.currency)}</strong>
                    </div>
                    <div className="row actions wrap">
                      <Button
                        className="btn"
                        aria-label={`View invoice ${inv.number}`}
                        onClick={() => {
                          setPortalNotice('')
                          setSelectedInvoiceNumber(inv.number)
                        }}
                      >
                        <Eye size={15} aria-hidden />
                        View
                      </Button>
                      <DownloadInvoice invoice={hydrated} today={portal.today} compact />
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        )}
      </main>

      {selectedEstimate && (
        <PortalEstimateModal
          token={token}
          estimate={selectedEstimate}
          logos={portal.logos}
          today={portal.today}
          onPortalUpdated={onPortalUpdated}
          onPortalNotice={setPortalNotice}
          close={() => setSelectedEstimateRef(null)}
        />
      )}
      {selectedInvoice && (
        <PortalInvoiceModal
          invoice={selectedInvoice}
          logos={portal.logos}
          today={portal.today}
          close={() => setSelectedInvoiceNumber(null)}
        />
      )}
    </>
  )
}
