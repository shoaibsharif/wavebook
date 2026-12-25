import { useMemo, useState } from 'react'
import { Button } from '@ui-sdk/react/button'
import { LockKeyhole, Pencil, Plus, Trash2 } from 'lucide-react'
import { projectBudgetMap, type ProjectBudgetProgress } from '../../lib/clients'
import { weekDaysOf } from '../../lib/date-ranges'
import { entryBillableCents, formatHMM, resolveEntryRate } from '../../lib/time'
import type { TimeEntry, Workspace } from '../../lib/types'
import { Modal } from '../Account'
import { BudgetIndicator } from '../BudgetIndicator'
import { useTask } from '../shared'
import { useWorkspace } from '../Workspace'
import { EntryForm, type Assignment } from './EntryForm'

export function entryLookup(state: Workspace) {
  const clients = new Map(state.clients.map((c) => [c.id, c]))
  const projects = new Map(state.projects.map((p) => [p.id, p]))
  const services = new Map(state.services.map((s) => [s.id, s]))
  return ({ clientId, projectId, serviceId }: Assignment) => ({
    client: clients.get(clientId ?? ''),
    project: projects.get(projectId ?? ''),
    service: services.get(serviceId ?? ''),
  })
}
export type Lookup = ReturnType<typeof entryLookup>
export function entryValue(entry: TimeEntry, lookup: Lookup, billing: Workspace['billing']) {
  const { rateCents } = resolveEntryRate({ ...lookup(entry), billing })
  return entry.billable ? entryBillableCents(entry.minutes, rateCents) : 0
}
export function total(entries: TimeEntry[]) {
  return entries.reduce((sum, e) => sum + (e.minutes ?? 0), 0)
}
export function dateLabel(
  iso: string,
  options: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' },
) {
  return new Date(iso).toLocaleDateString('en-US', { ...options, timeZone: 'UTC' })
}
export type PeriodProps = { date: string; onDate: (date: string) => void; lookup: Lookup }

export function DayView(props: PeriodProps) {
  const { state, status } = useWorkspace()
  const days = weekDaysOf(props.date, state.billing.weekStart)
  const sums = days.map(({ iso }) => total(state.entries.filter((e) => e.date === iso)))
  return (
    <>
      <div className="panel week-strip">
        {days.map(({ iso, dayNum }, index) => (
          <Button
            key={iso}
            aria-pressed={iso === props.date}
            aria-current={iso === status.today ? 'date' : undefined}
            onClick={() => props.onDate(iso)}
          >
            <span>{dateLabel(iso, { weekday: 'short' })}</span>
            <strong>{dayNum}</strong>
            <span>{formatHMM(sums[index])}</span>
          </Button>
        ))}
        <div>
          <span>Week total</span>
          <strong>{formatHMM(sums.reduce((a, b) => a + b, 0))}</strong>
        </div>
      </div>
      <DayEntries key={props.date} {...props} />
    </>
  )
}

export function DayEntries({ date, lookup }: { date: string; lookup: Lookup }) {
  const { state } = useWorkspace()
  const [adding, setAdding] = useState(false)
  const entries = state.entries.filter((entry) => entry.date === date)
  const budgets = useMemo(() => projectBudgetMap(state), [state])
  return (
    <section className="panel">
      <div className="row between wrap time-heading">
        <h2>
          Entries for {dateLabel(date, { month: 'short', day: 'numeric' })}{' '}
          <span className="small">({formatHMM(total(entries))})</span>
        </h2>
        {!adding && (
          <Button className="btn" onClick={() => setAdding(true)}>
            <Plus />
            New entry
          </Button>
        )}
      </div>
      {adding && <EntryForm date={date} close={() => setAdding(false)} />}
      {!entries.length && !adding && (
        <p className="time-empty small">No time entries yet. Add an entry or start the timer.</p>
      )}
      {entries.map((entry) => (
        <DayRow
          key={entry.id}
          entry={entry}
          lookup={lookup}
          budget={entry.projectId ? budgets.get(entry.projectId) : undefined}
        />
      ))}
    </section>
  )
}

function DayRow({
  entry,
  lookup,
  budget,
}: {
  entry: TimeEntry
  lookup: Lookup
  budget?: ProjectBudgetProgress
}) {
  const [editing, setEditing] = useState<TimeEntry>()
  const { client, project, service } = lookup(entry)
  if (editing && !entry.invoiceId)
    return <EntryForm entry={editing} date={entry.date} close={() => setEditing(undefined)} />
  return (
    <div className="day-row">
      <div>
        <strong>{client?.name ?? 'Internal'}</strong>
        <p className="small">{project?.name ?? 'No project'}</p>
        {budget && <BudgetIndicator progress={budget} compact />}
      </div>
      <div>
        {service?.name ?? 'No service'}
        <p className="small time-note">{entry.note}</p>
      </div>
      <strong>{formatHMM(entry.minutes) || '—'}</strong>
      <EntryStatus entry={entry} />
      <EntryActions entry={entry} edit={() => setEditing(entry)} />
    </div>
  )
}

export function entryStatus(entry: TimeEntry) {
  return entry.invoiceId ? 'billed' : entry.billable ? 'unbilled' : 'non-billable'
}
export const statusLabels = { unbilled: 'Unbilled', billed: 'Billed', 'non-billable': 'Non-Billable' }
export function EntryStatus({ entry }: { entry: TimeEntry }) {
  const status = entryStatus(entry)
  return <span className={'badge ' + status}>{statusLabels[status]}</span>
}

export function EntryActions({ entry, edit }: { entry: TimeEntry; edit: () => void }) {
  const { run } = useWorkspace()
  const { act, busy, error } = useTask()
  const [deleting, setDeleting] = useState<TimeEntry>()
  const locked = !!entry.invoiceId
  return (
    <div className="row entry-actions">
      {locked && (
        <span className="small row">
          <LockKeyhole size={14} />
          Billed on an invoice.
        </span>
      )}
      <Button className="icon" aria-label="Edit" title="Edit" disabled={locked} onClick={edit}>
        <Pencil size={17} />
      </Button>
      <Button
        className="icon"
        aria-label="Delete"
        title="Delete"
        disabled={locked}
        onClick={() => setDeleting(entry)}
      >
        <Trash2 size={17} />
      </Button>
      {deleting && (
        <Modal title="Delete time entry?" onClose={() => setDeleting(undefined)}>
          <div className="stack">
            <p>
              Remove this entry for {dateLabel(deleting.date)}
              {deleting.minutes !== null ? ' (' + formatHMM(deleting.minutes) + ')' : ''}? This cannot be
              undone.
            </p>
            {error}
            <div className="row">
              <Button className="btn" onClick={() => setDeleting(undefined)}>
                Cancel
              </Button>
              <Button
                className="btn danger"
                disabled={busy}
                onClick={() =>
                  act(() => run({ op: 'removeTime', id: deleting.id, expectedRevision: deleting.revision }))
                }
              >
                Delete entry
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
