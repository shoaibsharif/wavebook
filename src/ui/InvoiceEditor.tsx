import { useRef, useState, type ReactNode } from 'react'
import { Link, useBlocker, useNavigate } from '@tanstack/react-router'
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  createConfirm,
} from '@ui-sdk/react/alert-dialog'
import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import { Textarea } from '@ui-sdk/react/textarea'
import {
  ArrowLeft,
  ArrowUp,
  ArrowDown,
  Check,
  Copy,
  LockKeyhole,
  Pencil,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react'
import { addDaysIso } from '../lib/date-ranges'
import { invoiceColumns, invoiceLayout, lineQuantity } from '../lib/documents/layout'
import {
  ACCENT_SWATCHES,
  computeInvoiceTotals,
  computeLineCents,
  invoiceDisplayStatus,
  invoiceDueNote,
  invoicePaymentSummary,
  isValidLogoDataUrl,
  money,
  PAYMENT_METHODS,
  paymentMethodLabel,
} from '../lib/invoice'
import type { Invoice, InvoiceDesign, InvoiceLineItem, InvoicePayment, PaymentMethod } from '../lib/types'
import { Modal } from './Account'
import { DownloadInvoice, InvoiceSheet, Paper, PaperTotals, StatusBadge } from './InvoiceSheet'
import { Checkbox, CopyLink, useTask } from './shared'
import { SelectField, useWorkspace } from './Workspace'

type Question = { action: string; description: string }
function useConfirmation() {
  const [ask] = useState(() => createConfirm<Question>())
  const dialog = (
    <AlertDialog controller={ask.controller}>
      <AlertDialogContent<Question> className="wb-dialog">
        {({ payload }) => (
          <>
            <AlertDialogTitle>{payload?.action}?</AlertDialogTitle>
            <AlertDialogDescription className="mb">{payload?.description}</AlertDialogDescription>
            <div className="row justify-end">
              <AlertDialogClose className="btn">Cancel</AlertDialogClose>
              <AlertDialogClose className="btn primary" value="confirm">
                {payload?.action}
              </AlertDialogClose>
            </div>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  )
  return [ask, dialog] as const
}

type EditProps = {
  invoice: Invoice
  update: (patch: Partial<Pick<Invoice, 'business' | 'details' | 'currency' | 'showHours'>>) => void
  design: (patch: Partial<InvoiceDesign>) => void
  logo: ReactNode
}

function NumberField({
  label,
  value,
  onChange,
  cents = false,
  percent = false,
  inline = false,
}: {
  label: string
  value: number
  onChange: (n: number) => void
  cents?: boolean
  percent?: boolean
  inline?: boolean
}) {
  // Keep the typed decimal (including an empty input) until blur. Only store whole cents.
  const [raw, setRaw] = useState<string>()
  const scale = cents ? 100 : 1
  return (
    <Input
      type="number"
      min={0}
      step={cents ? 0.01 : 'any'}
      max={percent ? 100 : Number.MAX_SAFE_INTEGER / scale}
      className={inline ? 'paper-field' : 'field'}
      aria-label={label}
      value={raw ?? String(value / scale)}
      onValueChange={(text) => {
        setRaw(text)
        const n = Number(text)
        if (Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER / scale)
          onChange(cents ? Math.round(n * 100) : n)
      }}
      onBlur={(e) => {
        if (e.currentTarget.validity.valid) setRaw(undefined)
      }}
    />
  )
}

function LineEditor({ invoice, design }: Pick<EditProps, 'invoice' | 'design'>) {
  const { design: d, showHours, currency } = invoice
  const lines = d.lineItems
  function move(index: number, by: number) {
    const next = lines.slice()
    next.splice(index + by, 0, ...next.splice(index, 1))
    design({ lineItems: next })
  }
  return (
    <>
      <table className="paper-lines editing">
        <thead>
          <tr>
            {invoiceColumns(showHours).map((key) => (
              <th key={key}>
                <Input
                  aria-label={key + ' column label'}
                  className="paper-field"
                  maxLength={200}
                  value={d.columnLabels[key]}
                  onValueChange={(v) => design({ columnLabels: { ...d.columnLabels, [key]: v } })}
                />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.map((line, i) => {
            function edit(patch: Partial<InvoiceLineItem>) {
              design({ lineItems: lines.map((item, j) => (j === i ? { ...item, ...patch } : item)) })
            }
            const n = i + 1
            return (
              <tr key={line.id}>
                <td>
                  <Textarea
                    aria-label={'Line ' + n + ' title'}
                    className="paper-field paper-item-title"
                    value={line.title}
                    rows={1}
                    maxLength={10000}
                    placeholder="Item or note"
                    onValueChange={(title) => edit({ title })}
                  />
                  <Textarea
                    aria-label={'Line ' + n + ' description'}
                    className="paper-field paper-description"
                    value={line.description}
                    rows={1}
                    maxLength={500000}
                    placeholder="Project, service, or details (optional)"
                    onValueChange={(description) => edit({ description })}
                  />
                </td>
                {showHours && (
                  <>
                    <td>
                      <NumberField
                        inline
                        label={'Line ' + n + ' quantity'}
                        value={lineQuantity(line)}
                        onChange={(quantity) =>
                          edit({ quantity, minutes: undefined, amountOverrideCents: undefined })
                        }
                      />
                      {d.showUnit && (
                        <Input
                          aria-label={'Line ' + n + ' unit'}
                          className="paper-field"
                          value={line.unit}
                          maxLength={200}
                          placeholder="Unit"
                          onValueChange={(unit) => edit({ unit })}
                        />
                      )}
                    </td>
                    <td>
                      <NumberField
                        inline
                        cents
                        label={'Line ' + n + ' rate'}
                        value={line.rateCents}
                        onChange={(rateCents) => edit({ rateCents, amountOverrideCents: undefined })}
                      />
                    </td>
                  </>
                )}
                <td>
                  {showHours ? (
                    <strong>{money(computeLineCents(line), currency)}</strong>
                  ) : (
                    <NumberField
                      inline
                      cents
                      label={'Line ' + n + ' amount'}
                      value={computeLineCents(line)}
                      onChange={(rateCents) =>
                        edit({
                          quantity: 1,
                          rateCents,
                          unit: '',
                          minutes: undefined,
                          amountOverrideCents: undefined,
                        })
                      }
                    />
                  )}
                  {lines.length > 1 && (
                    <div className="line-actions">
                      <Button
                        className="icon"
                        aria-label={'Move line ' + n + ' up'}
                        disabled={!i}
                        onClick={() => move(i, -1)}
                      >
                        <ArrowUp />
                      </Button>
                      <Button
                        className="icon"
                        aria-label={'Move line ' + n + ' down'}
                        disabled={n === lines.length}
                        onClick={() => move(i, 1)}
                      >
                        <ArrowDown />
                      </Button>
                      <Button
                        className="icon"
                        aria-label={'Remove line ' + n}
                        onClick={() => design({ lineItems: lines.filter((l) => l !== line) })}
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <Button
        className="text-link add-line"
        onClick={() =>
          design({
            lineItems: [
              ...lines,
              { id: crypto.randomUUID(), title: '', description: '', quantity: 1, unit: '', rateCents: 0 },
            ],
          })
        }
      >
        <Plus size={16} /> Add line item
      </Button>
    </>
  )
}

function EditablePaper({ invoice, design, update, logo }: EditProps) {
  const {
    status: { today },
  } = useWorkspace()
  const d = invoice.design
  const layout = invoiceLayout(invoice, today)
  function field(
    key: { [K in keyof InvoiceDesign]: string extends InvoiceDesign[K] ? K : never }[keyof InvoiceDesign],
    label: string,
    placeholder = label,
  ) {
    return {
      className: 'paper-field',
      'aria-label': label,
      placeholder,
      value: d[key],
      maxLength: 200,
      onValueChange: (v: string) => design({ [key]: v }),
    }
  }
  return (
    <Paper invoice={invoice}>
      <div className="paper-head">
        <div className="paper-brand">
          {d.headerStyle === 'name' && <Input {...field('businessName', 'Business name')} />}
          {d.headerStyle === 'logo' && (
            <>
              {d.logoDataUrl && <img src={d.logoDataUrl} alt="Business logo" />}
              {logo}
            </>
          )}
        </div>
        <div className="paper-heading">
          <div className="paper-title">
            <Input {...field('title', 'Invoice title', 'INVOICE')} />
          </div>
          <Input {...field('subtitle', 'Subtitle', 'Subtitle (optional)')} maxLength={10000} />
          <div className="paper-meta">
            <label>
              Invoice #
              <Input {...field('customNumber', 'Invoice #', 'Auto (e.g. INV-0001)')} maxLength={100} />
            </label>
            <label>
              Issue date
              <Input {...field('issueDate', 'Issue date')} type="date" />
            </label>
            <label>
              Due date
              <Input {...field('dueDate', 'Due date')} type="date" />
            </label>
            <div className="due-presets">
              {[14, 30].map((days) => (
                <Button
                  key={days}
                  className="text-link"
                  onClick={() => design({ dueDate: addDaysIso(d.issueDate || today, days) })}
                >
                  Net {days}
                </Button>
              ))}
              <Button className="text-link" onClick={() => design({ dueDate: '' })}>
                Clear
              </Button>
            </div>
            <label>
              PO #<Input {...field('poNumber', 'PO #', 'Optional')} />
            </label>
          </div>
        </div>
      </div>
      <div className="paper-parties">
        <div>
          <div className="paper-label">
            <Input {...field('fromLabel', 'From label', 'From')} />
          </div>
          <Textarea
            className="paper-field"
            aria-label="Business details"
            rows={4}
            maxLength={10000}
            placeholder="Your address and contact details"
            value={invoice.business}
            onValueChange={(business) => update({ business })}
          />
        </div>
        <div>
          <div className="paper-label">
            <Input {...field('billToLabel', 'Bill to label', 'Bill to')} />
          </div>
          <Textarea {...field('billTo', 'Bill to', 'Client name and address')} rows={4} maxLength={12000} />
        </div>
        <div className="paper-amount">
          <div className="paper-label">{layout.amountLabel}</div>
          <strong>{layout.total}</strong>
        </div>
      </div>
      <LineEditor invoice={invoice} design={design} />
      <PaperTotals layout={layout} label={<Input {...field('totalLabel', 'Total label', 'Total')} />} />
      <section>
        <div className="paper-label">
          <Input {...field('detailsLabel', 'Payment details label', 'Payment details')} />
        </div>
        <Textarea
          className="paper-field"
          aria-label="Payment details"
          placeholder="How to pay"
          rows={2}
          maxLength={10000}
          value={invoice.details}
          onValueChange={(details) => update({ details })}
        />
      </section>
      <section>
        <div className="paper-label">
          <Input {...field('notesLabel', 'Notes label', 'Notes')} />
        </div>
        <Textarea {...field('notes', 'Notes', 'Add a note for your client')} rows={2} maxLength={10000} />
      </section>
      <footer>
        <Input {...field('footer', 'Footer', 'Footer (optional)')} maxLength={10000} />
      </footer>
    </Paper>
  )
}

function SettingsPanel({
  invoice,
  update,
  design,
  logo,
  save,
  saved,
}: EditProps & { save: () => void; saved: boolean }) {
  const { design: d } = invoice
  const { discount, tax } = d
  const valid = /^#[0-9a-f]{6}$/i.test(d.accent)
  return (
    <aside className="panel inset stack invoice-settings">
      <h2>Customize</h2>
      <SelectField
        label="Template"
        options={{ plain: 'Plain', modern: 'Modern', classic: 'Classic' }}
        value={d.template}
        onChange={(template) => design({ template })}
      />
      <SelectField
        label="Top-left header"
        options={{ plain: 'Plain (none)', name: 'Business name', logo: 'Logo' }}
        value={d.headerStyle}
        onChange={(headerStyle) => design({ headerStyle })}
      />
      {d.headerStyle === 'logo' && (
        <div className="stack">
          {logo}
          {d.logoDataUrl && (
            <Button className="btn danger" onClick={() => design({ logoDataUrl: '' })}>
              Remove logo
            </Button>
          )}
        </div>
      )}
      <SelectField
        label="Font"
        options={{ sans: 'Sans', serif: 'Serif', mono: 'Mono' }}
        value={d.font}
        onChange={(font) => design({ font })}
      />
      <div>
        <label className="field-label" htmlFor="invoice-accent">
          Accent color
        </label>
        <div className="row swatches accent-controls">
          {ACCENT_SWATCHES.map((color) => (
            <Button
              key={color}
              className="swatch"
              aria-pressed={color === d.accent.toLowerCase()}
              aria-label={'Use ' + color}
              style={{ background: color }}
              onClick={() => design({ accent: color })}
            >
              {color === d.accent.toLowerCase() && <Check size={16} />}
            </Button>
          ))}
        </div>
        <div className="row accent-controls">
          <input
            type="color"
            aria-label="Custom accent color"
            value={valid ? d.accent : ACCENT_SWATCHES[0]}
            onChange={(e) => design({ accent: e.target.value })}
          />
          <Input
            id="invoice-accent"
            className="field"
            value={d.accent}
            onValueChange={(accent) => design({ accent })}
            maxLength={7}
            required
            pattern="#[0-9a-fA-F]{6}"
            aria-invalid={!valid}
          />
        </div>
        {!valid && <p className="small">Use six hex digits, like #1e293b.</p>}
      </div>
      <h3>Display &amp; currency</h3>
      <label>
        Currency
        <Input
          className="field"
          required
          pattern="[A-Z]{3}"
          maxLength={3}
          value={invoice.currency}
          onValueChange={(v) => update({ currency: v.toUpperCase() })}
        />
      </label>
      <label className="choice">
        <Checkbox checked={invoice.showHours} onChange={(showHours) => update({ showHours })} /> Show quantity
        and rate columns
      </label>
      <label className="choice">
        <Checkbox checked={d.showUnit} onChange={(showUnit) => design({ showUnit })} /> Show unit labels
      </label>
      <h3>Discount</h3>
      <SelectField
        label="Discount type"
        value={discount.type}
        options={{ none: 'None', percent: 'Percent %', fixed: 'Fixed amount' }}
        onChange={(type) => design({ discount: { ...discount, type, value: 0 } })}
      />
      {discount.type !== 'none' && (
        <>
          <label>
            Discount value {discount.type === 'percent' ? '(%)' : invoice.currency}
            <NumberField
              key={discount.type}
              label="Discount value"
              cents={discount.type === 'fixed'}
              percent={discount.type === 'percent'}
              value={discount.value}
              onChange={(value) => design({ discount: { ...discount, value } })}
            />
          </label>
          <label>
            Discount label
            <Input
              className="field"
              maxLength={200}
              value={discount.label}
              onValueChange={(label) => design({ discount: { ...discount, label } })}
            />
          </label>
        </>
      )}
      <h3>Tax</h3>
      <label>
        Tax label
        <Input
          className="field"
          maxLength={200}
          value={tax.label}
          onValueChange={(label) => design({ tax: { ...tax, label } })}
        />
      </label>
      <label>
        Tax rate (%)
        <NumberField
          label="Tax rate (%)"
          value={tax.rate}
          percent
          onChange={(rate) => design({ tax: { ...tax, rate } })}
        />
      </label>
      <label>
        Tax number
        <Input
          className="field"
          maxLength={200}
          value={tax.taxNumber}
          placeholder="Optional"
          onValueChange={(taxNumber) => design({ tax: { ...tax, taxNumber } })}
        />
      </label>
      <Button className="btn" onClick={save}>
        Save as defaults
      </Button>
      {saved && <span role="status">Saved as billing defaults</span>}
    </aside>
  )
}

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

async function logoUrl(file: File) {
  if (!file.size || file.size > 262144) throw Error('Choose a PNG or JPEG up to 256 KB.')
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(Error('Could not read the logo.'))
    reader.readAsDataURL(file)
  })
  if (!isValidLogoDataUrl(url) || !/^data:image\/(png;base64,iVBORw0KGgo|jpeg;base64,\/9j\/)/.test(url))
    throw Error('Choose a valid PNG or JPEG logo.')
  const img = new Image()
  img.src = url
  await img.decode()
  return url
}

export function deletePrompt(invoice: Invoice): Question {
  if (invoice.status === 'draft') {
    return {
      action: 'Discard draft',
      description: 'This will delete the draft and release any billed time entries. This cannot be undone.',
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
      description: `${lead} Deleting ${label} permanently removes it, ${paymentsClause}revokes any active share link, and releases any billed time entries. This cannot be undone.`,
    }
  }
  return {
    action: 'Delete invoice',
    description: `This will permanently delete ${label} and release any billed time entries. This cannot be undone.`,
  }
}

function Editor({ invoice, onDone }: { invoice: Invoice; onDone?: () => void }) {
  const {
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
  const logo = (
    <label className="btn upload-logo">
      <Upload />
      {d.logoDataUrl ? 'Replace logo' : 'Upload logo'}
      <Input
        type="file"
        className="sr-only"
        accept="image/png,image/jpeg"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) act(async () => design({ logoDataUrl: await logoUrl(file) }))
        }}
      />
    </label>
  )
  const props = { invoice: live, update, design, logo }
  async function save() {
    if (!draft) return revision
    await run({
      op: 'editDraft',
      id,
      expectedRevision: revision,
      currency,
      showHours,
      business,
      details,
      design: d,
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
          <EditablePaper {...props} />
          <SettingsPanel {...props} save={() => act(defaults)} saved={saved} />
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

function Issued({ invoice, onEdit }: { invoice: Invoice; onEdit: () => void }) {
  const {
    run,
    status: { today },
  } = useWorkspace()
  const navigate = useNavigate()
  const { busy, act, error } = useTask()
  const [ask, confirmation] = useConfirmation()
  const [payment, setPayment] = useState(false)
  const { id, revision, sentAt, entryIds, payments, currency } = invoice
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
        </aside>
      </div>
      {confirmation}
      {payment && <RecordPaymentModal invoice={invoice} close={() => setPayment(false)} />}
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
