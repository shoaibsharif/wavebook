import { useRef, useState, type ReactNode } from 'react'
import { Link, useBlocker, useNavigate } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { ArrowLeft, ArrowRight, CheckCircle2, LockKeyhole, Mail, Pencil, RotateCcw, Send } from 'lucide-react'
import { estimateLayout } from '../lib/documents/layout'
import { computeInvoiceTotals, estimateDisplayStatus, estimateExpiryNote } from '../lib/invoice'
import type { Estimate, InvoiceDesign } from '../lib/types'
import {
  DocumentSettingsPanel,
  EditableDocumentPaper,
  ESTIMATE_EDITOR_CONFIG,
  LogoUploadButton,
  readEditorLogo,
  useConfirmation,
} from './DocumentPaperEditor'
import { DownloadEstimate, EstimateSheet, EstimateStatusBadge } from './InvoiceSheet'
import { EmailDeliveryHistory, SendDocumentModal } from './SendDocumentModal'
import { CopyLink, useTask } from './shared'
import { useWorkspace } from './Workspace'

function EstimateHeading({ estimate, children }: { estimate: Estimate; children: ReactNode }) {
  const {
    status: { today },
  } = useWorkspace()
  const display = estimateDisplayStatus(estimate, today)
  return (
    <div className="page-head invoice-header">
      <div>
        <div className="row wrap">
          <h1>{estimate.number ? 'Estimate ' + estimate.number : 'Draft estimate'}</h1>
          <EstimateStatusBadge status={display} />
        </div>
        <div className="small">{estimateExpiryNote(estimate, today)}</div>
      </div>
      <div className="row actions wrap">{children}</div>
    </div>
  )
}

function Editor({
  estimate,
  onDirty,
  onDone,
}: {
  estimate: Estimate
  onDirty?: () => void
  onDone?: () => void
}) {
  const {
    run,
    status: { today },
  } = useWorkspace()
  const navigate = useNavigate()
  const { busy, act, error } = useTask()
  const [ask, confirmation] = useConfirmation()
  const [draft, setDraft] = useState<Estimate>()
  const form = useRef<HTMLFormElement>(null)
  const isDraft = estimate.status === 'draft'
  const initial =
    !isDraft && estimate.number && !estimate.design.customNumber
      ? { ...estimate, design: { ...estimate.design, customNumber: estimate.number } }
      : estimate
  const current = draft ?? initial
  const { id, revision, currency, showHours, business, details, design: d } = current
  const { totalCents: amountCents, subtotalCents } = computeInvoiceTotals(d.lineItems, d.discount, d.tax)
  const tooLarge = !Number.isSafeInteger(amountCents) || !Number.isSafeInteger(subtotalCents)
  const lockedExternally = estimate.status === 'accepted' || estimate.convertedInvoiceId !== null
  const staleRevision = !busy && !!draft && estimate.revision !== draft.revision
  const blockedByRemote = lockedExternally || staleRevision
  const live = { ...current, amountCents }
  useBlocker({
    disabled: !draft,
    shouldBlockFn: async () =>
      !(await ask({
        action: 'Leave without saving',
        description: 'Your unsaved estimate changes will be lost.',
      })),
  })
  function update(patch: Partial<Estimate>) {
    onDirty?.()
    setDraft({ ...current, ...patch })
  }
  const design = (patch: Partial<InvoiceDesign>) => update({ design: { ...d, ...patch } })
  const logo = (
    <LogoUploadButton
      hasLogo={!!d.logoDataUrl}
      onFile={(file) => act(async () => design({ logoDataUrl: await readEditorLogo(file) }))}
    />
  )
  const props = { doc: live, update, design, logo }

  async function save() {
    if (!draft) return revision
    await run({
      op: 'editEstimate',
      id,
      expectedRevision: revision,
      currency,
      showHours,
      business,
      details,
      design: d,
    })
    setDraft(undefined)
    if (isDraft) onDone?.()
    return revision + 1
  }

  async function send() {
    if (!form.current?.reportValidity()) return
    const verb = isDraft ? 'Mark as sent' : 'Resend estimate'
    const description = isDraft
      ? 'This will save your changes, assign an estimate number, and mark the estimate as sent.'
      : 'This will save your changes, clear the prior response, and reopen the estimate for client review.'
    if (await ask({ action: verb, description })) {
      await run({ op: 'sendEstimate', id, expectedRevision: await save() })
      onDone?.()
    }
  }

  async function discard() {
    if (
      await ask({
        action: 'Discard draft',
        description: 'This will permanently delete the draft estimate. This cannot be undone.',
      })
    ) {
      await run({ op: 'deleteEstimate', id, expectedRevision: revision })
      await navigate({ to: '/invoices/estimates', ignoreBlocker: true })
    }
  }

  async function cancel() {
    if (
      !draft ||
      (await ask({
        action: 'Discard unsaved changes',
        description: 'Your unsaved estimate changes will be lost.',
      }))
    ) {
      setDraft(undefined)
      onDone?.()
    }
  }

  return (
    <>
      <EstimateHeading estimate={live}>
        <span className="small" role="status">
          {draft ? 'Unsaved changes' : 'Saved'}
        </span>
        {isDraft && !blockedByRemote ? (
          <>
            <Button
              className="btn"
              disabled={busy || !draft || tooLarge}
              onClick={() => {
                if (form.current?.reportValidity()) act(save)
              }}
            >
              Save draft
            </Button>
            <DownloadEstimate
              estimate={live}
              today={today}
              disabled={busy || tooLarge}
              validate={() => form.current?.reportValidity() ?? false}
            />
            <Button className="btn danger" disabled={busy} onClick={() => act(discard)}>
              Discard draft
            </Button>
            <Button className="btn primary" disabled={busy || tooLarge} onClick={() => act(send)}>
              <Send size={16} />
              Mark as sent
            </Button>
          </>
        ) : (
          <>
            <Button className="btn" disabled={busy} onClick={() => act(cancel)}>
              {blockedByRemote ? 'Discard unsaved changes' : 'Cancel'}
            </Button>
            <DownloadEstimate
              estimate={live}
              today={today}
              disabled={busy || tooLarge}
              validate={() => form.current?.reportValidity() ?? false}
            />
            <Button
              className="btn primary"
              disabled={busy || !draft || tooLarge || blockedByRemote}
              onClick={() => {
                if (form.current?.reportValidity())
                  act(async () => {
                    await save()
                    onDone?.()
                  })
              }}
            >
              Save changes
            </Button>
          </>
        )}
      </EstimateHeading>
      {error}
      {blockedByRemote && (
        <p role="alert" className="warning">
          {estimate.convertedInvoiceId !== null
            ? 'This estimate was converted to an invoice while you were editing. Copy any text you need, then discard your unsaved changes.'
            : estimate.status === 'accepted'
              ? 'This estimate was accepted while you were editing. Copy any text you need, then discard your unsaved changes.'
              : 'This estimate was updated while you were editing. Copy any text you need, then discard your unsaved changes to view the latest version.'}
        </p>
      )}
      {tooLarge && (
        <p role="alert" className="warning">
          Estimate amount is too large. Reduce the quantity or rate.
        </p>
      )}
      <form ref={form} onSubmit={(e) => e.preventDefault()}>
        <fieldset disabled={busy} className="invoice-grid">
          <EditableDocumentPaper
            {...props}
            layout={estimateLayout(live, today)}
            config={ESTIMATE_EDITOR_CONFIG}
            today={today}
          />
          <DocumentSettingsPanel {...props} />
        </fieldset>
      </form>
      {confirmation}
    </>
  )
}

function ShareEstimate({ estimate }: { estimate: Estimate }) {
  const { run } = useWorkspace()
  const { act, busy, error } = useTask()
  const [ask, confirmation] = useConfirmation()
  const [token, setToken] = useState<string>()
  const { activeLink, id, status, convertedInvoiceId } = estimate
  const canCreateOrRotate =
    convertedInvoiceId === null && (status === 'draft' || status === 'sent' || status === 'accepted')

  async function share() {
    if (
      activeLink &&
      !(await ask({ action: 'Replace link', description: 'The existing URL will stop working immediately.' }))
    )
      return
    const result = await run({ op: 'estimateLink', id })
    setToken(result.token)
  }

  async function revoke() {
    if (
      await ask({
        action: 'Revoke link',
        description: 'Anyone with this URL will immediately lose access to the estimate.',
      })
    ) {
      await run({ op: 'estimateRevoke', id })
      setToken(undefined)
    }
  }

  return (
    <section className="panel inset stack">
      <h3>Share estimate link</h3>
      {activeLink &&
        (token ? (
          <>
            <p className="small">
              Copy this link now. Anyone with the link can view, download, accept, or request changes without
              signing in.
            </p>
            <CopyLink key={token} url={location.origin + '/e/' + token} />
          </>
        ) : (
          <p className="small">
            {canCreateOrRotate
              ? 'An active share link exists. Replace link to generate a new URL, or revoke access.'
              : 'An active share link exists. You can revoke access.'}
          </p>
        ))}
      {!canCreateOrRotate && !activeLink && (
        <p className="small">
          {convertedInvoiceId
            ? 'This estimate has already been converted to an invoice.'
            : 'Resend the estimate before creating a new share link.'}
        </p>
      )}
      <div className="row actions wrap">
        {canCreateOrRotate && (
          <Button className="btn" disabled={busy} onClick={() => act(share)}>
            {activeLink ? 'Replace link' : 'Create share link'}
          </Button>
        )}
        {activeLink && (
          <Button className="btn danger" disabled={busy} onClick={() => act(revoke)}>
            Revoke link
          </Button>
        )}
      </div>
      {error}
      {confirmation}
    </section>
  )
}

function responseBannerText(estimate: Estimate) {
  const date = estimate.respondedAt?.slice(0, 10)
  const byClient = estimate.responseSource === 'client'
  const who = byClient ? (estimate.responderName ? `by ${estimate.responderName}` : 'by client') : 'by owner'
  if (estimate.status === 'accepted') {
    return `Accepted ${who}${date ? ' on ' + date : ''}.`
  }
  if (estimate.status === 'changes_requested') {
    return `Changes requested ${who}${date ? ' on ' + date : ''}.`
  }
  if (estimate.status === 'declined') {
    return `Declined ${who}${date ? ' on ' + date : ''}.`
  }
  return ''
}

function EstimateDetailView({ estimate, onEdit }: { estimate: Estimate; onEdit: () => void }) {
  const {
    state,
    run,
    status: { today },
  } = useWorkspace()
  const navigate = useNavigate()
  const { busy, act, error } = useTask()
  const [ask, confirmation] = useConfirmation()
  const [sending, setSending] = useState(false)
  const { id, revision, status, convertedInvoiceId } = estimate
  const estimateDeliveries = state.emailDeliveries.filter(
    (d) => d.documentKind === 'estimate' && d.documentId === id,
  )
  const display = estimateDisplayStatus(estimate, today)
  const converted = convertedInvoiceId !== null
  const linkedInvoice = convertedInvoiceId
    ? state.invoices.find((i) => i.id === convertedInvoiceId)
    : undefined
  const canEdit = !converted && status !== 'accepted'
  const canResend = !converted && (status === 'changes_requested' || status === 'declined')
  const canReopen = !converted && status === 'accepted'
  const canConvert = !converted && (status === 'accepted' || status === 'sent')

  async function convert() {
    const description =
      status === 'sent'
        ? 'This will mark the estimate accepted (recorded by you) and create a draft invoice with the same client, line items, discount, and tax.'
        : 'This will create a draft invoice from this accepted estimate with the same client, line items, discount, and tax.'
    if (await ask({ action: 'Convert to invoice', description })) {
      const { id: invoiceId } = await run({
        op: 'convertEstimateToInvoice',
        id,
        expectedRevision: revision,
      })
      await navigate({ to: '/invoices/$invoiceId', params: { invoiceId } })
    }
  }

  async function resend() {
    if (
      await ask({
        action: 'Resend estimate',
        description:
          'This keeps the estimate number and share link, clears the prior response, and reopens it for client review.',
      })
    ) {
      await run({ op: 'sendEstimate', id, expectedRevision: revision })
    }
  }

  async function reopen() {
    if (
      await ask({
        action: 'Reopen estimate',
        description:
          'This clears the recorded acceptance and returns the estimate to Sent so you can revise it.',
      })
    ) {
      await run({ op: 'reopenEstimate', id, expectedRevision: revision })
    }
  }

  async function recordOwnerResponse(nextStatus: 'accepted' | 'declined') {
    const action = nextStatus === 'accepted' ? 'Mark as accepted' : 'Mark as declined'
    const description =
      nextStatus === 'accepted'
        ? 'Records acceptance on your behalf (labeled as recorded by owner, not a client signature).'
        : 'Marks this estimate as declined. You can revise and resend it later.'
    if (await ask({ action, description })) {
      await run({ op: 'recordEstimateResponse', id, expectedRevision: revision, status: nextStatus })
    }
  }

  const responseText = responseBannerText(estimate)

  return (
    <>
      <EstimateHeading estimate={estimate}>
        {canEdit && (
          <Button className="btn" disabled={busy} onClick={onEdit}>
            <Pencil size={16} />
            Edit estimate
          </Button>
        )}
        {!converted && status === 'sent' && (
          <Button className="btn" disabled={busy} onClick={() => setSending(true)}>
            <Mail size={16} />
            Send estimate
          </Button>
        )}
        {canResend && (
          <Button className="btn" disabled={busy} onClick={() => act(resend)}>
            <Send size={16} />
            Resend estimate
          </Button>
        )}
        {canReopen && (
          <Button className="btn" disabled={busy} onClick={() => act(reopen)}>
            <RotateCcw size={16} />
            Reopen
          </Button>
        )}
        <DownloadEstimate estimate={estimate} today={today} />
        {canConvert && (
          <Button className="btn primary" disabled={busy} onClick={() => act(convert)}>
            <ArrowRight size={16} />
            Convert to invoice
          </Button>
        )}
        {convertedInvoiceId && (
          <Link className="btn primary" to="/invoices/$invoiceId" params={{ invoiceId: convertedInvoiceId }}>
            Open invoice {linkedInvoice?.number ?? 'draft'}
          </Link>
        )}
      </EstimateHeading>
      {error}
      <div
        className={
          'invoice-lock ' +
          (display === 'accepted' || display === 'invoiced'
            ? 'paid'
            : display === 'expired' || display === 'declined'
              ? 'overdue'
              : '')
        }
      >
        {converted ? (
          <>
            <LockKeyhole size={16} />
            Converted to an invoice and locked.
            {responseText && <span>{responseText}</span>}
          </>
        ) : status === 'accepted' ? (
          <>
            <CheckCircle2 size={16} />
            {responseText} Ready to convert to a draft invoice.
          </>
        ) : display === 'expired' ? (
          <>
            <Pencil size={16} />
            Expired. Edit the valid-until date to let the client accept.
          </>
        ) : responseText ? (
          <>
            <Pencil size={16} />
            {responseText} You can edit and resend this estimate.
          </>
        ) : (
          <>
            <Pencil size={16} />
            Sent and awaiting client response. Editing updates the version shown on the share link.
          </>
        )}
      </div>
      <div className="invoice-grid">
        <EstimateSheet estimate={estimate} today={today} />
        <aside className="stack">
          <section className="panel inset stack">
            <h3>Status &amp; response</h3>
            <div className="row wrap">
              <EstimateStatusBadge status={display} />
              <span>{estimateExpiryNote(estimate, today)}</span>
            </div>
            {responseText && <p className="small">{responseText}</p>}
            {estimate.responseNote && (
              <div className="summary-box">
                <div className="small" style={{ marginBottom: 4 }}>
                  {estimate.responseSource === 'client' ? 'Client note' : 'Owner note'}
                </div>
                <div style={{ whiteSpace: 'pre-line' }}>{estimate.responseNote}</div>
              </div>
            )}
            <div className="row wrap actions">
              {canConvert && (
                <Button className="btn" disabled={busy} onClick={() => act(convert)}>
                  Convert to invoice
                </Button>
              )}
              {!converted && status === 'sent' && (
                <>
                  <Button
                    className="btn"
                    disabled={busy}
                    onClick={() => act(() => recordOwnerResponse('accepted'))}
                  >
                    Mark accepted
                  </Button>
                  <Button
                    className="btn danger"
                    disabled={busy}
                    onClick={() => act(() => recordOwnerResponse('declined'))}
                  >
                    Mark declined
                  </Button>
                </>
              )}
              {convertedInvoiceId && (
                <Link
                  className="text-link"
                  to="/invoices/$invoiceId"
                  params={{ invoiceId: convertedInvoiceId }}
                >
                  View converted invoice ({linkedInvoice?.number ?? 'Draft'})
                </Link>
              )}
            </div>
          </section>
          <ShareEstimate estimate={estimate} />
          <EmailDeliveryHistory
            deliveries={estimateDeliveries}
            showWhenEmpty={state.capabilities.emailConfigured}
          />
        </aside>
      </div>
      {confirmation}
      {sending && <SendDocumentModal kind="estimate" estimate={estimate} close={() => setSending(false)} />}
    </>
  )
}

export function EstimateEditor({ estimateId }: { estimateId: string }) {
  const { state } = useWorkspace()
  const [editingId, setEditingId] = useState<string>()
  const estimate = state.estimates.find((e) => e.id === estimateId)
  const editing = !!estimate && (estimate.status === 'draft' || editingId === estimate.id)
  return (
    <div className="invoice-editor">
      <Link className="text-link row" to="/invoices/estimates">
        <ArrowLeft size={17} />
        Back to estimates
      </Link>
      {!estimate ? (
        <p className="panel inset">Estimate not found.</p>
      ) : editing ? (
        <Editor
          estimate={estimate}
          onDirty={() => setEditingId(estimate.id)}
          onDone={() => setEditingId(undefined)}
        />
      ) : (
        <EstimateDetailView estimate={estimate} onEdit={() => setEditingId(estimate.id)} />
      )}
    </div>
  )
}
