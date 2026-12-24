import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/react/radio'
import { rangePreset } from '../../lib/date-ranges'
import { buildInitialDesign, computeInvoiceTotals, computeLineCents, money } from '../../lib/invoice'
import { buildTimeInvoiceLines, formatHMM } from '../../lib/time'
import type { Client, TimeEntry, TimeInvoiceFormat } from '../../lib/types'
import { Modal } from '../Account'
import { DateFields } from '../FilterBar'
import { Checkbox, useTask } from '../shared'
import { SelectField, useWorkspace } from '../Workspace'
import { canInvoice } from './AllEntriesView'
import { entryValue, total, type Lookup } from './DayView'

type Props = { selected: TimeEntry[]; lookup: Lookup; close: () => void }

export function GenerateInvoiceModal({ selected, lookup, close }: Props) {
  const { state } = useWorkspace()
  const [clientId, setClientId] = useState<string | null | undefined>(selected[0]?.clientId)
  const [query, setQuery] = useState('')
  const [choice, setChoice] = useState('')
  const ids = new Set(selected.map((e) => e.id))
  const eligible = state.entries.filter((e) => canInvoice(e) && (!ids.size || ids.has(e.id)))
  if (clientId !== undefined) {
    const client = state.clients.find((c) => c.id === clientId) ?? null
    return (
      <Modal title="Review unbilled time" onClose={close}>
        <Review
          client={client}
          entries={eligible.filter((e) => e.clientId === clientId)}
          lookup={lookup}
          close={close}
          back={ids.size ? undefined : () => setClientId(undefined)}
        />
      </Modal>
    )
  }

  const summaries = new Map<string, { minutes: number; cents: number }>()
  for (const entry of eligible) {
    if (!entry.clientId) continue
    const summary = summaries.get(entry.clientId) ?? { minutes: 0, cents: 0 }
    summary.minutes += entry.minutes ?? 0
    summary.cents += entryValue(entry, lookup, state.billing)
    summaries.set(entry.clientId, summary)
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
            return (
              <label className="list" key={client.id}>
                <Radio className="client-radio" value={client.id} disabled={!summary}>
                  <RadioIndicator />
                </Radio>
                <strong>{client.name}</strong>
                <span className="small">
                  {formatHMM(summary?.minutes ?? 0)} · {money(summary?.cents ?? 0, client.currency)}
                </span>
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
            Review unbilled time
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
  lookup,
  close,
  back,
}: {
  client: Client | null
  entries: TimeEntry[]
  lookup: Lookup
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
  const [preset, setPreset] = useState<keyof typeof ranges>('allTime')
  const [custom, setCustom] = useState({ start: '', end: '' })
  const [format, setFormat] = useState<TimeInvoiceFormat>('grouped')
  const [excluded, setExcluded] = useState(new Set<string | null>())
  const [rate, setRate] = useState('')
  const range = preset === 'custom' ? custom : rangePreset(preset, today, billing.weekStart)
  const invalidRange = preset === 'custom' && (!range.start || !range.end || range.start > range.end)
  const inRange = entries.filter(
    (e) => (!range.start || e.date >= range.start) && (!range.end || e.date <= range.end),
  )
  const projects = new Map(inRange.map((e) => [e.projectId, lookup(e).project?.name ?? 'No project']))
  const chosen = inRange.filter((e) => !excluded.has(e.projectId))
  const invalidRate =
    !!rate && (!/^(?:\d+|\d*\.\d{1,2})$/.test(rate) || Number(rate) <= 0 || Number(rate) > 10000000)
  const explicitRateCents = rate && !invalidRate ? Math.round(Number(rate) * 100) : undefined
  const lines = buildTimeInvoiceLines(format, chosen, { ...state, explicitRateCents })
  const { discount, tax } = buildInitialDesign({ client, billing, today })
  const totals = computeInvoiceTotals(lines, discount, tax)
  const currency = client?.currency ?? billing.defaultCurrency
  async function create() {
    const { id } = await run({
      op: 'draftInvoice',
      design: { title: 'INVOICE' },
      clientId: client?.id ?? null,
      entryIds: chosen.map((e) => e.id),
      format,
      explicitRateCents,
    })
    close()
    await navigate({ to: '/invoices/$invoiceId', params: { invoiceId: id } })
  }
  return (
    <div className="stack invoice-review">
      <div className="row between wrap">
        <h3>{client?.name ?? 'Internal'}</h3>
        <span className="small">
          {back ? 'Unbilled time' : 'Selected time'} · {formatHMM(total(chosen))}
        </span>
      </div>
      <SelectField label="Date range" value={preset} options={ranges} onChange={setPreset} />
      {preset === 'custom' && (
        <>
          <DateFields range={custom} onChange={setCustom} />
          {(!custom.start || !custom.end) && <p className="small">Choose both dates to create the draft.</p>}
        </>
      )}
      {!!projects.size && (
        <fieldset>
          <legend className="field-label">Projects</legend>
          <div className="row wrap">
            {Array.from(projects, ([id, name]) => (
              <label className="choice" key={id ?? ''}>
                <Checkbox
                  checked={!excluded.has(id)}
                  onChange={(checked) => {
                    const next = new Set(excluded)
                    if (checked) next.delete(id)
                    else next.add(id)
                    setExcluded(next)
                  }}
                />
                {name}
              </label>
            ))}
          </div>
        </fieldset>
      )}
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
      {invalidRate && (
        <p role="alert" className="warning">
          Enter a positive rate up to 10,000,000 with at most two decimals, or leave it blank.
        </p>
      )}
      <section aria-label="Invoice preview" className="invoice-preview">
        <h3>Invoice preview</h3>
        {!lines.length && <p className="small">No unbilled time matches this selection.</p>}
        {lines.map((line) => (
          <div className="list" key={line.id}>
            <div>
              <div>{line.title}</div>
              {format === 'detailed' && line.description && <p className="small">{line.description}</p>}
              <p className="small">
                {formatHMM(line.minutes ?? null)} at {money(line.rateCents, currency)}/hr
              </p>
            </div>
            <strong>{money(computeLineCents(line), currency)}</strong>
          </div>
        ))}
        {!!tax.rate && (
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
