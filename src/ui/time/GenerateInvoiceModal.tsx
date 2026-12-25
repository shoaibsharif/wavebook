import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/react/radio'
import { rangePreset } from '../../lib/date-ranges'
import {
  buildExpenseInvoiceLines,
  canInvoiceExpense,
  filterReviewExpenses,
  formatMileageSummary,
  resolveInvoiceModalClientId,
} from '../../lib/expense'
import {
  buildInitialDesign,
  computeInvoiceBreakdown,
  computeLineCents,
  isLineTaxable,
  money,
} from '../../lib/invoice'
import { buildTimeInvoiceLines, formatHMM } from '../../lib/time'
import type { Client, Expense, TimeEntry, TimeInvoiceFormat } from '../../lib/types'
import { Modal } from '../Account'
import { DateFields } from '../FilterBar'
import { Checkbox, useTask } from '../shared'
import { SelectField, useWorkspace } from '../Workspace'
import { canInvoice } from './AllEntriesView'
import { entryValue, total, type Lookup } from './DayView'

type Props = {
  selected: TimeEntry[]
  selectedExpenses?: Expense[]
  lookup: Lookup
  onCreated?: () => void
  close: () => void
}

export function GenerateInvoiceModal({ selected, selectedExpenses = [], lookup, onCreated, close }: Props) {
  const { state } = useWorkspace()
  const preselectedClientId = resolveInvoiceModalClientId(selected, selectedExpenses)
  const [clientId, setClientId] = useState<string | null | undefined>(preselectedClientId)
  const [query, setQuery] = useState('')
  const [choice, setChoice] = useState('')

  const timeIds = new Set(selected.map((e) => e.id))
  const expenseIds = new Set(selectedExpenses.map((e) => e.id))
  const hasPreselectedTime = timeIds.size > 0
  const hasPreselectedExpenses = expenseIds.size > 0
  const lockedToSelection = hasPreselectedTime || hasPreselectedExpenses

  const eligibleTime = state.entries.filter(
    (e) => canInvoice(e) && (!hasPreselectedTime || timeIds.has(e.id)),
  )
  const eligibleExpenses = state.expenses.filter((e) => canInvoiceExpense(e))

  if (clientId !== undefined) {
    const client = state.clients.find((c) => c.id === clientId) ?? null
    const clientCurrency = client?.currency ?? state.billing.defaultCurrency
    const clientExpenses = eligibleExpenses.filter((e) => e.clientId === clientId)
    const matchingExpenses = clientExpenses.filter((e) => e.currency === clientCurrency)
    const mismatchedExpenses = clientExpenses.filter((e) => e.currency !== clientCurrency)
    return (
      <Modal title="Review unbilled work" onClose={close}>
        <Review
          client={client}
          entries={eligibleTime.filter((e) => e.clientId === clientId)}
          expenses={matchingExpenses}
          mismatchedExpenses={mismatchedExpenses}
          preselectedTimeOnly={hasPreselectedTime && !hasPreselectedExpenses}
          preselectedExpenseIds={hasPreselectedExpenses ? expenseIds : undefined}
          defaultIncludeTime={hasPreselectedTime || !hasPreselectedExpenses}
          lookup={lookup}
          onCreated={onCreated}
          close={close}
          back={lockedToSelection ? undefined : () => setClientId(undefined)}
        />
      </Modal>
    )
  }

  const clientCurrencyById = new Map(state.clients.map((c) => [c.id, c.currency]))
  const summaries = new Map<string, { minutes: number; expenseCount: number; cents: number }>()
  const mismatchedCounts = new Map<string, number>()
  for (const entry of eligibleTime) {
    if (!entry.clientId) continue
    const summary = summaries.get(entry.clientId) ?? { minutes: 0, expenseCount: 0, cents: 0 }
    summary.minutes += entry.minutes ?? 0
    summary.cents += entryValue(entry, lookup, state.billing)
    summaries.set(entry.clientId, summary)
  }
  for (const exp of eligibleExpenses) {
    if (!exp.clientId) continue
    const currency = clientCurrencyById.get(exp.clientId)
    if (currency && exp.currency !== currency) {
      mismatchedCounts.set(exp.clientId, (mismatchedCounts.get(exp.clientId) ?? 0) + 1)
      continue
    }
    const summary = summaries.get(exp.clientId) ?? { minutes: 0, expenseCount: 0, cents: 0 }
    summary.expenseCount += 1
    summary.cents += exp.amountCents
    summaries.set(exp.clientId, summary)
  }
  const clients = state.clients
    .filter((c) => c.name.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => Number(summaries.has(b.id)) - Number(summaries.has(a.id)) || a.name.localeCompare(b.name))

  return (
    <Modal title="Choose client" initialFocus="input" onClose={close}>
      <div className="stack">
        <Input
          className="field"
          aria-label="Search clients"
          placeholder="Search clients"
          value={query}
          onValueChange={(value) => {
            setQuery(value)
            setChoice('')
          }}
        />
        {!clients.length && <p className="small">No matching clients.</p>}
        <RadioGroup
          aria-label="Clients"
          value={choice}
          onValueChange={(next) => setChoice(next ?? '')}
          className="invoice-clients"
        >
          {clients.map((client) => {
            const summary = summaries.get(client.id)
            const mismatched = mismatchedCounts.get(client.id) ?? 0
            const parts: string[] = []
            if (summary?.minutes) parts.push(formatHMM(summary.minutes))
            if (summary?.expenseCount) {
              parts.push(`${summary.expenseCount} ${summary.expenseCount === 1 ? 'expense' : 'expenses'}`)
            }
            if (!parts.length) parts.push('0:00')
            parts.push(money(summary?.cents ?? 0, client.currency))
            if (mismatched > 0) {
              parts.push(`${mismatched} other currency`)
            }
            return (
              <label className="list" key={client.id}>
                <Radio className="client-radio" value={client.id} disabled={!summary}>
                  <RadioIndicator />
                </Radio>
                <strong>{client.name}</strong>
                <span className="small">{parts.join(' · ')}</span>
              </label>
            )
          })}
        </RadioGroup>
        <div className="row between">
          <Button className="btn" onClick={close}>
            Cancel
          </Button>
          <Button
            className="btn primary"
            disabled={!summaries.has(choice)}
            onClick={() => setClientId(choice)}
          >
            Review unbilled work
          </Button>
        </div>
      </div>
    </Modal>
  )
}

const ranges = {
  allTime: 'All unbilled',
  thisMonth: 'This Month',
  lastMonth: 'Last Month',
  thisWeek: 'This Week',
  lastWeek: 'Last Week',
  custom: 'Custom',
}
const formats = {
  grouped: 'Grouped (by project and service)',
  detailed: 'Detailed (one line per entry)',
  simple: 'Simple (one line per project)',
}

function Review({
  client,
  entries,
  expenses,
  mismatchedExpenses,
  preselectedTimeOnly,
  preselectedExpenseIds,
  defaultIncludeTime,
  lookup,
  onCreated,
  close,
  back,
}: {
  client: Client | null
  entries: TimeEntry[]
  expenses: Expense[]
  mismatchedExpenses: Expense[]
  preselectedTimeOnly: boolean
  preselectedExpenseIds?: Set<string>
  defaultIncludeTime: boolean
  lookup: Lookup
  onCreated?: () => void
  close: () => void
  back?: () => void
}) {
  const {
    state,
    run,
    status: { today },
  } = useWorkspace()
  const { billing } = state
  const navigate = useNavigate()
  const { act, error, busy } = useTask()
  // Default to 'allTime' so preselected time or expenses are never silently clipped out by date filters.
  const [preset, setPreset] = useState<keyof typeof ranges>('allTime')
  const [custom, setCustom] = useState({ start: '', end: '' })
  const [format, setFormat] = useState<TimeInvoiceFormat>('grouped')
  const [includeTime, setIncludeTime] = useState(defaultIncludeTime)
  const [excludedProjects, setExcludedProjects] = useState(new Set<string | null>())
  const [selectedExpenses, setSelectedExpenses] = useState<Set<string>>(() => {
    if (preselectedExpenseIds) return new Set(preselectedExpenseIds)
    if (preselectedTimeOnly) return new Set()
    return new Set(expenses.map((e) => e.id))
  })
  const [rate, setRate] = useState('')

  const range = preset === 'custom' ? custom : rangePreset(preset, today, billing.weekStart)
  const invalidRange = preset === 'custom' && (!range.start || !range.end || range.start > range.end)
  const inRangeTime = entries.filter(
    (e) => (!range.start || e.date >= range.start) && (!range.end || e.date <= range.end),
  )
  const inRangeExpenses = filterReviewExpenses(expenses, range, preselectedExpenseIds)
  const projects = new Map(inRangeTime.map((e) => [e.projectId, lookup(e).project?.name ?? 'No project']))
  const chosenTime = includeTime ? inRangeTime.filter((e) => !excludedProjects.has(e.projectId)) : []
  const chosenExpenses = inRangeExpenses.filter((e) => selectedExpenses.has(e.id))

  const invalidRate =
    chosenTime.length > 0 &&
    !!rate &&
    (!/^(?:\d+|\d*\.\d{1,2})$/.test(rate) || Number(rate) <= 0 || Number(rate) > 10000000)
  const explicitRateCents =
    chosenTime.length > 0 && rate && !invalidRate ? Math.round(Number(rate) * 100) : undefined

  const timeLines = buildTimeInvoiceLines(format, chosenTime, { ...state, explicitRateCents })
  const expenseLines = buildExpenseInvoiceLines(chosenExpenses, {
    projects: state.projects,
    lineStartIndex: timeLines.length,
  })
  const lines = [...timeLines, ...expenseLines]

  const { discount, tax } = buildInitialDesign({ client, billing, today })
  const totals = computeInvoiceBreakdown(lines, discount, tax)
  const currency = client?.currency ?? billing.defaultCurrency

  async function create() {
    const expenseRevisions = chosenExpenses.length
      ? Object.fromEntries(chosenExpenses.map((e) => [e.id, e.revision]))
      : undefined
    const { id } = await run({
      op: 'draftInvoice',
      design: { title: 'INVOICE' },
      clientId: client?.id ?? null,
      ...(chosenTime.length ? { entryIds: chosenTime.map((e) => e.id), format, explicitRateCents } : {}),
      ...(chosenExpenses.length ? { expenseIds: chosenExpenses.map((e) => e.id), expenseRevisions } : {}),
    })
    onCreated?.()
    close()
    await navigate({ to: '/invoices/$invoiceId', params: { invoiceId: id } })
  }

  const summaryBits: string[] = []
  if (chosenTime.length) summaryBits.push(formatHMM(total(chosenTime)))
  if (chosenExpenses.length) {
    summaryBits.push(`${chosenExpenses.length} ${chosenExpenses.length === 1 ? 'expense' : 'expenses'}`)
  }

  return (
    <div className="stack invoice-review">
      <div className="row between wrap">
        <h3>{client?.name ?? 'Internal'}</h3>
        <span className="small">
          {back ? 'Unbilled work' : 'Selected work'}
          {summaryBits.length ? ' · ' + summaryBits.join(' · ') : ''}
        </span>
      </div>
      <SelectField label="Date range" value={preset} options={ranges} onChange={setPreset} />
      {preset === 'custom' && (
        <>
          <DateFields range={custom} onChange={setCustom} />
          {(!custom.start || !custom.end) && <p className="small">Choose both dates to create the draft.</p>}
        </>
      )}

      {preselectedExpenseIds && inRangeTime.length > 0 && (
        <label className="choice">
          <Checkbox checked={includeTime} onChange={setIncludeTime} />
          Also include unbilled time ({formatHMM(total(inRangeTime))})
        </label>
      )}

      {includeTime && !!projects.size && (
        <fieldset>
          <legend className="field-label">Time projects</legend>
          <div className="row wrap">
            {Array.from(projects, ([id, name]) => (
              <label className="choice" key={id ?? ''}>
                <Checkbox
                  checked={!excludedProjects.has(id)}
                  onChange={(checked) => {
                    const next = new Set(excludedProjects)
                    if (checked) next.delete(id)
                    else next.add(id)
                    setExcludedProjects(next)
                  }}
                />
                {name}
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {chosenTime.length > 0 && (
        <div className="review-options">
          <SelectField label="Format" value={format} options={formats} onChange={setFormat} />
          <label>
            Hourly rate override
            <Input
              className="field"
              placeholder="Default rates"
              inputMode="decimal"
              value={rate}
              onValueChange={setRate}
              aria-invalid={invalidRate}
            />
          </label>
        </div>
      )}
      {invalidRate && (
        <p role="alert" className="warning">
          Enter a positive rate up to 10,000,000 with at most two decimals, or leave it blank.
        </p>
      )}

      {(inRangeExpenses.length > 0 || mismatchedExpenses.length > 0) && (
        <fieldset>
          <legend className="field-label">Billable expenses</legend>
          <div className="expense-checklist">
            {inRangeExpenses.map((exp) => (
              <label className="expense-check-row" key={exp.id}>
                <span className="row top">
                  <Checkbox
                    checked={selectedExpenses.has(exp.id)}
                    onChange={(checked) => {
                      const next = new Set(selectedExpenses)
                      if (checked) next.add(exp.id)
                      else next.delete(exp.id)
                      setSelectedExpenses(next)
                    }}
                  />
                  <span>
                    <span style={{ display: 'block' }}>
                      {exp.category}: {exp.vendor}
                    </span>
                    <span className="small" style={{ display: 'block' }}>
                      {exp.date}
                      {exp.mileage ? ' · ' + formatMileageSummary(exp.mileage, exp.currency) : ''}
                    </span>
                  </span>
                </span>
                <strong>{money(exp.amountCents, exp.currency)}</strong>
              </label>
            ))}
            {mismatchedExpenses.map((exp) => (
              <div className="expense-check-row disabled" key={exp.id}>
                <div>
                  <div>
                    {exp.category}: {exp.vendor}
                  </div>
                  <div className="small">
                    Recorded in {exp.currency}. Log the converted {currency} amount to bill on a {currency}{' '}
                    invoice.
                  </div>
                </div>
                <strong>{money(exp.amountCents, exp.currency)}</strong>
              </div>
            ))}
          </div>
        </fieldset>
      )}

      <section aria-label="Invoice preview" className="invoice-preview">
        <h3>Invoice preview</h3>
        {!lines.length && <p className="small">No unbilled work matches this selection.</p>}
        {lines.map((line) => (
          <div className="list" key={line.id}>
            <div>
              <div>{line.title}</div>
              {line.kind === 'expense' ? (
                <p className="small">
                  Expense reimbursement{tax.rate > 0 && !isLineTaxable(line) ? ' · Non-taxable' : ''}
                </p>
              ) : (
                <>
                  {format === 'detailed' && line.description && <p className="small">{line.description}</p>}
                  <p className="small">
                    {formatHMM(line.minutes ?? null)} at {money(line.rateCents, currency)}/hr
                  </p>
                </>
              )}
            </div>
            <strong>{money(computeLineCents(line), currency)}</strong>
          </div>
        ))}
        {!!tax.rate && totals.taxCents > 0 && (
          <div className="list">
            {tax.label || 'Tax'}
            <span>{money(totals.taxCents, currency)}</span>
          </div>
        )}
        <div className="list">
          <strong>Total</strong>
          <strong>{money(totals.totalCents, currency)}</strong>
        </div>
      </section>
      {error}
      <div className="row between wrap">
        <Button className="btn" onClick={back ?? close} disabled={busy}>
          {back ? 'Back' : 'Cancel'}
        </Button>
        <Button
          className="btn primary"
          disabled={busy || !lines.length || invalidRange || invalidRate}
          onClick={() => act(create)}
        >
          Create draft invoice
        </Button>
      </div>
    </div>
  )
}
