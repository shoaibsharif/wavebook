import { useMemo, useRef, useState } from 'react'
import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import { Copy, Plus } from 'lucide-react'
import { projectBudgetMap } from '../../lib/clients'
import { addDaysIso, weekDaysOf } from '../../lib/date-ranges'
import { formatHMM, parseDurationMinutes } from '../../lib/time'
import type { TimeEntry } from '../../lib/types'
import { BudgetIndicator } from '../BudgetIndicator'
import { useTask } from '../shared'
import { useWorkspace } from '../Workspace'
import { dateLabel, total, type PeriodProps } from './DayView'
import { AssignmentFields, durationError, internal, type Assignment } from './EntryForm'

function rowKey({ clientId, projectId, serviceId }: Assignment) {
  return JSON.stringify([clientId, projectId, serviceId])
}

type MatrixRow = { assignment: Assignment; cells: Map<string, TimeEntry[]> }

export function WeekMatrix({ date, lookup }: PeriodProps) {
  const { state, run, status } = useWorkspace()
  const { act, busy, error } = useTask()
  const days = weekDaysOf(date, state.billing.weekStart)
  const start = days[0].iso
  const previous = addDaysIso(start, -7)
  const latest = state.entries.findLast((entry) => entry.date < start)
  const lastWeek = latest && weekDaysOf(latest.date, state.billing.weekStart)[0].iso
  const [adding, setAdding] = useState(false)
  const [assignment, setAssignment] = useState(internal)
  const [added, setAdded] = useState<Assignment[]>([])
  const budgets = useMemo(() => projectBudgetMap(state), [state])
  const entries = state.entries.filter((e) => e.date >= start && e.date <= days[6].iso)
  // Saving an earlier day changes entry order. Keep rows in place while tabbing across a week.
  const [initialOrder] = useState(() => [...new Set(entries.map(rowKey))])
  const rows = new Map<string, MatrixRow>()
  for (const entry of entries) {
    const key = rowKey(entry)
    const row = rows.get(key) ?? { assignment: entry, cells: new Map<string, TimeEntry[]>() }
    const cell = row.cells.get(entry.date) ?? []
    cell.push(entry)
    row.cells.set(entry.date, cell)
    rows.set(key, row)
  }
  for (const extra of added) {
    const key = rowKey(extra)
    if (!rows.has(key)) rows.set(key, { assignment: extra, cells: new Map() })
  }
  const order = new Set([...initialOrder, ...added.map(rowKey), ...rows.keys()])
  const duplicate = rows.has(rowKey(assignment))
  const canCopyRows =
    lastWeek && state.entries.some((e) => e.date >= lastWeek && e.date < start && !rows.has(rowKey(e)))
  function copy(from: string, copyMinutes: boolean) {
    void act(() => run({ op: 'copyWeek', from, to: start, copyMinutes }))
  }
  return (
    <section className="panel">
      <div className="row between wrap time-heading">
        <h2>Weekly timesheet</h2>
        <div className="row actions wrap">
          <Button
            className="btn"
            disabled={busy || !!entries.length || !latest || latest.date < previous}
            title={
              entries.length
                ? 'Copy time into an empty week.'
                : 'Copy hours and notes from the previous week.'
            }
            onClick={() => copy(previous, true)}
          >
            <Copy />
            Copy previous week
          </Button>
          <Button
            className="btn"
            disabled={busy || !canCopyRows}
            title="Copy entries without hours from the most recent earlier timesheet."
            onClick={() => lastWeek && copy(lastWeek, false)}
          >
            Copy rows from last timesheet
          </Button>
          <Button
            className="btn primary"
            aria-expanded={adding}
            onClick={() => {
              setAssignment(internal)
              setAdding(!adding)
            }}
          >
            <Plus />
            Add row
          </Button>
        </div>
      </div>
      {error}
      {adding && (
        <form
          className="entry-form stack"
          onSubmit={(e) => {
            e.preventDefault()
            if (duplicate) return
            setAdded([...added, assignment])
            setAdding(false)
          }}
        >
          <div className="entry-fields">
            <AssignmentFields value={assignment} onChange={setAssignment} />
            <div className="row actions">
              <Button className="btn" type="button" onClick={() => setAdding(false)}>
                Cancel
              </Button>
              <Button className="btn primary" type="submit" disabled={duplicate}>
                Save row
              </Button>
            </div>
          </div>
          {duplicate && (
            <p className="small" role="status">
              This row is already in the timesheet.
            </p>
          )}
        </form>
      )}
      <div className="time-scroll">
        <table className="time-table matrix">
          <thead>
            <tr>
              <th scope="col">Client / Project</th>
              {days.map(({ iso, dayNum }) => (
                <th scope="col" key={iso} aria-current={iso === status.today ? 'date' : undefined}>
                  {dateLabel(iso, { weekday: 'short' })} {dayNum}
                </th>
              ))}
              <th scope="col">Row total</th>
            </tr>
          </thead>
          <tbody>
            {!rows.size && (
              <tr>
                <td colSpan={9} className="time-empty">
                  Add a row to start this timesheet or copy an earlier week.
                </td>
              </tr>
            )}
            {Array.from(order, (key) => {
              const row = rows.get(key)
              if (!row) return null
              const { client, project, service } = lookup(row.assignment)
              const title = (client?.name ?? 'Internal') + ' — ' + (project?.name ?? 'No project')
              const subtitle = service ? 'Service: ' + service.name : 'No service'
              const budget = row.assignment.projectId ? budgets.get(row.assignment.projectId) : undefined
              return (
                <tr key={key}>
                  <th scope="row">
                    {title}
                    <p className="small">{subtitle}</p>
                    {budget && <BudgetIndicator progress={budget} compact />}
                  </th>
                  {days.map(({ iso }) => (
                    <td key={iso}>
                      <TimeCell
                        date={iso}
                        label={title + ', ' + subtitle + ', ' + iso}
                        assignment={row.assignment}
                        entries={row.cells.get(iso) ?? []}
                      />
                    </td>
                  ))}
                  <td>
                    <strong>{formatHMM(total(Array.from(row.cells.values()).flat()))}</strong>
                  </td>
                </tr>
              )
            })}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Daily column totals</th>
              {days.map(({ iso }) => (
                <td key={iso}>{formatHMM(total(entries.filter((e) => e.date === iso)))}</td>
              ))}
              <td>
                <span className="small">Week total</span>
                <strong>{formatHMM(total(entries))}</strong>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="small matrix-help">
        Enter hours as 1:30, 1.5 or 1h 30m. Tab or press Enter to save. Escape cancels.
      </p>
    </section>
  )
}

function TimeCell({
  date,
  label,
  assignment,
  entries,
}: {
  date: string
  label: string
  assignment: Assignment
  entries: TimeEntry[]
}) {
  const { run } = useWorkspace()
  const { act, busy, error } = useTask()
  const [draft, setDraft] = useState<string>()
  const cancel = useRef(false)
  const entry = entries[0]
  const reason =
    entries.length > 1
      ? 'Several entries on this day. Open Day view to edit.'
      : entry?.invoiceId
        ? 'Billed on an invoice.'
        : ''
  const saved = entries.length > 1 ? total(entries) : (entry?.minutes ?? null)
  const minutes = draft === undefined ? saved : parseDurationMinutes(draft)
  function save() {
    if (cancel.current || reason || minutes === saved) {
      cancel.current = false
      setDraft(undefined)
      return
    }
    if (minutes === undefined) return
    const { clientId, projectId, serviceId } = assignment
    void act(async () => {
      if (entry) await run({ op: 'setTimeMinutes', id: entry.id, expectedRevision: entry.revision, minutes })
      else await run({ op: 'logTime', entry: { date, clientId, projectId, serviceId, minutes } })
      setDraft(undefined)
    })
  }
  return (
    <>
      <Input
        className="field"
        placeholder="0:00"
        aria-label={label}
        title={reason || label}
        aria-description={reason || undefined}
        readOnly={!!reason || busy}
        aria-invalid={minutes === undefined || !!error}
        value={draft ?? formatHMM(saved)}
        onValueChange={setDraft}
        onFocus={(e) => e.target.select()}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Escape') cancel.current = true
          if (e.key === 'Escape' || e.key === 'Enter') {
            e.preventDefault()
            e.currentTarget.blur()
          }
        }}
      />
      {minutes === undefined && (
        <p role="alert" className="cell-error">
          {durationError}
        </p>
      )}
      {error}
    </>
  )
}
