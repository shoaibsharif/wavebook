import { useState, type ReactNode } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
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
import { Pause, Play, Plus, Trash2 } from 'lucide-react'
import { computeInvoiceTotals, money } from '../lib/invoice'
import {
  buildInitialRecurringTemplate,
  CADENCE_LABELS,
  nextRecurringDate,
  RECURRING_MODE_LABELS,
} from '../lib/recurring'
import type { RecurringSchedule } from '../lib/types'
import { Modal } from './Account'
import { FilterBar } from './FilterBar'
import { useTask } from './shared'
import { dateLabel } from './time/DayView'
import { SelectField, useWorkspace } from './Workspace'

export type RecurringFilterStatus = 'all' | 'active' | 'paused' | 'completed'
export type RecurringSearch = {
  q?: string
  clientId?: string
  status?: RecurringFilterStatus
  currency?: string
}

export function isRecurringCompleted(schedule: RecurringSchedule) {
  if (schedule.endCondition.type === 'after_count') {
    return schedule.runCount >= schedule.endCondition.maxRuns
  }
  if (schedule.endCondition.type === 'on_date') {
    return schedule.nextRunDate > schedule.endCondition.endDate
  }
  return false
}

export function recurringDisplayStatus(schedule: RecurringSchedule): Exclude<RecurringFilterStatus, 'all'> {
  if (isRecurringCompleted(schedule)) return 'completed'
  return schedule.active ? 'active' : 'paused'
}

const dateStyle = { month: 'short', day: 'numeric', year: 'numeric' } as const

function countMissedOccurrences(schedule: RecurringSchedule, today: string): number {
  let count = 0
  let cursor = schedule.nextRunDate
  let totalRuns = schedule.runCount
  while (cursor <= today && count < 1000) {
    if (schedule.endCondition.type === 'after_count' && totalRuns >= schedule.endCondition.maxRuns) break
    if (schedule.endCondition.type === 'on_date' && cursor > schedule.endCondition.endDate) break
    count++
    totalRuns++
    cursor = nextRecurringDate(cursor, schedule.cadence, schedule.anchorDay)
  }
  return count
}

export function ResumeStaleModal({
  schedule,
  today,
  onConfirm,
  close,
}: {
  schedule: RecurringSchedule
  today: string
  onConfirm: (opts: { nextRunDate?: string; missed?: 'skip' | 'run' }) => Promise<void>
  close: () => void
}) {
  const [choice, setChoice] = useState<'skip' | 'run' | 'custom'>('skip')
  const [customDate, setCustomDate] = useState(today)
  const { act, busy, error } = useTask()
  const missedCount = countMissedOccurrences(schedule, today)
  const modeKind = schedule.mode === 'auto_issue' ? 'issued' : 'drafts'
  const catchUpLabel =
    missedCount >= 1000
      ? `Catch up 1,000+ missed invoices (${modeKind})`
      : `Catch up ${missedCount} missed ${missedCount === 1 ? 'invoice' : 'invoices'} (${modeKind})`

  return (
    <Modal title="Resume recurring schedule" onClose={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          act(async () => {
            if (choice === 'custom') await onConfirm({ nextRunDate: customDate })
            else await onConfirm({ missed: choice })
            close()
          })
        }}
      >
        <p className="small">
          Next run date ({dateLabel(schedule.nextRunDate, dateStyle)}) is in the past. Choose how to handle
          missed occurrences.
        </p>
        <SelectField
          label="Missed occurrences"
          value={choice}
          options={{
            skip: 'Skip missed dates (start from next upcoming date)',
            run: catchUpLabel,
            custom: 'Choose a new next run date',
          }}
          onChange={setChoice}
        />
        {choice === 'custom' && (
          <label>
            Next run date
            <Input
              className="field"
              type="date"
              required
              min={today}
              value={customDate}
              onValueChange={setCustomDate}
            />
          </label>
        )}
        {error}
        <div className="row between">
          <Button type="button" className="btn" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" className="btn primary" disabled={busy}>
            Resume schedule
          </Button>
        </div>
      </form>
    </Modal>
  )
}

function NewRecurring({ close }: { close: () => void }) {
  const {
    state,
    run,
    status: { today },
    editClient,
  } = useWorkspace()
  const clients = state.clients.filter((c) => !c.archived)
  const [id, setId] = useState(clients.length === 1 ? clients[0].id : '')
  const client = clients.find((c) => c.id === id)
  const { act, busy, error } = useTask()
  const navigate = useNavigate()

  async function create() {
    if (!client) return
    const template = buildInitialRecurringTemplate({
      client,
      billing: state.billing,
      today,
      lineItems: [
        { id: crypto.randomUUID(), title: '', description: '', quantity: 1, unit: '', rateCents: 0 },
      ],
    })
    const { id: scheduleId } = await run({
      op: 'createRecurring',
      clientId: client.id,
      cadence: 'monthly',
      nextRunDate: today,
      mode: 'auto_draft',
      paymentTerms: { type: 'default' },
      endCondition: { type: 'never' },
      template,
    })
    await navigate({ to: '/invoices/recurring/$scheduleId', params: { scheduleId } })
  }

  return (
    <Modal title="New recurring invoice" onClose={close}>
      <div className="stack">
        {clients.length ? (
          <>
            <SelectField
              label="Client"
              value={id}
              options={{ '': 'Choose client', ...Object.fromEntries(clients.map((c) => [c.id, c.name])) }}
              onChange={setId}
            />
            <p className="small">
              Starts paused so you can configure line items and cadence before activating.
            </p>
            {error}
            <div className="row between">
              <Button className="btn" onClick={close}>
                Cancel
              </Button>
              <Button className="btn primary" disabled={busy || !client} onClick={() => act(create)}>
                Create recurring schedule
              </Button>
            </div>
          </>
        ) : (
          <>
            <p>Add a client to start a recurring invoice schedule.</p>
            <Button
              className="btn primary"
              onClick={() => {
                close()
                editClient('new')
              }}
            >
              Add client
            </Button>
          </>
        )}
      </div>
    </Modal>
  )
}

function RecurringRow({
  schedule: s,
  busy,
  onToggle,
  onDelete,
}: {
  schedule: RecurringSchedule
  busy: boolean
  onToggle: (schedule: RecurringSchedule) => void
  onDelete: (schedule: RecurringSchedule) => void
}) {
  const display = recurringDisplayStatus(s)
  const amountCents = computeInvoiceTotals(
    s.template.lineItems,
    s.template.discount,
    s.template.tax,
  ).totalCents
  const link = { to: '/invoices/recurring/$scheduleId', params: { scheduleId: s.id } } as const
  const label = s.client || 'recurring schedule'
  const statusClass = display === 'active' ? 'paid' : display === 'completed' ? 'sent' : 'draft'
  const statusLabel = display === 'active' ? 'Active' : display === 'completed' ? 'Completed' : 'Paused'
  return (
    <tr>
      <td>
        <Link className="text-link" {...link}>
          {s.client || 'No client'}
        </Link>
        <div className="small">
          {s.template.lineItems[0]?.title || s.template.subtitle || 'Recurring invoice'}
        </div>
      </td>
      <td>
        {CADENCE_LABELS[s.cadence]} ·{' '}
        {display === 'completed' ? 'Completed' : 'Next ' + dateLabel(s.nextRunDate, dateStyle)}
        <div className={'small ' + (s.lastError ? 'overdue' : '')}>
          {s.lastError
            ? s.lastError
            : `${RECURRING_MODE_LABELS[s.mode]}${s.runCount > 0 ? ` · ${s.runCount} generated` : ''}`}
        </div>
      </td>
      <td>
        <span className={'badge invoice-status ' + statusClass}>{statusLabel}</span>
      </td>
      <td>
        <strong>{money(amountCents, s.currency)}</strong>
      </td>
      <td>
        <div className="row actions">
          <Link className="text-link" {...link}>
            Edit
          </Link>
          {display !== 'completed' && (
            <Button
              className="icon"
              disabled={busy}
              aria-label={(s.active ? 'Pause ' : 'Resume ') + label}
              title={s.active ? 'Pause schedule' : 'Resume schedule'}
              onClick={() => onToggle(s)}
            >
              {s.active ? <Pause size={16} /> : <Play size={16} />}
            </Button>
          )}
          <Button
            className="icon invoice-delete"
            disabled={busy}
            aria-label={'Delete ' + label}
            title="Delete recurring schedule"
            onClick={() => onDelete(s)}
          >
            <Trash2 size={16} />
          </Button>
        </div>
      </td>
    </tr>
  )
}

export function RecurringPage({
  statuses,
  search,
  change,
  switcher,
}: {
  statuses: Record<RecurringFilterStatus, string>
  search: RecurringSearch
  change: (patch: RecurringSearch) => void
  switcher?: ReactNode
}) {
  const {
    state,
    run,
    status: { today },
  } = useWorkspace()
  const [creating, setCreating] = useState(false)
  const [resumingStaleId, setResumingStaleId] = useState<string>()
  const { act, busy, error } = useTask()
  const [ask] = useState(() => createConfirm<{ action: string; description: string }>())
  const { recurringSchedules, billing } = state
  const resumingStale = resumingStaleId ? recurringSchedules.find((s) => s.id === resumingStaleId) : undefined

  async function toggle(schedule: RecurringSchedule) {
    if (schedule.active) {
      await run({
        op: 'setRecurringActive',
        id: schedule.id,
        expectedRevision: schedule.revision,
        active: false,
      })
      return
    }
    if (schedule.nextRunDate < today) {
      setResumingStaleId(schedule.id)
      return
    }
    await run({
      op: 'setRecurringActive',
      id: schedule.id,
      expectedRevision: schedule.revision,
      active: true,
    })
  }

  async function remove(schedule: RecurringSchedule) {
    if (
      await ask({
        action: 'Delete recurring schedule',
        description:
          'This removes the schedule and stops future invoices. Previously generated invoices will be kept.',
      })
    ) {
      await run({ op: 'deleteRecurring', id: schedule.id, expectedRevision: schedule.revision })
    }
  }

  const { q = '', status = 'all', clientId = '' } = search
  const clientFiltered = clientId
    ? recurringSchedules.filter((s) => s.clientId === clientId)
    : recurringSchedules
  const currencyPool = clientFiltered.length ? clientFiltered : recurringSchedules
  const currencies = [...new Set(currencyPool.map((s) => s.currency))]
  const currency =
    [search.currency, billing.defaultCurrency].find((c) => c && currencies.includes(c)) ??
    currencies[0] ??
    billing.defaultCurrency
  const query = q.toLowerCase().trim()
  const filtered = recurringSchedules.filter((s) => {
    if (s.currency !== currency || (clientId && clientId !== s.clientId)) return false
    return (
      !query ||
      [s.client, s.template.subtitle, ...s.template.lineItems.map((l) => l.title)].some((v) =>
        v?.toLowerCase().includes(query),
      )
    )
  })
  const visible = filtered.filter((s) => status === 'all' || recurringDisplayStatus(s) === status).reverse()

  const activeCount = filtered.filter((s) => recurringDisplayStatus(s) === 'active').length
  const pausedCount = filtered.filter((s) => recurringDisplayStatus(s) === 'paused').length
  const completedCount = filtered.filter((s) => recurringDisplayStatus(s) === 'completed').length
  const totalGenerated = filtered.reduce((sum, s) => sum + s.runCount, 0)

  function selectStatus(value: RecurringFilterStatus) {
    change({ status: value === 'all' ? undefined : value })
  }

  return (
    <>
      <div className="page-head">
        <h1>Recurring</h1>
        <div className="row wrap invoice-create">
          {currencies.length > 1 && (
            <SelectField
              label="Currency"
              value={currency}
              options={Object.fromEntries(currencies.map((c) => [c, c]))}
              onChange={(currency) => change({ currency })}
            />
          )}
          <Button className="btn primary" onClick={() => setCreating(true)}>
            <Plus /> New recurring invoice
          </Button>
        </div>
      </div>
      {switcher}
      <div className="invoice-kpis three">
        <Button
          className={'panel ' + (activeCount ? 'paid' : '')}
          aria-pressed={status === 'active'}
          onClick={() => selectStatus(status === 'active' ? 'all' : 'active')}
        >
          <span className="row between">
            Active
            <span>{activeCount}</span>
          </span>
          <strong>
            {activeCount} {activeCount === 1 ? 'schedule' : 'schedules'}
          </strong>
        </Button>
        <Button
          className="panel"
          aria-pressed={status === 'paused'}
          onClick={() => selectStatus(status === 'paused' ? 'all' : 'paused')}
        >
          <span className="row between">
            Paused
            <span>{pausedCount}</span>
          </span>
          <strong>
            {pausedCount} {pausedCount === 1 ? 'schedule' : 'schedules'}
          </strong>
        </Button>
        <Button
          className="panel"
          aria-pressed={status === 'completed'}
          onClick={() => selectStatus(status === 'completed' ? 'all' : 'completed')}
        >
          <span className="row between">
            Completed
            <span>{totalGenerated} generated</span>
          </span>
          <strong>
            {completedCount} {completedCount === 1 ? 'schedule' : 'schedules'}
          </strong>
        </Button>
      </div>
      <section className="panel invoice-list">
        {error}
        <FilterBar
          today={today}
          weekStart={billing.weekStart}
          placeholder="Search recurring schedules"
          query={q}
          onQuery={(q) => change({ q: q || undefined })}
          activeFilters={Number(!!clientId) + Number(status !== 'all')}
          onClear={() => change({ q: undefined, status: undefined, clientId: undefined })}
          filters={
            <>
              <SelectField label="Status" value={status} options={statuses} onChange={selectStatus} />
              <SelectField
                label="Client"
                value={clientId}
                options={{
                  '': 'All clients',
                  ...Object.fromEntries(state.clients.map((c) => [c.id, c.name])),
                }}
                onChange={(v) => change({ clientId: v || undefined })}
              />
            </>
          }
        />
        {visible.length ? (
          <table className="time-table invoices-table">
            <thead>
              <tr>
                <th>Client / Template</th>
                <th>Cadence / Next run</th>
                <th>Status</th>
                <th>Amount</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((s) => (
                <RecurringRow
                  key={s.id}
                  schedule={s}
                  busy={busy}
                  onToggle={(sched) => act(() => toggle(sched))}
                  onDelete={(sched) => act(() => remove(sched))}
                />
              ))}
            </tbody>
          </table>
        ) : (
          <p className="time-empty">
            {recurringSchedules.length
              ? 'No recurring schedules match these filters.'
              : 'No recurring invoices yet. Create a schedule to automate draft or issued invoices.'}
          </p>
        )}
      </section>
      <AlertDialog controller={ask.controller}>
        <AlertDialogContent<{ action: string; description: string }> className="wb-dialog">
          {({ payload }) => (
            <>
              <AlertDialogTitle>{payload?.action}?</AlertDialogTitle>
              <AlertDialogDescription className="mb">{payload?.description}</AlertDialogDescription>
              <div className="row justify-end">
                <AlertDialogClose className="btn">Cancel</AlertDialogClose>
                <AlertDialogClose className="btn danger" value="confirm">
                  {payload?.action}
                </AlertDialogClose>
              </div>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
      {creating && <NewRecurring close={() => setCreating(false)} />}
      {resumingStale && (
        <ResumeStaleModal
          schedule={resumingStale}
          today={today}
          onConfirm={async (opts) => {
            await run({
              op: 'setRecurringActive',
              id: resumingStale.id,
              expectedRevision: resumingStale.revision,
              active: true,
              ...opts,
            })
          }}
          close={() => setResumingStaleId(undefined)}
        />
      )}
    </>
  )
}
