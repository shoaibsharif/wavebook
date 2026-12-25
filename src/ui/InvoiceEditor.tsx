import { useRef, useState, type ReactNode } from 'react'
import { Link, useBlocker, useNavigate } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import { ArrowLeft, BellOff, BellRing, Copy, LockKeyhole, Pencil, Send, Trash2 } from 'lucide-react'
import { invoiceLayout } from '../lib/documents/layout'
import {
  computeInvoiceTotals,
  invoiceDisplayStatus,
  invoiceDueNote,
  invoicePaymentSummary,
  money,
  PAYMENT_METHODS,
  paymentMethodLabel,
  paymentUrlHost,
  resolveInvoicePaymentUrl,
} from '../lib/invoice'
import type {
  Invoice,
  InvoiceDesign,
  InvoiceLineItem,
  InvoicePayment,
  PaymentLinkMode,
  PaymentMethod,
} from '../lib/types'
import { Modal } from './Account'
import {
  DocumentSettingsPanel,
  EditableDocumentPaper,
  INVOICE_EDITOR_CONFIG,
  LogoUploadButton,
  readEditorLogo,
  useConfirmation,
  type ConfirmQuestion,
} from './DocumentPaperEditor'
import { DownloadInvoice, InvoiceSheet, StatusBadge } from './InvoiceSheet'
import { EmailDeliveryHistory, SendDocumentModal } from './SendDocumentModal'
import { CopyLink, useTask } from './shared'
import { SelectField, useWorkspace } from './Workspace'

function InvoiceHeading({ invoice, children }: { invoice: Invoice; children: ReactNode }) {
  const {
    status: { today },
  } = useWorkspace()
  const summary = invoicePaymentSummary(invoice)
  const due = invoiceDueNote(invoice, today)
  const subtitle =
    summary.state === 'paid'
      ? 'Paid ' + summary.paidAt!.slice(0, 10)
      : summary.state === 'partial'
        ? [
            money(summary.paidTotalCents, invoice.currency) + ' paid',
            money(summary.balanceDueCents, invoice.currency) + ' due',
            due,
          ]
            .filter(Boolean)
            .join(' · ')
        : due
  return (
    <div className="page-head invoice-header">
      <div>
        <div className="row wrap">
          <h1>{invoice.number ? 'Invoice ' + invoice.number : 'Draft invoice'}</h1>
          <StatusBadge status={invoiceDisplayStatus(invoice, today)} />
        </div>
        <div className="small">{subtitle}</div>
      </div>
      <div className="row actions wrap">{children}</div>
    </div>
  )
}

export function deletePrompt(invoice: Invoice): ConfirmQuestion {
  const releaseTarget =
    invoice.expenseIds.length > 0 ? 'billed time entries and expenses' : 'billed time entries'
  if (invoice.status === 'draft') {
    return {
      action: 'Discard draft',
      description: `This will delete the draft and release any ${releaseTarget}. This cannot be undone.`,
    }
  }
  const label = invoice.number ? `invoice ${invoice.number}` : 'this invoice'
  const hasPayments = invoice.payments.length > 0
  if (hasPayments || invoice.sentAt) {
    const lead = invoice.paidAt
      ? 'This invoice has already been marked paid.'
      : hasPayments
        ? 'This invoice has recorded payments.'
        : 'This invoice has already been marked sent.'
    const paymentsClause = hasPayments ? 'removes any recorded payments, ' : ''
    return {
      action: 'Delete invoice',
      description: `${lead} Deleting ${label} permanently removes it, ${paymentsClause}revokes any active share link, and releases any ${releaseTarget}. This cannot be undone.`,
    }
  }
  return {
    action: 'Delete invoice',
    description: `This will permanently delete ${label} and release any ${releaseTarget}. This cannot be undone.`,
  }
}

const paymentLinkModes: Record<PaymentLinkMode, string> = {
  inherit: 'Use Settings default',
  none: 'None (hide Pay button)',
  custom: 'Custom https:// link',
}

function Editor({ invoice, onDone }: { invoice: Invoice; onDone?: () => void }) {
  const {
    state,
    run,
    status: { today },
  } = useWorkspace()
  const navigate = useNavigate()
  const { busy, act, error } = useTask()
  const [ask, confirmation] = useConfirmation()
  const [draft, setDraft] = useState<Invoice>()
  const [saved, setSaved] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const isDraft = invoice.status === 'draft'
  const initial =
    !isDraft && invoice.number && !invoice.design.customNumber
      ? { ...invoice, design: { ...invoice.design, customNumber: invoice.number } }
      : invoice
  // Keep the revision captured on first edit, even if another session updates this invoice.
  const current = draft ?? initial
  const { id, revision, currency, showHours, business, details, design: d } = current
  const { totalCents: amountCents, subtotalCents } = computeInvoiceTotals(d.lineItems, d.discount, d.tax)
  const tooLarge = !Number.isSafeInteger(amountCents) || !Number.isSafeInteger(subtotalCents)
  const live = { ...current, amountCents, paidTotalCents: 0, balanceDueCents: amountCents, payments: [] }
  useBlocker({
    disabled: !draft,
    shouldBlockFn: async () =>
      !(await ask({
        action: 'Leave without saving',
        description: 'Your unsaved invoice changes will be lost.',
      })),
  })
  function update(patch: Partial<Invoice>) {
    setDraft({ ...current, ...patch })
    setSaved(false)
  }
  const design = (patch: Partial<InvoiceDesign>) => update({ design: { ...d, ...patch } })
  const hasClaims = current.entryIds.length > 0 || current.expenseIds.length > 0
  function removeLine(line: InvoiceLineItem) {
    const remaining = d.lineItems.filter((l) => l !== line)
    const nextLines = remaining.length
      ? remaining
      : [{ id: crypto.randomUUID(), title: '', description: '', quantity: 1, unit: '', rateCents: 0 }]
    const nextExpenseIds =
      line.kind === 'expense' && line.expenseId
        ? current.expenseIds.filter((expId) => expId !== line.expenseId)
        : current.expenseIds
    update({ design: { ...d, lineItems: nextLines }, expenseIds: nextExpenseIds })
  }
  const logo = (
    <LogoUploadButton
      hasLogo={!!d.logoDataUrl}
      onFile={(file) => act(async () => design({ logoDataUrl: await readEditorLogo(file) }))}
    />
  )
  const props = { doc: live, update, design, logo }
  async function save() {
    if (!draft) return revision
    const expenseIdsChanged =
      current.expenseIds.length !== invoice.expenseIds.length ||
      current.expenseIds.some((expId, idx) => expId !== invoice.expenseIds[idx])
    await run({
      op: 'editDraft',
      id,
      expectedRevision: revision,
      currency,
      showHours,
      business,
      details,
      design: d,
      paymentLinkMode: current.paymentLinkMode,
      paymentUrl: current.paymentLinkMode === 'custom' ? current.paymentUrl.trim() : '',
      ...(expenseIdsChanged ? { expenseIds: current.expenseIds } : {}),
    })
    setDraft(undefined)
    return revision + 1
  }
  async function issue() {
    if (!form.current?.reportValidity()) return
    if (
      await ask({
        action: 'Issue invoice',
        description:
          'This will save your changes and assign an invoice number. You can still edit or delete it until it is sent or paid.',
      })
    ) {
      await run({ op: 'issueInvoice', id, expectedRevision: await save() })
    }
  }
  async function discard() {
    if (await ask(deletePrompt(invoice))) {
      await run({ op: 'discardInvoice', id, expectedRevision: revision })
      await navigate({ to: '/invoices', ignoreBlocker: true })
    }
  }
  async function duplicate() {
    if (draft && !form.current?.reportValidity()) return
    if (draft) await save()
    const { id: copyId } = await run({ op: 'duplicateInvoice', id })
    await navigate({ to: '/invoices/$invoiceId', params: { invoiceId: copyId }, ignoreBlocker: true })
  }
  async function cancel() {
    if (
      !draft ||
      (await ask({
        action: 'Discard unsaved changes',
        description: 'Your unsaved invoice changes will be lost.',
      }))
    ) {
      setDraft(undefined)
      onDone?.()
    }
  }
  async function defaults() {
    if (!form.current?.reportValidity()) return
    await run({
      op: 'updateBilling',
      billing: {
        businessName: d.businessName,
        businessDetails: business,
        headerStyle: d.headerStyle,
        logoDataUrl: d.logoDataUrl,
        defaultDetails: details,
        defaultNotes: d.notes,
        defaultFooter: d.footer,
        defaultTemplate: d.template,
        defaultFont: d.font,
        defaultAccent: d.accent,
        defaultTaxLabel: d.tax.label,
        defaultTaxRate: d.tax.rate,
        defaultTaxNumber: d.tax.taxNumber,
      },
    })
    setSaved(true)
  }
  return (
    <>
      <InvoiceHeading invoice={live}>
        <span className="small" role="status">
          {draft ? 'Unsaved changes' : 'Saved'}
        </span>
        {isDraft ? (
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
            <Button className="btn" disabled={busy || tooLarge} onClick={() => act(duplicate)}>
              <Copy size={16} />
              Duplicate
            </Button>
            <DownloadInvoice
              invoice={live}
              today={today}
              disabled={busy || tooLarge}
              validate={() => form.current?.reportValidity() ?? false}
            />
            <Button className="btn danger" disabled={busy} onClick={() => act(discard)}>
              Discard draft
            </Button>
            <Button className="btn primary" disabled={busy || tooLarge} onClick={() => act(issue)}>
              Issue invoice
            </Button>
          </>
        ) : (
          <>
            <Button className="btn" disabled={busy} onClick={() => act(cancel)}>
              Cancel
            </Button>
            <DownloadInvoice
              invoice={live}
              today={today}
              disabled={busy || tooLarge}
              validate={() => form.current?.reportValidity() ?? false}
            />
            <Button className="btn danger" disabled={busy} onClick={() => act(discard)}>
              Delete invoice
            </Button>
            <Button
              className="btn primary"
              disabled={busy || !draft || tooLarge}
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
      </InvoiceHeading>
      {error}
      {tooLarge && (
        <p role="alert" className="warning">
          Invoice amount is too large. Reduce the quantity or rate.
        </p>
      )}
      <form ref={form} onSubmit={(e) => e.preventDefault()}>
        <fieldset disabled={busy} className="invoice-grid">
          <EditableDocumentPaper
            {...props}
            layout={invoiceLayout(live, today)}
            config={INVOICE_EDITOR_CONFIG}
            today={today}
            onRemoveLine={removeLine}
          />
          <DocumentSettingsPanel
            {...props}
            save={() => act(defaults)}
            saved={saved}
            currencyLocked={hasClaims}
            currencyLockReason="Currency is locked while billed time or expenses are attached."
            extra={
              <section className="panel inset stack">
                <h3>Payment link</h3>
                <SelectField<PaymentLinkMode>
                  label="Pay invoice button"
                  options={paymentLinkModes}
                  value={current.paymentLinkMode}
                  onChange={(paymentLinkMode) =>
                    update({
                      paymentLinkMode,
                      paymentUrl: paymentLinkMode === 'custom' ? current.paymentUrl : '',
                    })
                  }
                />
                {current.paymentLinkMode === 'inherit' && (
                  <p className="small">
                    {state.billing.defaultPaymentUrl
                      ? `Uses Settings default (${paymentUrlHost(state.billing.defaultPaymentUrl) || 'https'}).`
                      : 'No default payment link set in Settings. The Pay invoice button stays hidden.'}
                  </p>
                )}
                {current.paymentLinkMode === 'custom' && (
                  <label>
                    Custom payment URL
                    <Input
                      className="field"
                      type="url"
                      required
                      maxLength={2048}
                      placeholder="https://buy.stripe.com/..."
                      value={current.paymentUrl}
                      onValueChange={(paymentUrl) => update({ paymentUrl })}
                    />
                  </label>
                )}
              </section>
            }
          />
        </fieldset>
      </form>
      {confirmation}
    </>
  )
}

const methodOptions: Record<PaymentMethod | '', string> = {
  '': 'Not specified',
  ...PAYMENT_METHODS,
}

function parsePaymentAmountError(raw: string, invoice: Invoice) {
  const trimmed = raw.trim()
  const cleaned = /^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(trimmed) ? trimmed.replaceAll(',', '') : trimmed
  if (!cleaned || !/^(?:\d+|\d*\.\d{1,2})$/.test(cleaned)) {
    return { cents: NaN, message: 'Enter a valid amount with up to two decimal places.' }
  }
  const cents = Math.round(Number(cleaned) * 100)
  if (!Number.isSafeInteger(cents)) {
    return { cents: NaN, message: 'Enter a valid amount with up to two decimal places.' }
  }
  if (invoice.amountCents === 0) {
    return cents === 0
      ? { cents: 0, message: '' }
      : { cents, message: 'Enter 0.00 to record payment on a zero-balance invoice.' }
  }
  if (cents <= 0) return { cents, message: 'Enter an amount greater than zero.' }
  if (cents > invoice.balanceDueCents) {
    return {
      cents,
      message: `Amount cannot exceed the remaining balance of ${money(invoice.balanceDueCents, invoice.currency)}.`,
    }
  }
  return { cents, message: '' }
}

function RecordPaymentModal({ invoice, close }: { invoice: Invoice; close: () => void }) {
  const {
    run,
    status: { today },
  } = useWorkspace()
  const [amount, setAmount] = useState((invoice.balanceDueCents / 100).toFixed(2))
  const [touched, setTouched] = useState(false)
  const [paidAt, setPaidAt] = useState(today)
  const [method, setMethod] = useState<PaymentMethod | ''>('')
  const [note, setNote] = useState('')
  const { busy, act, error } = useTask()
  const { cents, message: amountError } = parsePaymentAmountError(amount, invoice)
  const showError = touched && !!amountError
  const hintId = 'record-payment-amount-hint'
  const errorId = 'record-payment-amount-error'
  return (
    <Modal title="Record payment" onClose={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          setTouched(true)
          if (amountError) return
          act(async () => {
            await run({
              op: 'recordPayment',
              invoiceId: invoice.id,
              expectedRevision: invoice.revision,
              amountCents: cents,
              paidAt,
              method,
              note: note.trim(),
            })
            close()
          })
        }}
      >
        <label>
          Amount ({invoice.currency})
          <Input
            className="field"
            inputMode="decimal"
            required
            aria-invalid={showError || undefined}
            aria-describedby={showError ? `${hintId} ${errorId}` : hintId}
            value={amount}
            onValueChange={setAmount}
            onBlur={() => setTouched(true)}
          />
        </label>
        <p id={hintId} className="small">
          Remaining balance: {money(invoice.balanceDueCents, invoice.currency)}.
          {invoice.amountCents > 0 ? ' Enter a smaller amount for a partial payment or deposit.' : ''}
        </p>
        {showError && (
          <p id={errorId} className="warning" role="alert">
            {amountError}
          </p>
        )}
        <label>
          Payment date
          <Input className="field" type="date" required value={paidAt} onValueChange={setPaidAt} />
        </label>
        <SelectField label="Method" value={method} options={methodOptions} onChange={setMethod} />
        <label>
          Payment note
          <Input
            className="field"
            maxLength={10000}
            placeholder="ACH transfer, check #, deposit…"
            value={note}
            onValueChange={setNote}
          />
        </label>
        <p className="small">Optional. Only you can see this note.</p>
        {error}
        <div className="row between">
          <Button type="button" className="btn" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" className="btn primary" disabled={busy || showError}>
            Record payment
          </Button>
        </div>
      </form>
    </Modal>
  )
}

function ShareInvoice({ invoice }: { invoice: Invoice }) {
  const { run } = useWorkspace()
  const { act, busy, error } = useTask()
  const [ask, confirmation] = useConfirmation()
  const [token, setToken] = useState<string>()
  const { activeLink, id } = invoice
  async function share() {
    if (
      activeLink &&
      !(await ask({ action: 'Replace link', description: 'The existing URL will stop working immediately.' }))
    )
      return
    const result = await run({ op: 'invoiceLink', id })
    setToken(result.token)
  }
  async function revoke() {
    if (
      await ask({
        action: 'Revoke link',
        description: 'Anyone with this URL will immediately lose access to the invoice.',
      })
    ) {
      await run({ op: 'invoiceRevoke', id })
      setToken(undefined)
    }
  }
  return (
    <section className="panel inset stack">
      <h3>Share invoice link</h3>
      {activeLink &&
        (token ? (
          <>
            <p className="small">
              Copy this link now. Anyone with the link can view and download this invoice without signing in.
            </p>
            <CopyLink key={token} url={location.origin + '/i/' + token} />
          </>
        ) : (
          <p className="small">
            An active share link exists. Replace link to generate a new URL, or revoke access.
          </p>
        ))}
      <div className="row actions wrap">
        <Button className="btn" disabled={busy} onClick={() => act(share)}>
          {activeLink ? 'Replace link' : 'Create share link'}
        </Button>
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

function PaymentLinkCard({ invoice }: { invoice: Invoice }) {
  const { state, run } = useWorkspace()
  const { act, busy, error } = useTask()
  const [editing, setEditing] = useState(false)
  const [mode, setMode] = useState<PaymentLinkMode>(invoice.paymentLinkMode)
  const [url, setUrl] = useState(invoice.paymentUrl)
  const currentEffectiveUrl = resolveInvoicePaymentUrl(invoice, state.billing)
  const previewEffectiveUrl = resolveInvoicePaymentUrl(
    { ...invoice, paymentLinkMode: mode, paymentUrl: mode === 'custom' ? url : '' },
    state.billing,
  )
  return (
    <section className="panel inset stack">
      <h3>Payment link</h3>
      <p className="small">
        {currentEffectiveUrl
          ? `Unpaid view shows Pay invoice (${paymentUrlHost(currentEffectiveUrl)}).`
          : 'Pay invoice button is hidden for this invoice.'}
      </p>
      <div>
        <Button
          className="btn"
          onClick={() => {
            setMode(invoice.paymentLinkMode)
            setUrl(invoice.paymentUrl)
            setEditing(true)
          }}
        >
          Edit payment link
        </Button>
      </div>
      {editing && (
        <Modal title="Invoice payment link" onClose={() => setEditing(false)}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              act(async () => {
                await run({
                  op: 'setInvoicePaymentLink',
                  id: invoice.id,
                  paymentLinkMode: mode,
                  paymentUrl: mode === 'custom' ? url.trim() : '',
                })
                setEditing(false)
              })
            }}
          >
            <SelectField<PaymentLinkMode>
              label="Pay invoice button"
              options={paymentLinkModes}
              value={mode}
              onChange={(next) => {
                setMode(next)
                if (next !== 'custom') setUrl('')
              }}
            />
            {mode === 'custom' && (
              <label>
                Custom payment URL
                <Input
                  className="field"
                  type="url"
                  required
                  maxLength={2048}
                  placeholder="https://buy.stripe.com/..."
                  value={url}
                  onValueChange={setUrl}
                />
              </label>
            )}
            <p className="small">
              {previewEffectiveUrl
                ? `Unpaid view will show Pay invoice (${paymentUrlHost(previewEffectiveUrl)}).`
                : 'Pay invoice button will stay hidden.'}
            </p>
            {error}
            <div className="row between">
              <Button type="button" className="btn" onClick={() => setEditing(false)}>
                Cancel
              </Button>
              <Button type="submit" className="btn primary" disabled={busy}>
                Save payment link
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  )
}

function Issued({ invoice, onEdit }: { invoice: Invoice; onEdit: () => void }) {
  const {
    state,
    run,
    status: { today },
  } = useWorkspace()
  const navigate = useNavigate()
  const { busy, act, error } = useTask()
  const [ask, confirmation] = useConfirmation()
  const [payment, setPayment] = useState(false)
  const [sending, setSending] = useState(false)
  const { id, revision, sentAt, entryIds, expenseIds, payments, currency } = invoice
  const invoiceDeliveries = state.emailDeliveries.filter(
    (d) => d.documentKind === 'invoice' && d.documentId === id,
  )
  const summary = invoicePaymentSummary(invoice)
  const isPaid = summary.state === 'paid'
  const isPartial = summary.state === 'partial'
  const canEdit = !sentAt && payments.length === 0
  const status = invoiceDisplayStatus(invoice, today)
  const dueNote = invoiceDueNote(invoice, today)
  const lockDetail = isPaid
    ? 'Paid ' + summary.paidAt!.slice(0, 10)
    : isPartial
      ? `${money(summary.paidTotalCents, currency)} paid · ${money(summary.balanceDueCents, currency)} due`
      : dueNote
  async function reversePayment(entry: InvoicePayment) {
    const label = `${money(entry.amountCents, currency)} on ${entry.paidAt.slice(0, 10)}`
    if (
      await ask({
        action: 'Remove payment',
        description: `This will remove the payment of ${label} and update the invoice balance.`,
      })
    ) {
      await run({ op: 'deletePayment', id: entry.id, invoiceId: id })
    }
  }
  async function remove() {
    if (await ask(deletePrompt(invoice))) {
      await run({ op: 'discardInvoice', id, expectedRevision: revision })
      await navigate({ to: '/invoices' })
    }
  }
  async function duplicate() {
    const { id: copyId } = await run({ op: 'duplicateInvoice', id })
    await navigate({ to: '/invoices/$invoiceId', params: { invoiceId: copyId } })
  }
  const actions = !isPaid && (
    <>
      <Button className="btn" disabled={busy} onClick={() => setSending(true)}>
        <Send size={16} />
        Send invoice
      </Button>
      {!sentAt && (
        <Button className="btn" disabled={busy} onClick={() => act(() => run({ op: 'markSent', id }))}>
          Mark as sent
        </Button>
      )}
      <Button className="btn primary" disabled={busy} onClick={() => setPayment(true)}>
        Record payment
      </Button>
    </>
  )
  return (
    <>
      <InvoiceHeading invoice={invoice}>
        {canEdit && (
          <Button className="btn" disabled={busy} onClick={onEdit}>
            <Pencil size={16} />
            Edit invoice
          </Button>
        )}
        <Button className="btn" disabled={busy} onClick={() => act(duplicate)}>
          <Copy size={16} />
          Duplicate
        </Button>
        <DownloadInvoice invoice={invoice} today={today} />
        <Button className="btn danger" disabled={busy} onClick={() => act(remove)}>
          Delete invoice
        </Button>
        {actions}
      </InvoiceHeading>
      {error}
      <div className={'invoice-lock ' + status}>
        {canEdit ? (
          <>
            <Pencil size={16} />
            Not sent yet. You can edit this invoice until it is sent or paid.
          </>
        ) : (
          <>
            <LockKeyhole size={16} />
            {isPaid
              ? 'Paid and locked. Sent and paid invoices cannot be edited.'
              : sentAt
                ? 'Sent and locked. Only unsent invoices without payments can be edited.'
                : 'Payments recorded and locked. Remove payments to edit this invoice.'}
          </>
        )}
        {(status === 'overdue' || isPaid || isPartial) && <strong>{lockDetail}</strong>}
      </div>
      <div className="invoice-grid">
        <InvoiceSheet invoice={invoice} today={today} />
        <aside className="stack">
          <section className="panel inset stack">
            <h3>Status &amp; payment</h3>
            <div className="row wrap">
              <StatusBadge status={status} />
              <span>{isPaid ? 'Paid ' + summary.paidAt!.slice(0, 10) : dueNote}</span>
            </div>
            {payments.length > 0 && (
              <div className="payment-ledger stack">
                <div className="payment-ledger-summary">
                  <div className="row between">
                    <span className="small">Paid</span>
                    <strong>{money(summary.paidTotalCents, currency)}</strong>
                  </div>
                  {summary.balanceDueCents > 0 && (
                    <div className="row between">
                      <span className="small">Balance due</span>
                      <strong>{money(summary.balanceDueCents, currency)}</strong>
                    </div>
                  )}
                </div>
                {payments.map((entry) => {
                  const meta = [entry.paidAt.slice(0, 10), paymentMethodLabel(entry.method)]
                    .filter(Boolean)
                    .join(' · ')
                  return (
                    <div key={entry.id} className="payment-ledger-row">
                      <div>
                        <strong>{money(entry.amountCents, currency)}</strong>
                        <div className="small">{meta}</div>
                        {entry.note && <div className="small">{entry.note}</div>}
                      </div>
                      <Button
                        className="icon invoice-delete"
                        disabled={busy}
                        aria-label={`Remove payment of ${money(entry.amountCents, currency)} on ${entry.paidAt.slice(0, 10)}`}
                        title="Remove payment"
                        onClick={() => act(() => reversePayment(entry))}
                      >
                        <Trash2 size={15} />
                      </Button>
                    </div>
                  )
                })}
              </div>
            )}
            {actions && <div className="row wrap actions">{actions}</div>}
          </section>
          <ShareInvoice invoice={invoice} />
          {!isPaid && (
            <PaymentLinkCard
              key={invoice.id + ':' + invoice.paymentLinkMode + ':' + invoice.paymentUrl}
              invoice={invoice}
            />
          )}
          {!isPaid && state.capabilities.emailConfigured && state.billing.reminders.enabled && (
            <section className="panel inset stack">
              <h3>Overdue reminders</h3>
              <p className="small">
                {invoice.remindersPaused
                  ? 'Automatic overdue reminders are paused for this invoice.'
                  : 'Automatic overdue reminders follow your Settings schedule once this invoice is sent.'}
              </p>
              <div>
                <Button
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    act(() =>
                      run({
                        op: 'setInvoiceRemindersPaused',
                        id,
                        paused: !invoice.remindersPaused,
                      }),
                    )
                  }
                >
                  {invoice.remindersPaused ? (
                    <>
                      <BellRing size={16} aria-hidden />
                      Resume reminders
                    </>
                  ) : (
                    <>
                      <BellOff size={16} aria-hidden />
                      Pause reminders
                    </>
                  )}
                </Button>
              </div>
            </section>
          )}
          <EmailDeliveryHistory
            deliveries={invoiceDeliveries}
            showWhenEmpty={state.capabilities.emailConfigured}
          />
          {entryIds.length > 0 && (
            <section className="panel inset stack">
              <h3>Billed time</h3>
              <p className="small">
                {entryIds.length} time {entryIds.length === 1 ? 'entry' : 'entries'} locked to this invoice.
              </p>
              <Link className="text-link" to="/time-tracking" search={{ view: 'all', status: 'billed' }}>
                View billed time
              </Link>
            </section>
          )}
          {expenseIds.length > 0 && (
            <section className="panel inset stack">
              <h3>Billed expenses</h3>
              <p className="small">
                {expenseIds.length} {expenseIds.length === 1 ? 'expense' : 'expenses'} locked to this invoice.
              </p>
              <Link
                className="text-link"
                to="/expenses"
                search={{ status: 'billed', ...(invoice.clientId ? { clientId: invoice.clientId } : {}) }}
              >
                View billed expenses
              </Link>
            </section>
          )}
        </aside>
      </div>
      {confirmation}
      {payment && <RecordPaymentModal invoice={invoice} close={() => setPayment(false)} />}
      {sending && <SendDocumentModal kind="invoice" invoice={invoice} close={() => setSending(false)} />}
    </>
  )
}

export function InvoiceEditor({ invoiceId }: { invoiceId: string }) {
  const { state } = useWorkspace()
  const [editingId, setEditingId] = useState<string>()
  const invoice = state.invoices.find((i) => i.id === invoiceId)
  const canEdit =
    !!invoice && (invoice.status === 'draft' || (!invoice.sentAt && invoice.payments.length === 0))
  const editing = !!invoice && (invoice.status === 'draft' || (canEdit && editingId === invoice.id))
  return (
    <div className="invoice-editor">
      <Link className="text-link row" to="/invoices">
        <ArrowLeft size={17} />
        Back to invoices
      </Link>
      {!invoice ? (
        <p className="panel inset">Invoice not found.</p>
      ) : editing ? (
        <Editor invoice={invoice} onDone={() => setEditingId(undefined)} />
      ) : (
        <Issued invoice={invoice} onEdit={() => setEditingId(invoice.id)} />
      )}
    </div>
  )
}
