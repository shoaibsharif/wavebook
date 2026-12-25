import { useState } from 'react'
import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import { Textarea } from '@ui-sdk/react/textarea'
import { projectBudgetProgress } from '../../lib/clients'
import { formatHMM, parseDurationMinutes } from '../../lib/time'
import type { TimeEntry, ActiveTimer } from '../../lib/types'
import { Checkbox, useTask } from '../shared'
import { SelectField, useWorkspace } from '../Workspace'

export type Assignment = Pick<TimeEntry, 'clientId' | 'projectId' | 'serviceId'>
export const internal: Assignment = { clientId: null, projectId: null, serviceId: null }
export const durationError = 'Enter a duration like 1:30, 1.5 or 1h 30m, or leave it blank.'

function options(items: { id: string; name: string; archived: boolean }[], current: string | null) {
  return Object.fromEntries(
    items.filter((item) => !item.archived || item.id === current).map((item) => [item.id, item.name]),
  )
}

export function AssignmentFields({
  value,
  onChange,
}: {
  value: Assignment
  onChange: (assignment: Assignment) => void
}) {
  const { state } = useWorkspace()
  const { clientId, projectId, serviceId } = value
  const projects = state.projects.filter((project) => project.clientId === clientId)
  return (
    <>
      <SelectField<string>
        label="Client"
        value={clientId ?? ''}
        options={{ '': 'Internal', ...options(state.clients, clientId) }}
        onChange={(id) => onChange({ clientId: id || null, projectId: null, serviceId })}
      />
      <SelectField<string>
        label="Project"
        value={projectId ?? ''}
        options={{ '': 'No project', ...options(projects, projectId) }}
        onChange={(id) => onChange({ clientId, projectId: id || null, serviceId })}
      />
      <SelectField<string>
        label="Service"
        value={serviceId ?? ''}
        options={{ '': 'No service', ...options(state.services, serviceId) }}
        onChange={(id) => onChange({ clientId, projectId, serviceId: id || null })}
      />
    </>
  )
}

type FormProps = { close: () => void } & (
  | { date: string; entry?: TimeEntry; timer?: never }
  | { timer: ActiveTimer; date?: never; entry?: never }
)

export function EntryForm({ entry, timer, date, close }: FormProps) {
  const { state, run } = useWorkspace()
  const { act, busy, error } = useTask()
  const initial = timer ?? entry
  const [assignment, setAssignment] = useState<Assignment>(initial ?? internal)
  const [billable, setBillable] = useState(initial?.billable ?? true)
  const [duration, setDuration] = useState(formatHMM(entry?.minutes ?? null))
  const [note, setNote] = useState(initial?.note ?? '')
  const minutes = parseDurationMinutes(duration)
  const selectedProject = assignment.projectId
    ? state.projects.find((p) => p.id === assignment.projectId)
    : undefined
  const budget =
    selectedProject && selectedProject.budgetType !== 'none'
      ? projectBudgetProgress(selectedProject, state)
      : null
  async function save() {
    const { clientId, projectId, serviceId } = assignment
    const details = { clientId, projectId, serviceId, billable, note }
    if (timer) await run({ op: 'setTimer', timer: { ...timer, ...details } })
    else if (minutes !== undefined) {
      const next = { ...details, date, minutes }
      await run(
        entry
          ? { op: 'updateTime', id: entry.id, expectedRevision: entry.revision, entry: next }
          : { op: 'logTime', entry: next },
      )
    }
    close()
  }
  return (
    <form
      className="entry-form stack"
      onSubmit={(e) => {
        e.preventDefault()
        if (minutes !== undefined) void act(save)
      }}
    >
      <div className="entry-fields">
        <AssignmentFields
          value={assignment}
          onChange={(next) => {
            if (next.serviceId !== assignment.serviceId)
              setBillable(state.services.find((s) => s.id === next.serviceId)?.billable ?? true)
            setAssignment(next)
          }}
        />
        {!timer && (
          <label>
            Duration
            <Input
              className="field"
              placeholder="0:00"
              value={duration}
              aria-invalid={minutes === undefined}
              onValueChange={setDuration}
            />
          </label>
        )}
      </div>
      {budget && (
        <p className={'small budget-hint ' + (budget.over ? 'over' : budget.near ? 'near' : '')}>
          Project budget: {budget.summary}
        </p>
      )}
      {minutes === undefined && (
        <p role="alert" className="warning">
          {durationError}
        </p>
      )}
      <label>
        Note
        <Textarea className="field" rows={2} maxLength={10000} value={note} onValueChange={setNote} />
      </label>
      {error}
      <div className="row between wrap">
        <label className="choice">
          <Checkbox checked={billable} onChange={setBillable} /> Billable
        </label>
        <div className="row">
          <Button type="button" className="btn" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" className="btn primary" disabled={busy || minutes === undefined}>
            {timer ? 'Save details' : entry ? 'Save changes' : 'Save entry'}
          </Button>
        </div>
      </div>
    </form>
  )
}
