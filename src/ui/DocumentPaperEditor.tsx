import { useId, useState, type ReactNode } from 'react'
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
import { ArrowDown, ArrowUp, Check, Plus, Trash2, Upload } from 'lucide-react'
import { addDaysIso } from '../lib/date-ranges'
import { invoiceColumns, lineQuantity, type DocumentLayout } from '../lib/documents/layout'
import { ACCENT_SWATCHES, computeLineCents, isLineTaxable, isValidLogoDataUrl, money } from '../lib/invoice'
import type { InvoiceDesign, InvoiceLineItem } from '../lib/types'
import { DateField } from './DateField'
import { Paper, PaperTotals } from './InvoiceSheet'
import { Checkbox } from './shared'
import { SelectField } from './Workspace'

export type ConfirmQuestion = { action: string; description: string }

export function useConfirmation() {
  const [ask] = useState(() => createConfirm<ConfirmQuestion>())
  const dialog = (
    <AlertDialog controller={ask.controller}>
      <AlertDialogContent<ConfirmQuestion> className="wb-dialog">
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

export async function readEditorLogo(file: File) {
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

export function LogoUploadButton({ hasLogo, onFile }: { hasLogo: boolean; onFile: (file: File) => void }) {
  return (
    <label className="btn upload-logo">
      <Upload />
      {hasLogo ? 'Replace logo' : 'Upload logo'}
      <Input
        type="file"
        className="sr-only"
        accept="image/png,image/jpeg"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) onFile(file)
        }}
      />
    </label>
  )
}

export type EditableDocument = {
  business: string
  details: string
  currency: string
  showHours: boolean
  design: InvoiceDesign
}

export type DocumentEditorConfig = {
  ariaLabel: string
  titleAriaLabel: string
  titlePlaceholder: string
  numberLabel: string
  numberPlaceholder: string
  issueDateLabel: string
  dueDateLabel: string
  duePresets?: { label: string; days: number }[]
  billToLabelAriaLabel: string
  billToLabelPlaceholder: string
  billToAriaLabel: string
  detailsLabelAriaLabel: string
  detailsLabelPlaceholder: string
  detailsAriaLabel: string
  detailsPlaceholder: string
  hideRunSpecificDates?: boolean
  recurringTermsSummary?: string
}

export const INVOICE_EDITOR_CONFIG: DocumentEditorConfig = {
  ariaLabel: 'Invoice sheet',
  titleAriaLabel: 'Invoice title',
  titlePlaceholder: 'INVOICE',
  numberLabel: 'Invoice #',
  numberPlaceholder: 'Auto (e.g. INV-0001)',
  issueDateLabel: 'Issue date',
  dueDateLabel: 'Due date',
  duePresets: [
    { label: 'Net 14', days: 14 },
    { label: 'Net 30', days: 30 },
  ],
  billToLabelAriaLabel: 'Bill to label',
  billToLabelPlaceholder: 'Bill to',
  billToAriaLabel: 'Bill to',
  detailsLabelAriaLabel: 'Payment details label',
  detailsLabelPlaceholder: 'Payment details',
  detailsAriaLabel: 'Payment details',
  detailsPlaceholder: 'How to pay',
}

export const ESTIMATE_EDITOR_CONFIG: DocumentEditorConfig = {
  ariaLabel: 'Estimate sheet',
  titleAriaLabel: 'Estimate title',
  titlePlaceholder: 'ESTIMATE',
  numberLabel: 'Estimate #',
  numberPlaceholder: 'Auto (e.g. EST-0001)',
  issueDateLabel: 'Date',
  dueDateLabel: 'Valid until',
  duePresets: [
    { label: '14 days', days: 14 },
    { label: '30 days', days: 30 },
    { label: '60 days', days: 60 },
  ],
  billToLabelAriaLabel: 'Prepared for label',
  billToLabelPlaceholder: 'Prepared for',
  billToAriaLabel: 'Prepared for',
  detailsLabelAriaLabel: 'Scope & terms label',
  detailsLabelPlaceholder: 'Scope & terms',
  detailsAriaLabel: 'Scope & terms',
  detailsPlaceholder: 'Scope, milestones, or validity terms (optional)',
}

export function recurringEditorConfig(termsSummary: string): DocumentEditorConfig {
  return {
    ...INVOICE_EDITOR_CONFIG,
    ariaLabel: 'Recurring invoice template sheet',
    hideRunSpecificDates: true,
    recurringTermsSummary: termsSummary,
  }
}

export type DocumentEditProps = {
  doc: EditableDocument
  update: (patch: Partial<Pick<EditableDocument, 'business' | 'details' | 'currency' | 'showHours'>>) => void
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

function LineEditor({
  doc,
  design,
  onRemoveLine,
}: Pick<DocumentEditProps, 'doc' | 'design'> & { onRemoveLine?: (line: InvoiceLineItem) => void }) {
  const { design: d, showHours, currency } = doc
  const lines = d.lineItems
  const showTaxToggle = d.tax.rate > 0 || lines.some((l) => l.taxable === false)
  function move(index: number, by: number) {
    const next = lines.slice()
    next.splice(index + by, 0, ...next.splice(index, 1))
    design({ lineItems: next })
  }
  function remove(line: InvoiceLineItem) {
    if (onRemoveLine) {
      onRemoveLine(line)
      return
    }
    const next = lines.filter((l) => l !== line)
    design({
      lineItems: next.length
        ? next
        : [{ id: crypto.randomUUID(), title: '', description: '', quantity: 1, unit: '', rateCents: 0 }],
    })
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
            const isExpenseLine = line.kind === 'expense' && !!line.expenseId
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
                  {(showTaxToggle || isExpenseLine) && (
                    <div className="row wrap line-meta">
                      {showTaxToggle && (
                        <label className="choice line-tax-toggle">
                          <Checkbox
                            checked={isLineTaxable(line)}
                            onChange={(checked) => edit({ taxable: checked })}
                          />
                          <span>Taxable</span>
                        </label>
                      )}
                      {isExpenseLine && (
                        <Button
                          className="text-link line-remove-expense"
                          aria-label={'Remove from invoice, line ' + n}
                          onClick={() => remove(line)}
                        >
                          Remove from invoice
                        </Button>
                      )}
                    </div>
                  )}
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
                  {(lines.length > 1 || isExpenseLine) && (
                    <div className="line-actions">
                      {lines.length > 1 && (
                        <>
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
                        </>
                      )}
                      <Button
                        className="icon"
                        aria-label={isExpenseLine ? 'Remove expense line ' + n : 'Remove line ' + n}
                        title={isExpenseLine ? 'Remove from invoice and release expense' : 'Remove line'}
                        onClick={() => remove(line)}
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

export function EditableDocumentPaper({
  doc,
  layout,
  config,
  today,
  update,
  design,
  logo,
  onRemoveLine,
  businessHint,
  billToHint,
  detailsHint,
}: DocumentEditProps & {
  layout: DocumentLayout
  config: DocumentEditorConfig
  today: string
  onRemoveLine?: (line: InvoiceLineItem) => void
  businessHint?: ReactNode
  billToHint?: ReactNode
  detailsHint?: ReactNode
}) {
  const d = doc.design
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
    <Paper invoice={doc} ariaLabel={config.ariaLabel}>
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
            <Input {...field('title', config.titleAriaLabel, config.titlePlaceholder)} />
          </div>
          <Input {...field('subtitle', 'Subtitle', 'Subtitle (optional)')} maxLength={10000} />
          <div className="paper-meta">
            {config.hideRunSpecificDates ? (
              <>
                <div className="paper-meta-static">
                  <span>Invoice #</span>
                  <span>Auto on each run</span>
                </div>
                <div className="paper-meta-static">
                  <span>Issue date</span>
                  <span>Set on run date</span>
                </div>
                <div className="paper-meta-static">
                  <span>Due date</span>
                  <span>{config.recurringTermsSummary ?? 'From schedule terms'}</span>
                </div>
              </>
            ) : (
              <>
                <label>
                  {config.numberLabel}
                  <Input
                    {...field('customNumber', config.numberLabel, config.numberPlaceholder)}
                    maxLength={100}
                  />
                </label>
                <DateField
                  variant="paper"
                  label={config.issueDateLabel}
                  value={d.issueDate}
                  today={today}
                  onChange={(issueDate) => design({ issueDate })}
                />
                <DateField
                  variant="paper"
                  label={config.dueDateLabel}
                  value={d.dueDate}
                  placeholder="Optional"
                  today={today}
                  onChange={(dueDate) => design({ dueDate })}
                />
                {config.duePresets && (
                  <div className="due-presets">
                    {config.duePresets.map(({ label, days }) => (
                      <Button
                        key={label}
                        className="text-link"
                        onClick={() => design({ dueDate: addDaysIso(d.issueDate || today, days) })}
                      >
                        {label}
                      </Button>
                    ))}
                    <Button className="text-link" onClick={() => design({ dueDate: '' })}>
                      Clear
                    </Button>
                  </div>
                )}
              </>
            )}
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
            value={doc.business}
            onValueChange={(business) => update({ business })}
          />
          {businessHint}
        </div>
        <div>
          <div className="paper-label">
            <Input {...field('billToLabel', config.billToLabelAriaLabel, config.billToLabelPlaceholder)} />
          </div>
          <Textarea
            {...field('billTo', config.billToAriaLabel, 'Client name and address')}
            rows={4}
            maxLength={12000}
          />
          {billToHint}
        </div>
        <div className="paper-amount">
          <div className="paper-label">{layout.amountLabel}</div>
          <strong>{layout.amountValue}</strong>
        </div>
      </div>
      <LineEditor doc={doc} design={design} onRemoveLine={onRemoveLine} />
      <PaperTotals layout={layout} label={<Input {...field('totalLabel', 'Total label', 'Total')} />} />
      <section>
        <div className="paper-label">
          <Input {...field('detailsLabel', config.detailsLabelAriaLabel, config.detailsLabelPlaceholder)} />
        </div>
        <Textarea
          className="paper-field"
          aria-label={config.detailsAriaLabel}
          placeholder={config.detailsPlaceholder}
          rows={2}
          maxLength={10000}
          value={doc.details}
          onValueChange={(details) => update({ details })}
        />
        {detailsHint}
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

export function DocumentSettingsPanel({
  doc,
  update,
  design,
  logo,
  save,
  saved,
  extra,
  currencyLocked,
  currencyLockReason,
}: DocumentEditProps & {
  save?: () => void
  saved?: boolean
  extra?: ReactNode
  currencyLocked?: boolean
  currencyLockReason?: string
}) {
  const accentId = useId()
  const { design: d } = doc
  const { discount, tax } = d
  const valid = /^#[0-9a-f]{6}$/i.test(d.accent)
  return (
    <aside className="stack">
      <div className="panel inset stack invoice-settings">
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
          <label className="field-label" htmlFor={accentId}>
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
              id={accentId}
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
            disabled={currencyLocked}
            value={doc.currency}
            onValueChange={(v) => update({ currency: v.toUpperCase() })}
          />
        </label>
        {currencyLocked && currencyLockReason && <p className="small">{currencyLockReason}</p>}
        <label className="choice">
          <Checkbox checked={doc.showHours} onChange={(showHours) => update({ showHours })} /> Show quantity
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
              Discount value {discount.type === 'percent' ? '(%)' : doc.currency}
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
        {save && (
          <>
            <Button className="btn" onClick={save}>
              Save as defaults
            </Button>
            {saved && <span role="status">Saved as billing defaults</span>}
          </>
        )}
      </div>
      {extra}
    </aside>
  )
}
