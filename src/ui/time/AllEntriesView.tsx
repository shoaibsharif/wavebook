import { useState } from 'react'
import { Button } from '@ui-sdk/react/button'
import { Checkbox, CheckboxIndicator } from '@ui-sdk/react/checkbox'
import { Check, Download } from 'lucide-react'
import { money } from '../../lib/invoice'
import { formatHMM } from '../../lib/time'
import type { TimeEntry, Workspace } from '../../lib/types'
import { FilterBar } from '../FilterBar'
import { saveFile } from '../shared'
import type { TimeSearch } from '../TimeTracking'
import { SelectField, useWorkspace } from '../Workspace'
import {
  dateLabel,
  EntryActions,
  entryStatus,
  EntryStatus,
  entryValue,
  statusLabels,
  total,
  type Lookup,
} from './DayView'
import { EntryForm } from './EntryForm'

export function filterEntries(
  entries: TimeEntry[],
  lookup: Lookup,
  { q, from, to, clientId, status }: TimeSearch,
) {
  const query = q?.trim().toLowerCase()
  return entries
    .filter((entry) => {
      if ((from && entry.date < from) || (to && entry.date > to)) return false
      if (clientId && (entry.clientId ?? 'internal') !== clientId) return false
      if (status && status !== 'all' && entryStatus(entry) !== status) return false
      if (!query) return true
      const { client, project, service } = lookup(entry)
      return [client?.name ?? 'Internal', project?.name, service?.name, entry.note].some((value) =>
        value?.toLowerCase().includes(query),
      )
    })
    .sort((a, b) => b.date.localeCompare(a.date))
}

export function canInvoice(entry: TimeEntry) {
  return !entry.invoiceId && entry.billable && (entry.minutes ?? 0) > 0
}

function csvField(value: string) {
  const safe = /^(?:[\t\r\n]|\s*[=+@-])/.test(value) ? "'" + value : value
  return '"' + safe.replaceAll('"', '""').replace(/\r\n?|\n/g, '\r\n') + '"'
}

export function exportEntries(entries: TimeEntry[], lookup: Lookup, billing: Workspace['billing']) {
  const rows = [['Date', 'Client', 'Project', 'Service', 'Note', 'Duration', 'Value', 'Currency', 'Status']]
  for (const entry of entries) {
    const { client, project, service } = lookup(entry)
    rows.push([
      entry.date,
      client?.name ?? 'Internal',
      project?.name ?? '',
      service?.name ?? '',
      entry.note,
      formatHMM(entry.minutes),
      (entryValue(entry, lookup, billing) / 100).toFixed(2),
      client?.currency ?? billing.defaultCurrency,
      statusLabels[entryStatus(entry)],
    ])
  }
  saveFile(
    'time-entries.csv',
    rows.map((row) => row.map(csvField).join(',')).join('\r\n') + '\r\n',
    'text/csv;charset=utf-8',
  )
}

type AllProps = {
  search: TimeSearch
  change: (patch: TimeSearch) => void
  entries: TimeEntry[]
  lookup: Lookup
  generate: (entries: TimeEntry[]) => void
  download: () => void
}

export function AllEntriesView({ search, change, entries, lookup, generate, download }: AllProps) {
  const { state, status } = useWorkspace()
  const [ids, setIds] = useState(new Set<string>())
  const [editing, setEditing] = useState<TimeEntry>()
  const eligible = entries.filter(canInvoice)
  const selected = eligible.filter((e) => ids.has(e.id))
  const sameClient = selected.every((e) => e.clientId === selected[0].clientId)
  const all = !!eligible.length && selected.length === eligible.length
  const { q, from, to, clientId } = search
  function filter(patch: TimeSearch) {
    setIds(new Set())
    change(patch)
  }
  return (
    <section className="panel">
      <FilterBar
        today={status.today}
        weekStart={state.billing.weekStart}
        query={q ?? ''}
        placeholder="Search time entries"
        onQuery={(value) => filter({ q: value || undefined })}
        range={{ start: from ?? '', end: to ?? '' }}
        onRange={({ start, end }) => filter({ from: start || undefined, to: end || undefined })}
        activeFilters={Number(!!clientId) + Number(!!search.status && search.status !== 'all')}
        onClear={() =>
          filter({ q: undefined, from: undefined, to: undefined, clientId: undefined, status: undefined })
        }
        filters={
          <>
            <SelectField<string>
              label="Client"
              value={clientId ?? ''}
              onChange={(id) => filter({ clientId: id || undefined })}
              options={{
                '': 'All clients',
                internal: 'Internal',
                ...Object.fromEntries(state.clients.map((c) => [c.id, c.name])),
              }}
            />
            <SelectField
              label="Status"
              value={search.status ?? 'all'}
              options={{ all: 'All', ...statusLabels }}
              onChange={(status) => filter({ status: status === 'all' ? undefined : status })}
            />
          </>
        }
        actions={
          <Button className="btn" onClick={download}>
            <Download />
            Export CSV
          </Button>
        }
      />
      {from && to && from > to && (
        <p className="warning" role="alert">
          Start Date must be on or before End Date.
        </p>
      )}
      {selected.length > 0 && (
        <div className="row between wrap action-strip">
          <strong>
            {selected.length} selected · {formatHMM(total(selected))}
          </strong>
          {!sameClient && <span>Select entries for just one client to generate an invoice.</span>}
          <Button className="btn primary" disabled={!sameClient} onClick={() => generate(selected)}>
            Generate invoice for selected
          </Button>
        </div>
      )}
      <div className="time-scroll">
        <table className="time-table all-entries">
          <thead>
            <tr>
              <th scope="col">
                <Checkbox
                  className="wb-checkbox"
                  aria-label="Select all eligible entries"
                  disabled={!eligible.length}
                  checked={all || (selected.length ? 'indeterminate' : false)}
                  onCheckedChange={(next) => setIds(new Set(next === true ? eligible.map((e) => e.id) : []))}
                >
                  <CheckboxIndicator>
                    <Check size={15} />
                  </CheckboxIndicator>
                </Checkbox>
              </th>
              {['Date', 'Client / Project', 'Service / Note', 'Duration', 'Value', 'Status', 'Actions'].map(
                (label) => (
                  <th key={label} scope="col">
                    {label}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {!entries.length && (
              <tr>
                <td colSpan={8} className="time-empty">
                  No matching time entries.
                </td>
              </tr>
            )}
            {entries.map((entry) => {
              const { id, date } = entry
              const { client, project, service } = lookup(entry)
              const name = client?.name ?? 'Internal'
              if (editing?.id === id && !entry.invoiceId)
                return (
                  <tr key={id}>
                    <td colSpan={8}>
                      <EntryForm entry={editing} date={date} close={() => setEditing(undefined)} />
                    </td>
                  </tr>
                )
              return (
                <tr key={id}>
                  <td>
                    <Checkbox
                      className="wb-checkbox"
                      aria-label={'Select ' + name + ' on ' + date}
                      checked={ids.has(id) && canInvoice(entry)}
                      disabled={!canInvoice(entry)}
                      onCheckedChange={(checked) => {
                        const next = new Set(ids)
                        if (checked === true) next.add(id)
                        else next.delete(id)
                        setIds(next)
                      }}
                    >
                      <CheckboxIndicator>
                        <Check size={15} />
                      </CheckboxIndicator>
                    </Checkbox>
                  </td>
                  <td>{dateLabel(date, { month: 'short', day: 'numeric', year: 'numeric' })}</td>
                  <td>
                    <strong>{name}</strong>
                    <p className="small">{project?.name ?? 'No project'}</p>
                  </td>
                  <td>
                    {service?.name ?? 'No service'}
                    <p className="small time-note">{entry.note}</p>
                  </td>
                  <td>{formatHMM(entry.minutes) || '—'}</td>
                  <td>
                    {money(
                      entryValue(entry, lookup, state.billing),
                      client?.currency ?? state.billing.defaultCurrency,
                    )}
                  </td>
                  <td>
                    <EntryStatus entry={entry} />
                  </td>
                  <td>
                    <EntryActions entry={entry} edit={() => setEditing(entry)} />
                  </td>
                </tr>
              )
            })}
          </tbody>
          <tfoot>
            <tr>
              <th colSpan={4} scope="row">
                Total unbilled
              </th>
              <td colSpan={4}>{formatHMM(total(eligible))}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  )
}
