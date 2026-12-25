import { useRef, useState } from 'react'
import { Link, useBlocker, useNavigate } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import { ArrowLeft, Pause, Play, Zap } from 'lucide-react'
import { invoiceLayout } from '../lib/documents/layout'
import { computeInvoiceTotals } from '../lib/invoice'
import { applyPauseToRecurringDraft, CADENCE_LABELS, RECURRING_MODE_LABELS } from '../lib/recurring'
import type {
  Invoice,
  InvoiceDesign,
  RecurringCadence,
  RecurringEndCondition,
  RecurringMode,
  RecurringPaymentTerms,
  RecurringSchedule,
} from '../lib/types'
import {
  DocumentSettingsPanel,
  EditableDocumentPaper,
  LogoUploadButton,
  readEditorLogo,
  recurringEditorConfig,
  useConfirmation,
} from './DocumentPaperEditor'
import { isRecurringCompleted, recurringDisplayStatus, ResumeStaleModal } from './RecurringPage'
import { useTask } from './shared'
import { dateLabel } from './time/DayView'
import { SelectField, useWorkspace } from './Workspace'

const BASE_TERMS_OPTIONS: Record<string, string> = {
  default: 'Client / billing default',
  '0': 'Due on receipt',
  '7': 'Net 7',
  '14': 'Net 14',
  '30': 'Net 30',
  '60': 'Net 60',
  none: 'No due date',
}

function termsToKey(terms: RecurringPaymentTerms): string {
  if (terms.type === 'default') return 'default'
  if (terms.type === 'none') return 'none'
  return String(terms.days)
}

function termsOptionsFor(
  savedTerms: RecurringPaymentTerms,
  draftTerms: RecurringPaymentTerms,
): Record<string, string> {
  let options = BASE_TERMS_OPTIONS
  for (const terms of [savedTerms, draftTerms]) {
    if (terms.type !== 'days') continue
    const key = String(terms.days)
    if (!Object.hasOwn(options, key)) {
      options = { ...options, [key]: `Net ${terms.days}` }
    }
  }
  return options
}

function keyToTerms(key: string): RecurringPaymentTerms {
  if (key === 'default') return { type: 'default' }
  if (key === 'none') return { type: 'none' }
  return { type: 'days', days: Number(key) }
}

function termsSummaryLabel(terms: RecurringPaymentTerms, fallbackDays: number) {
  if (terms.type === 'none') return 'No due date'
  const days = terms.type === 'days' ? terms.days : fallbackDays
  return days === 0 ? 'Due on receipt (from run)' : `Net ${days} (from run)`
}

const dateStyle = { month: 'short', day: 'numeric', year: 'numeric' } as const

function Editor({ schedule }: { schedule: RecurringSchedule }) {
  const {
    state,
    run,
    status: { today },
  } = useWorkspace()
  const navigate = useNavigate()
  const { busy, act, error } = useTask()
  const [ask, confirmation] = useConfirmation()
  const [draft, setDraft] = useState<RecurringSchedule>()
  const [maxRunsRaw, setMaxRunsRaw] = useState<string>()
  const [resumingStale, setResumingStale] = useState(false)
  const form = useRef<HTMLFormElement>(null)

  const current = draft ?? schedule
  const client = current.clientId ? (state.clients.find((c) => c.id === current.clientId) ?? null) : null
  const billing = state.billing
  const liveBillTo = client
    ? [client.name, client.billingAddress, client.email].filter(Boolean).join('\n')
    : current.template.billTo
  const resolvedBusinessName = current.businessNameOverride ?? billing.businessName
  const resolvedBusiness = current.businessOverride ?? billing.businessDetails
  const resolvedDetails = current.detailsOverride ?? billing.defaultDetails
  const resolvedBillTo = current.billToOverride ?? liveBillTo
  const businessCustom = current.businessOverride !== null || current.businessNameOverride !== null

  const fullDesign: InvoiceDesign = {
    ...current.template,
    businessName: resolvedBusinessName,
    billTo: resolvedBillTo,
    customNumber: '',
    issueDate: '',
    dueDate: '',
  }
  const { totalCents: amountCents, subtotalCents } = computeInvoiceTotals(
    fullDesign.lineItems,
    fullDesign.discount,
    fullDesign.tax,
  )
  const tooLarge = !Number.isSafeInteger(amountCents) || !Number.isSafeInteger(subtotalCents)
  const previewInvoice: Invoice = {
    id: current.id,
    revision: current.revision,
    clientId: current.clientId,
    client: current.client,
    status: 'draft',
    activeLink: false,
    paymentLinkMode: 'inherit',
    paymentUrl: '',
    remindersPaused: false,
    currency: current.currency,
    showHours: current.showHours,
    business: resolvedBusiness,
    details: resolvedDetails,
    design: fullDesign,
    amountCents,
    paidTotalCents: 0,
    balanceDueCents: amountCents,
    payments: [],
    entryIds: [],
    expenseIds: [],
  }

  useBlocker({
    disabled: !draft,
    shouldBlockFn: async () =>
      !(await ask({
        action: 'Leave without saving',
        description: 'Your unsaved recurring schedule changes will be lost.',
      })),
  })

  function patchSchedule(patch: Partial<RecurringSchedule>) {
    setDraft({ ...current, ...patch })
  }

  function updateDoc(
    patch: Partial<{ business: string; details: string; currency: string; showHours: boolean }>,
  ) {
    const next: Partial<RecurringSchedule> = {}
    if (patch.currency !== undefined) next.currency = patch.currency
    if (patch.showHours !== undefined) next.showHours = patch.showHours
    if (patch.business !== undefined) next.businessOverride = patch.business
    if (patch.details !== undefined) next.detailsOverride = patch.details
    patchSchedule(next)
  }

  function updateDesign(patch: Partial<InvoiceDesign>) {
    const { issueDate: _i, dueDate: _d, customNumber: _c, businessName, billTo, ...rest } = patch
    const next: Partial<RecurringSchedule> = {
      template: { ...current.template, ...rest },
    }
    if (businessName !== undefined) next.businessNameOverride = businessName
    if (billTo !== undefined) next.billToOverride = billTo
    patchSchedule(next)
  }

  const logo = (
    <LogoUploadButton
      hasLogo={!!fullDesign.logoDataUrl}
      onFile={(file) => act(async () => updateDesign({ logoDataUrl: await readEditorLogo(file) }))}
    />
  )

  async function save(): Promise<number> {
    if (!draft) return schedule.revision
    await run({
      op: 'updateRecurring',
      id: current.id,
      expectedRevision: current.revision,
      cadence: current.cadence,
      nextRunDate: current.nextRunDate,
      endCondition: current.endCondition,
      mode: current.mode,
      paymentTerms: current.paymentTerms,
      currency: current.currency,
      showHours: current.showHours,
      businessNameOverride: current.businessNameOverride,
      businessOverride: current.businessOverride,
      detailsOverride: current.detailsOverride,
      billToOverride: current.billToOverride,
      template: current.template,
    })
    setDraft(undefined)
    return current.revision + 1
  }

  async function toggleActive() {
    if (schedule.active) {
      await run({
        op: 'setRecurringActive',
        id: schedule.id,
        expectedRevision: schedule.revision,
        active: false,
      })
      setDraft((prev) => applyPauseToRecurringDraft(prev, schedule.revision))
      return
    }
    if (!form.current?.reportValidity()) return
    const nextRev = await save()
    if (current.nextRunDate < today) {
      setResumingStale(true)
      return
    }
    await run({ op: 'setRecurringActive', id: current.id, expectedRevision: nextRev, active: true })
  }

  async function runNow() {
    if (!form.current?.reportValidity()) return
    const modeNote =
      current.mode === 'auto_issue'
        ? 'create and issue an invoice now (you still send it)'
        : 'create a draft invoice now'
    if (
      await ask({
        action: 'Run schedule now',
        description: `This will run the pending ${dateLabel(current.nextRunDate, dateStyle)} occurrence early, ${modeNote}, and advance the next run date.`,
      })
    ) {
      const nextRev = await save()
      const { id: invoiceId } = await run({
        op: 'runRecurringNow',
        id: current.id,
        expectedRevision: nextRev,
      })
      await navigate({ to: '/invoices/$invoiceId', params: { invoiceId }, ignoreBlocker: true })
    }
  }

  async function remove() {
    if (
      await ask({
        action: 'Delete recurring schedule',
        description:
          'This removes the schedule and stops future invoices. Previously generated invoices will be kept.',
      })
    ) {
      await run({ op: 'deleteRecurring', id: current.id, expectedRevision: current.revision })
      await navigate({ to: '/invoices/recurring', ignoreBlocker: true })
    }
  }

  const display = recurringDisplayStatus(schedule)
  const completed = isRecurringCompleted(current)
  const savedCompleted = isRecurringCompleted(schedule)
  const termsSummary = termsSummaryLabel(
    current.paymentTerms,
    client?.paymentTermsDays ?? billing.defaultPaymentTermsDays,
  )
  const statusClass = display === 'active' ? 'paid' : display === 'completed' ? 'sent' : 'draft'
  const statusLabel = display === 'active' ? 'Active' : display === 'completed' ? 'Completed' : 'Paused'

  return (
    <>
      <div className="page-head invoice-header">
        <div>
          <div className="row wrap">
            <h1>{current.client || 'Recurring invoice'}</h1>
            <span className={'badge invoice-status ' + statusClass}>{statusLabel}</span>
          </div>
          <div className="small">
            {CADENCE_LABELS[current.cadence]} · {RECURRING_MODE_LABELS[current.mode]}
          </div>
        </div>
        <div className="row actions wrap">
          <span className="small" role="status">
            {draft ? 'Unsaved changes' : 'Saved'}
          </span>
          <Button
            className="btn"
            disabled={busy || !draft || tooLarge}
            onClick={() => {
              if (form.current?.reportValidity()) act(save)
            }}
          >
            Save changes
          </Button>
          {!savedCompleted && (
            <Button className="btn" disabled={busy || tooLarge} onClick={() => act(runNow)}>
              <Zap size={16} />
              Run now
            </Button>
          )}
          <Button className="btn danger" disabled={busy} onClick={() => act(remove)}>
            Delete
          </Button>
          {(schedule.active || !savedCompleted) && (
            <Button
              className={schedule.active ? 'btn' : 'btn primary'}
              disabled={busy || (!schedule.active && (tooLarge || !!client?.archived))}
              onClick={() => act(toggleActive)}
            >
              {schedule.active ? (
                <>
                  <Pause size={16} />
                  Pause
                </>
              ) : (
                <>
                  <Play size={16} />
                  {draft ? 'Save & activate' : 'Activate'}
                </>
              )}
            </Button>
          )}
        </div>
      </div>

      {error}
      {client?.archived && (
        <p role="alert" className="warning">
          This client is archived. Restore the client before activating this recurring schedule.
        </p>
      )}
      {current.lastError && (
        <p role="alert" className="warning">
          Last run issue: {current.lastError}
        </p>
      )}
      {tooLarge && (
        <p role="alert" className="warning">
          Invoice amount is too large. Reduce the quantity or rate.
        </p>
      )}

      <form ref={form} onSubmit={(e) => e.preventDefault()}>
        <fieldset disabled={busy}>
          <section className="panel inset recurring-bar">
            <div className="recurring-bar-grid">
              <SelectField<RecurringCadence>
                label="Cadence"
                value={current.cadence}
                options={CADENCE_LABELS}
                onChange={(cadence) => patchSchedule({ cadence })}
              />
              <label>
                Next run date
                <Input
                  className="field"
                  type="date"
                  required
                  min={
                    current.nextRunDate !== schedule.nextRunDate || schedule.nextRunDate >= today
                      ? today
                      : undefined
                  }
                  value={current.nextRunDate}
                  onValueChange={(nextRunDate) => patchSchedule({ nextRunDate })}
                />
              </label>
              <SelectField
                label="Payment terms"
                value={termsToKey(current.paymentTerms)}
                options={termsOptionsFor(schedule.paymentTerms, current.paymentTerms)}
                onChange={(k) => patchSchedule({ paymentTerms: keyToTerms(k) })}
              />
              <SelectField<RecurringMode>
                label="When due"
                value={current.mode}
                options={RECURRING_MODE_LABELS}
                onChange={(mode) => patchSchedule({ mode })}
              />
              <div className="recurring-bar-end">
                <SelectField<RecurringEndCondition['type']>
                  label="Ends"
                  value={current.endCondition.type}
                  options={{ never: 'Never', after_count: 'After N runs', on_date: 'On date' }}
                  onChange={(type) => {
                    setMaxRunsRaw(undefined)
                    if (type === 'never') patchSchedule({ endCondition: { type: 'never' } })
                    else if (type === 'after_count')
                      patchSchedule({
                        endCondition: { type: 'after_count', maxRuns: Math.max(current.runCount + 1, 12) },
                      })
                    else patchSchedule({ endCondition: { type: 'on_date', endDate: current.nextRunDate } })
                  }}
                />
                {current.endCondition.type === 'after_count' && (
                  <Input
                    aria-label="Maximum runs"
                    className="field"
                    type="number"
                    min={Math.max(1, current.runCount + 1)}
                    max={10000}
                    required
                    style={{ width: 88 }}
                    value={maxRunsRaw ?? String(current.endCondition.maxRuns)}
                    onValueChange={(v) => {
                      setMaxRunsRaw(v)
                      const n = Number(v)
                      if (v.trim() !== '' && Number.isInteger(n) && n >= 1 && n <= 10000) {
                        patchSchedule({ endCondition: { type: 'after_count', maxRuns: n } })
                      }
                    }}
                    onBlur={(e) => {
                      if (e.currentTarget.validity.valid) setMaxRunsRaw(undefined)
                    }}
                  />
                )}
                {current.endCondition.type === 'on_date' && (
                  <Input
                    aria-label="End date"
                    className="field"
                    type="date"
                    required
                    min={current.nextRunDate}
                    value={current.endCondition.endDate}
                    onValueChange={(endDate) => patchSchedule({ endCondition: { type: 'on_date', endDate } })}
                  />
                )}
              </div>
            </div>
            {current.nextRunDate === today && !current.active && !completed && (
              <p className="small" style={{ marginTop: 10 }}>
                Starts today. Activating this schedule will generate the first invoice right away.
              </p>
            )}
          </section>

          <div className="invoice-grid">
            <EditableDocumentPaper
              doc={previewInvoice}
              layout={invoiceLayout(previewInvoice, today)}
              config={recurringEditorConfig(termsSummary)}
              today={today}
              update={updateDoc}
              design={updateDesign}
              logo={logo}
              businessHint={
                <div className="recurring-override-hint">
                  <span>{businessCustom ? 'Custom override' : 'Live from billing defaults'}</span>
                  {businessCustom && (
                    <Button
                      className="text-link"
                      onClick={() => patchSchedule({ businessOverride: null, businessNameOverride: null })}
                    >
                      Reset
                    </Button>
                  )}
                </div>
              }
              billToHint={
                <div className="recurring-override-hint">
                  <span>
                    {current.billToOverride === null ? 'Live from client profile' : 'Custom override'}
                  </span>
                  {current.billToOverride !== null && (
                    <Button className="text-link" onClick={() => patchSchedule({ billToOverride: null })}>
                      Reset
                    </Button>
                  )}
                </div>
              }
              detailsHint={
                <div className="recurring-override-hint">
                  <span>
                    {current.detailsOverride === null ? 'Live from billing defaults' : 'Custom override'}
                  </span>
                  {current.detailsOverride !== null && (
                    <Button className="text-link" onClick={() => patchSchedule({ detailsOverride: null })}>
                      Reset
                    </Button>
                  )}
                </div>
              }
            />
            <DocumentSettingsPanel
              doc={previewInvoice}
              update={updateDoc}
              design={updateDesign}
              logo={logo}
              extra={
                <section className="panel inset stack">
                  <h3>Generated invoices</h3>
                  <p className="small">
                    {current.runCount} {current.runCount === 1 ? 'invoice' : 'invoices'} generated
                    {current.lastRunDate ? ` · Last run ${dateLabel(current.lastRunDate, dateStyle)}` : ''}.
                  </p>
                  {current.runs.length > 0 && (
                    <div className="stack" style={{ gap: 8 }}>
                      {[...current.runs]
                        .reverse()
                        .slice(0, 10)
                        .map((r) => {
                          const inv = r.invoiceId
                            ? state.invoices.find((i) => i.id === r.invoiceId)
                            : undefined
                          return (
                            <div key={r.runDate} className="row between">
                              <span className="small">{dateLabel(r.runDate, dateStyle)}</span>
                              {inv ? (
                                <Link
                                  className="text-link"
                                  to="/invoices/$invoiceId"
                                  params={{ invoiceId: inv.id }}
                                >
                                  {inv.number || 'Draft invoice'}
                                </Link>
                              ) : (
                                <span className="small">Deleted</span>
                              )}
                            </div>
                          )
                        })}
                    </div>
                  )}
                </section>
              }
            />
          </div>
        </fieldset>
      </form>
      {confirmation}
      {resumingStale && (
        <ResumeStaleModal
          schedule={schedule}
          today={today}
          onConfirm={async (opts) => {
            await run({
              op: 'setRecurringActive',
              id: schedule.id,
              expectedRevision: schedule.revision,
              active: true,
              ...opts,
            })
          }}
          close={() => setResumingStale(false)}
        />
      )}
    </>
  )
}

export function RecurringEditor({ scheduleId }: { scheduleId: string }) {
  const { state } = useWorkspace()
  const schedule = state.recurringSchedules.find((s) => s.id === scheduleId)
  return (
    <div className="invoice-editor">
      <Link className="text-link row" to="/invoices/recurring">
        <ArrowLeft size={17} />
        Back to recurring
      </Link>
      {!schedule ? (
        <p className="panel inset">Recurring schedule not found.</p>
      ) : (
        <Editor key={schedule.id} schedule={schedule} />
      )}
    </div>
  )
}
