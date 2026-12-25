import { useState } from 'react'
import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import { Textarea } from '@ui-sdk/react/textarea'
import { Check, Pipette, Plus, Upload } from 'lucide-react'
import { formatMileageRateDecimal, parseMileageRateMills } from '../lib/expense'
import { ACCENT_SWATCHES, isValidLogoDataUrl, money, type BillingProfile } from '../lib/invoice'
import type { Service } from '../lib/types'
import { ArchiveButton, Checkbox, RateField, useArchiveFilter, useTask } from './shared'
import { Modal } from './Account'
import { SelectField, useWorkspace } from './Workspace'

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/

async function readLogo(file: File) {
  const invalid = 'Choose a valid PNG or JPEG image.'
  const tooLarge = 'Logo is too large. Choose a PNG or JPEG smaller than 256 KB.'
  if (!file.size || (file.type !== 'image/png' && file.type !== 'image/jpeg')) throw Error(invalid)
  if (file.size > (350_000 * 3) / 4) throw Error(tooLarge)
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(Error('Could not read the logo. Try another file.'))
    reader.readAsDataURL(file)
  })
  if (!isValidLogoDataUrl(url)) throw Error(tooLarge)
  // Browsers can decode a renamed GIF or WebP even when its file type says PNG.
  const signature = file.type === 'image/png' ? 'iVBORw0KGgo' : '/9j/'
  if (!url.startsWith('data:' + file.type + ';base64,' + signature)) throw Error(invalid)
  const image = new Image()
  image.src = url
  try {
    await image.decode()
  } catch {
    throw Error(invalid)
  }
  return url
}

function AccentField({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  const valid = HEX_COLOR_RE.test(value)
  return (
    <div>
      <label htmlFor="accent" className="field-label">
        Accent color
      </label>
      <div className="row accent-controls">
        <div className="row swatches">
          {ACCENT_SWATCHES.map((color) => (
            <Button
              type="button"
              key={color}
              className="swatch"
              style={{ backgroundColor: color }}
              aria-label={'Use ' + color}
              aria-pressed={color === value.toLowerCase()}
              onClick={() => onChange(color)}
            >
              {color === value.toLowerCase() && <Check size={16} />}
            </Button>
          ))}
          <label className="swatch picker">
            <Pipette size={16} />
            <input
              type="color"
              aria-label="Custom accent color"
              value={valid ? value : ACCENT_SWATCHES[0]}
              onChange={(e) => onChange(e.target.value)}
            />
          </label>
        </div>
        <Input
          id="accent"
          className="field"
          value={value}
          onValueChange={onChange}
          required
          pattern={HEX_COLOR_RE.source}
          aria-invalid={!valid}
        />
      </div>
      {!valid && (
        <p className="small" role="alert">
          Use a six-digit hex color, like #1e293b.
        </p>
      )}
    </div>
  )
}

function formatSendHour(hour: number) {
  const suffix = hour >= 12 ? 'PM' : 'AM'
  const h12 = hour % 12 === 0 ? 12 : hour % 12
  return `${h12}:00 ${suffix}`
}

const sendHourOptions: Record<string, string> = Object.fromEntries(
  Array.from({ length: 24 }, (_, h) => [String(h), formatSendHour(h)]),
)

function parseReminderDays(raw: string): number[] | null {
  const parts = raw
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
  if (parts.length < 1 || parts.length > 3) return null
  const nums: number[] = []
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null
    const n = Number(part)
    if (!Number.isInteger(n) || n < 1 || n > 90) return null
    nums.push(n)
  }
  const unique = [...new Set(nums)].sort((a, b) => a - b)
  if (unique.length !== nums.length) return null
  return unique
}

function billingFields({
  defaultHourlyRateCents,
  defaultTaxRate,
  defaultPaymentTermsDays,
  defaultEstimateValidDays,
  defaultMileageRateMills,
  reminders,
  ...rest
}: BillingProfile) {
  return {
    ...rest,
    hourlyRate: String(defaultHourlyRateCents / 100),
    taxRate: String(defaultTaxRate),
    terms: String(defaultPaymentTermsDays),
    estimateValidDays: String(defaultEstimateValidDays),
    mileageRate: defaultMileageRateMills == null ? '' : formatMileageRateDecimal(defaultMileageRateMills),
    remindersEnabled: reminders.enabled,
    reminderDaysText: reminders.daysAfterDue.join(', '),
    reminderSendHour: String(reminders.sendHourLocal),
  }
}

export function BillingSettings() {
  const {
    state,
    run,
    status: { timezone },
  } = useWorkspace()
  const { act, busy, error } = useTask()
  const [draft, setDraft] = useState<ReturnType<typeof billingFields>>()
  const [saved, setSaved] = useState(false)
  const [logoError, setLogoError] = useState('')
  const [reading, setReading] = useState(false)
  const values = draft ?? billingFields(state.billing)
  const { emailConfigured, envEmailFrom, emailHealth } = state.capabilities
  function change(fields: Partial<typeof values>) {
    setSaved(false)
    setDraft((current) => ({ ...(current ?? values), ...fields }))
  }
  function field(
    key: Exclude<
      keyof typeof values,
      | 'weekStart'
      | 'headerStyle'
      | 'defaultFont'
      | 'defaultTemplate'
      | 'defaultMileageUnit'
      | 'remindersEnabled'
      | 'reminderSendHour'
    >,
  ) {
    return {
      className: 'field',
      value: values[key],
      onValueChange: (value: string) => change({ [key]: value }),
    }
  }
  async function upload(file: File) {
    setReading(true)
    setLogoError('')
    setSaved(false)
    try {
      change({ logoDataUrl: await readLogo(file) })
    } catch (err) {
      setLogoError(err instanceof Error ? err.message : 'Unable to upload logo.')
    } finally {
      setReading(false)
    }
  }
  async function save() {
    const {
      hourlyRate,
      terms,
      estimateValidDays,
      taxRate,
      mileageRate,
      remindersEnabled,
      reminderDaysText,
      reminderSendHour,
      ...rest
    } = values
    let defaultMileageRateMills: number | null = null
    if (mileageRate.trim()) {
      defaultMileageRateMills = parseMileageRateMills(mileageRate)
      if (defaultMileageRateMills === null) {
        throw Error('Enter a positive mileage rate with up to 3 decimal places, or leave it blank.')
      }
    }
    let remindersPayload: { enabled: boolean; daysAfterDue: number[]; sendHourLocal: number } | undefined
    if (emailConfigured) {
      const parsedDays = parseReminderDays(reminderDaysText)
      if (remindersEnabled && !parsedDays) {
        throw Error('Enter 1 to 3 unique reminder day offsets between 1 and 90, separated by commas.')
      }
      remindersPayload = {
        enabled: remindersEnabled,
        daysAfterDue: parsedDays ?? state.billing.reminders.daysAfterDue,
        sendHourLocal: Number(reminderSendHour),
      }
    }
    await run({
      op: 'updateBilling',
      billing: {
        ...rest,
        businessName: values.businessName.trim(),
        defaultCurrency: values.defaultCurrency.toUpperCase(),
        defaultHourlyRateCents: Math.round(Number(hourlyRate) * 100),
        defaultPaymentTermsDays: Number(terms),
        defaultEstimateValidDays: Number(estimateValidDays),
        defaultTaxRate: Number(taxRate),
        defaultMileageRateMills,
        defaultPaymentUrl: values.defaultPaymentUrl.trim(),
        ...(emailConfigured
          ? {
              emailFrom: values.emailFrom.trim(),
              emailReplyTo: values.emailReplyTo.trim(),
              reminders: remindersPayload,
            }
          : {}),
      },
    })
    setDraft(undefined)
    setLogoError('')
    setSaved(true)
  }
  return (
    <section className="panel inset">
      <h2>Billing &amp; invoice defaults</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          setSaved(false)
          act(save)
        }}
      >
        <fieldset disabled={busy} className="billing-form stack">
          <div className="billing-grid business-fields">
            <div className="stack">
              <label>
                Business name
                <Input {...field('businessName')} maxLength={200} />
              </label>
              <label>
                Business details
                <Textarea
                  {...field('businessDetails')}
                  rows={3}
                  maxLength={10000}
                  placeholder="Address, email, phone and tax ID"
                />
              </label>
            </div>
            <div className="stack">
              <div>
                <span className="field-label">Business logo</span>
                <div className="row wrap logo-controls">
                  {values.logoDataUrl && <img src={values.logoDataUrl} alt="Business logo preview" />}
                  <label className="btn">
                    <Upload />
                    {values.logoDataUrl ? 'Replace logo' : 'Upload logo'}
                    <Input
                      className="sr-only"
                      type="file"
                      accept="image/png,image/jpeg"
                      disabled={reading}
                      onChange={(e) => {
                        const file = e.target.files?.[0]
                        e.target.value = ''
                        if (file) void upload(file)
                      }}
                    />
                  </label>
                  {values.logoDataUrl && (
                    <Button
                      className="btn danger"
                      type="button"
                      disabled={reading}
                      onClick={() => {
                        setLogoError('')
                        change({ logoDataUrl: '' })
                      }}
                    >
                      Remove logo
                    </Button>
                  )}
                </div>
                <p className="small mt-2">PNG or JPEG, up to 256 KB.</p>
                {logoError && (
                  <p className="warning mt-2" role="alert">
                    {logoError}
                  </p>
                )}
              </div>
              <SelectField
                label="Default invoice top-left header"
                value={values.headerStyle}
                options={{ plain: 'Plain (none)', name: 'Business name', logo: 'Logo' }}
                onChange={(headerStyle) => change({ headerStyle })}
              />
            </div>
          </div>
          <div className="billing-grid default-fields">
            <label>
              Invoice prefix
              <Input {...field('invoicePrefix')} maxLength={50} placeholder="INV-" />
            </label>
            <label>
              Estimate prefix
              <Input {...field('estimatePrefix')} maxLength={50} placeholder="EST-" />
            </label>
            <label>
              Default currency
              <Input {...field('defaultCurrency')} pattern="[A-Za-z]{3}" maxLength={3} required />
            </label>
            <label>
              Default hourly rate
              <Input {...field('hourlyRate')} type="number" min="0" step="0.01" max="10000000" />
            </label>
            <label>
              Default payment terms (days)
              <Input {...field('terms')} type="number" min="0" max="3650" step="1" required />
            </label>
            <label>
              Default estimate validity (days)
              <Input {...field('estimateValidDays')} type="number" min="0" max="3650" step="1" required />
            </label>
            <SelectField
              label="Week starts on"
              value={values.weekStart === 1 ? '1' : '0'}
              options={{ 0: 'Sunday', 1: 'Monday' }}
              onChange={(day) => change({ weekStart: day === '1' ? 1 : 0 })}
            />
          </div>
          <div className="billing-section">
            <h3>Invoice appearance</h3>
            <div className="billing-grid appearance-fields">
              <SelectField
                label="Template"
                options={{ plain: 'Plain', modern: 'Modern', classic: 'Classic' }}
                value={values.defaultTemplate}
                onChange={(defaultTemplate) => change({ defaultTemplate })}
              />
              <SelectField
                label="Font"
                options={{ sans: 'Sans', serif: 'Serif', mono: 'Mono' }}
                value={values.defaultFont}
                onChange={(defaultFont) => change({ defaultFont })}
              />
              <AccentField
                value={values.defaultAccent}
                onChange={(defaultAccent) => change({ defaultAccent })}
              />
            </div>
          </div>
          <div className="billing-section">
            <h3>Expenses &amp; mileage</h3>
            <div className="billing-grid">
              <SelectField
                label="Default mileage unit"
                options={{ mi: 'Miles (mi)', km: 'Kilometers (km)' }}
                value={values.defaultMileageUnit}
                onChange={(defaultMileageUnit) => change({ defaultMileageUnit, mileageRate: '' })}
              />
              <label>
                Default mileage rate ({values.defaultCurrency || 'USD'}/{values.defaultMileageUnit})
                <Input {...field('mileageRate')} inputMode="decimal" placeholder="Optional (e.g. 0.500)" />
              </label>
            </div>
            <p className="small mt-2">
              Optional. Enter up to three decimal places per {values.defaultMileageUnit}, or leave blank to
              enter a rate per trip.
            </p>
          </div>
          <div className="billing-section">
            <h3>Default tax</h3>
            <div className="billing-grid tax-fields">
              <label>
                Tax label
                <Input {...field('defaultTaxLabel')} maxLength={200} placeholder="Sales Tax" />
              </label>
              <label>
                Tax rate (%)
                <Input {...field('taxRate')} type="number" min="0" max="100" step="any" />
              </label>
              <label>
                Tax number
                <Input {...field('defaultTaxNumber')} maxLength={200} placeholder="Optional" />
              </label>
            </div>
          </div>
          <div className="billing-section">
            <h3>Default copy</h3>
            <div className="billing-grid">
              <label>
                Default payment details
                <Textarea {...field('defaultDetails')} rows={2} maxLength={10000} />
              </label>
              <label>
                Default notes
                <Textarea {...field('defaultNotes')} rows={2} maxLength={10000} />
              </label>
            </div>
          </div>
          <div className="billing-section">
            <h3>Online payment link</h3>
            <label>
              Default payment link (optional)
              <Input
                {...field('defaultPaymentUrl')}
                type="url"
                maxLength={2048}
                placeholder="https://buy.stripe.com/..."
              />
            </label>
            <p className="small mt-2">
              Optional https:// payment link (Stripe Payment Link, Wise, PayPal.me). Renders one Pay invoice
              button on unpaid shared invoices and client portals. Hidden when blank.
            </p>
          </div>
          <div className="billing-section stack">
            <h3>Email delivery &amp; reminders</h3>
            {!emailConfigured ? (
              <p className="small">
                Direct email sending and gentle overdue reminders are off. Add an optional RESEND_API_KEY
                secret in Cloudflare Worker settings to unlock them.
              </p>
            ) : (
              <>
                {emailHealth.configError && (
                  <p className="warning" role="alert">
                    Email provider error ({emailHealth.configError.at.slice(0, 16).replace('T', ' ')} UTC):{' '}
                    {emailHealth.configError.message} Save updated email settings below to resume reminders.
                  </p>
                )}
                <div className="billing-grid">
                  <label>
                    From email
                    <Input
                      {...field('emailFrom')}
                      type="email"
                      maxLength={254}
                      placeholder={envEmailFrom || 'billing@yourdomain.com'}
                    />
                  </label>
                  <label>
                    Reply-to email (optional)
                    <Input
                      {...field('emailReplyTo')}
                      type="email"
                      maxLength={254}
                      placeholder="you@yourdomain.com"
                    />
                  </label>
                </div>
                {envEmailFrom && (
                  <p className="small">Leave From email blank to use WAVEBOOK_EMAIL_FROM ({envEmailFrom}).</p>
                )}
                <label className="choice">
                  <Checkbox
                    checked={values.remindersEnabled}
                    onChange={(remindersEnabled) => change({ remindersEnabled })}
                  />
                  Send gentle overdue invoice reminders automatically
                </label>
                {values.remindersEnabled && (
                  <>
                    <div className="billing-grid">
                      <label>
                        Days after due date (up to 3, max 90)
                        <Input {...field('reminderDaysText')} placeholder="7, 14, 30" maxLength={40} />
                      </label>
                      <SelectField
                        label={`Send hour (${timezone})`}
                        options={sendHourOptions}
                        value={values.reminderSendHour}
                        onChange={(reminderSendHour) => change({ reminderSendHour })}
                      />
                    </div>
                    <p className="small">
                      {state.billing.reminders.enabled && state.billing.reminders.activeFrom
                        ? `Active for reminder dates on or after ${state.billing.reminders.activeFrom}. Older overdue invoices are skipped.`
                        : 'Only reminder dates falling on or after today will send so older invoices are never emailed.'}
                    </p>
                  </>
                )}
              </>
            )}
          </div>
          <label>
            Default PDF footer
            <Input {...field('defaultFooter')} maxLength={10000} />
          </label>
          {error}
          <div className="row wrap">
            <Button type="submit" disabled={busy || reading} className="btn primary">
              Save billing defaults
            </Button>
            {saved && <span role="status">Billing defaults saved.</span>}
          </div>
        </fieldset>
      </form>
    </section>
  )
}

export function Services() {
  const { state, run } = useWorkspace()
  const { visible, toggle } = useArchiveFilter(state.services)
  const [editor, setEditor] = useState<Service | 'new'>()
  return (
    <section className="panel inset stack">
      <div className="row between wrap">
        <h2>Services</h2>
        <div className="row wrap">
          {toggle}
          <Button className="btn" onClick={() => setEditor('new')}>
            <Plus /> Add service
          </Button>
        </div>
      </div>
      <div>
        {visible.length === 0 && (
          <p className="small">
            {state.services.length
              ? 'No active services.'
              : 'Add a service to set its hourly rate and billing preference.'}
          </p>
        )}
        {visible.map((service) => (
          <div className="list" key={service.id}>
            <div className="row wrap">
              <strong>{service.name}</strong>
              <span>
                {service.rateCents
                  ? money(service.rateCents, state.billing.defaultCurrency) + '/hr'
                  : 'Default rate'}
              </span>
              <span className="badge">{service.billable ? 'Billable' : 'Non-billable'}</span>
              {service.archived && <span className="badge archived">Archived</span>}
            </div>
            <div className="row wrap actions">
              <Button className="btn" onClick={() => setEditor(service)}>
                Edit
              </Button>
              <ArchiveButton
                archived={service.archived}
                onChange={(archived) => run({ op: 'editService', id: service.id, archived })}
              />
            </div>
          </div>
        ))}
      </div>
      {editor && (
        <ServiceEditor service={editor === 'new' ? undefined : editor} close={() => setEditor(undefined)} />
      )}
    </section>
  )
}

function ServiceEditor({ service, close }: { service?: Service; close: () => void }) {
  const { run } = useWorkspace()
  const { act, busy, error } = useTask()
  const [billable, setBillable] = useState(service?.billable ?? true)
  return (
    <Modal initialFocus="input[name=name]" title={service ? 'Edit service' : 'Add service'} onClose={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          const data = new FormData(e.currentTarget)
          const fields = {
            name: String(data.get('name')).trim(),
            rateCents: Math.round(Number(data.get('rate')) * 100),
            billable,
          }
          act(async () => {
            await run(
              service ? { op: 'editService', id: service.id, ...fields } : { op: 'addService', ...fields },
            )
            close()
          })
        }}
      >
        <label>
          Service name
          <Input name="name" className="field" required maxLength={200} defaultValue={service?.name} />
        </label>
        <RateField label="Hourly rate" cents={service?.rateCents} />
        <p className="small">Leave blank or enter 0 to use the project, client or business rate.</p>
        <label className="choice">
          <Checkbox checked={billable} onChange={setBillable} /> Billable by default
        </label>
        {error}
        <Button type="submit" className="btn primary" disabled={busy}>
          {service ? 'Save service' : 'Add service'}
        </Button>
      </form>
    </Modal>
  )
}
