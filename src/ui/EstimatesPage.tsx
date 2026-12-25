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
import { Plus, Trash2 } from 'lucide-react'
import {
  buildInitialEstimateDesign,
  estimateDisplayStatus,
  estimateExpiryNote,
  money,
  type EstimateDisplayStatus,
} from '../lib/invoice'
import type { Estimate } from '../lib/types'
import { Modal } from './Account'
import { FilterBar } from './FilterBar'
import { DownloadEstimate, EstimateStatusBadge } from './InvoiceSheet'
import { useTask } from './shared'
import { dateLabel } from './time/DayView'
import { SelectField, useWorkspace } from './Workspace'

export type EstimateFilterStatus = EstimateDisplayStatus | 'all'
export type EstimateSearch = {
  q?: string
  from?: string
  to?: string
  clientId?: string
  status?: EstimateFilterStatus
  currency?: string
}

function NewEstimate({ close }: { close: () => void }) {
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
    const design = buildInitialEstimateDesign({
      client,
      billing: state.billing,
      today,
      lineItems: [
        { id: crypto.randomUUID(), title: '', description: '', quantity: 1, unit: '', rateCents: 0 },
      ],
    })
    const { id: estimateId } = await run({
      op: 'draftEstimate',
      clientId: client.id,
      design,
    })
    await navigate({ to: '/invoices/estimates/$estimateId', params: { estimateId } })
  }
  return (
    <Modal title="New estimate" onClose={close}>
      <div className="stack">
        {clients.length ? (
          <>
            <SelectField
              label="Client"
              value={id}
              options={{ '': 'Choose client', ...Object.fromEntries(clients.map((c) => [c.id, c.name])) }}
              onChange={setId}
            />
            {error}
            <div className="row between">
              <Button className="btn" onClick={close}>
                Cancel
              </Button>
              <Button className="btn primary" disabled={busy || !client} onClick={() => act(create)}>
                Create draft estimate
              </Button>
            </div>
          </>
        ) : (
          <>
            <p>Add a client to start your estimate.</p>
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

const dateStyle = { month: 'short', day: 'numeric', year: 'numeric' } as const

function EstimateRow({
  estimate: e,
  today,
  busy,
  onDelete,
}: {
  estimate: Estimate
  today: string
  busy: boolean
  onDelete: (estimate: Estimate) => void
}) {
  const status = estimateDisplayStatus(e, today)
  const date = e.design.issueDate || e.sentAt?.slice(0, 10)
  const validUntil = e.design.dueDate
  const link = { to: '/invoices/estimates/$estimateId', params: { estimateId: e.id } } as const
  const label = e.number || e.design.customNumber || 'draft estimate'
  const canDelete = e.status === 'draft' && !e.number && !e.convertedInvoiceId
  return (
    <tr>
      <td>
        <Link className="text-link" {...link}>
          {e.number || e.design.customNumber || 'Draft estimate'}
        </Link>
        <div>{e.client || e.design.billTo.split('\n')[0] || 'No client'}</div>
      </td>
      <td>
        {date ? dateLabel(date, dateStyle) : '—'}
        <div className={'small ' + (status === 'expired' ? 'overdue' : status)}>
          {status === 'invoiced'
            ? 'Converted to invoice'
            : status === 'accepted' && e.respondedAt
              ? 'Accepted ' + dateLabel(e.respondedAt.slice(0, 10), dateStyle)
              : validUntil
                ? 'Valid until ' +
                  dateLabel(validUntil, dateStyle) +
                  (status === 'draft' ? '' : ' · ' + estimateExpiryNote(e, today))
                : 'No expiry date'}
        </div>
      </td>
      <td>
        <EstimateStatusBadge status={status} />
      </td>
      <td>
        <strong>{money(e.amountCents, e.currency)}</strong>
      </td>
      <td>
        <div className="row actions">
          <Link className="text-link" {...link}>
            {status === 'draft' ? 'Edit draft' : 'View'}
          </Link>
          <DownloadEstimate estimate={e} today={today} compact />
          {canDelete && (
            <Button
              className="icon invoice-delete"
              disabled={busy}
              aria-label={'Delete ' + label}
              title="Discard draft estimate"
              onClick={() => onDelete(e)}
            >
              <Trash2 size={16} />
            </Button>
          )}
        </div>
      </td>
    </tr>
  )
}

export function EstimatesPage({
  statuses,
  search,
  change,
  switcher,
}: {
  statuses: Record<EstimateFilterStatus, string>
  search: EstimateSearch
  change: (patch: EstimateSearch) => void
  switcher?: ReactNode
}) {
  const {
    state,
    run,
    status: { today },
  } = useWorkspace()
  const [creating, setCreating] = useState(false)
  const { act, busy, error } = useTask()
  const [ask] = useState(() => createConfirm<{ action: string; description: string }>())
  const { estimates, billing } = state

  async function remove(estimate: Estimate) {
    if (
      await ask({
        action: 'Discard draft',
        description: 'This will permanently delete the draft estimate. This cannot be undone.',
      })
    ) {
      await run({ op: 'deleteEstimate', id: estimate.id, expectedRevision: estimate.revision })
    }
  }

  const { from = '', to = '', q = '', status = 'all', clientId = '' } = search
  const clientFiltered = clientId ? estimates.filter((e) => e.clientId === clientId) : estimates
  const currencyPool = clientFiltered.length ? clientFiltered : estimates
  const currencies = [...new Set(currencyPool.map((e) => e.currency))]
  const currency =
    [search.currency, billing.defaultCurrency].find((c) => c && currencies.includes(c)) ??
    currencies[0] ??
    billing.defaultCurrency
  const query = q.toLowerCase().trim()
  const filtered = estimates.filter((e) => {
    const date = e.design.issueDate || e.sentAt?.slice(0, 10) || ''
    if (
      e.currency !== currency ||
      (clientId && clientId !== e.clientId) ||
      (from && date < from) ||
      (to && (!date || date > to))
    )
      return false
    return (
      !query ||
      [
        e.number,
        e.design.customNumber,
        e.client,
        e.design.billTo,
        e.design.poNumber,
        ...e.design.lineItems.map((l) => l.title),
      ].some((v) => v?.toLowerCase().includes(query))
    )
  })
  const visible = filtered
    .filter((e) => status === 'all' || estimateDisplayStatus(e, today) === status)
    .reverse()

  function selectStatus(value: EstimateFilterStatus) {
    change({ status: value === 'all' ? undefined : value })
  }

  return (
    <>
      <div className="page-head">
        <h1>Estimates</h1>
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
            <Plus /> New estimate
          </Button>
        </div>
      </div>
      {switcher}
      <div className="invoice-kpis">
        {(['sent', 'accepted', 'draft', 'invoiced'] as const).map((key) => {
          const group = filtered.filter((e) => estimateDisplayStatus(e, today) === key)
          const totalCents = group.reduce((sum, e) => sum + e.amountCents, 0)
          return (
            <Button
              key={key}
              className={
                'panel ' + (group.length && (key === 'accepted' || key === 'invoiced') ? 'paid' : '')
              }
              aria-pressed={status === key}
              onClick={() => selectStatus(key === status ? 'all' : key)}
            >
              <span className="row between">
                {statuses[key]}
                <span>{group.length}</span>
              </span>
              <strong>{money(totalCents, currency)}</strong>
            </Button>
          )
        })}
      </div>
      <section className="panel invoice-list">
        {error}
        <FilterBar
          today={today}
          weekStart={billing.weekStart}
          range={{ start: from, end: to }}
          onRange={({ start, end }) => change({ from: start || undefined, to: end || undefined })}
          placeholder="Search estimates"
          query={q}
          onQuery={(q) => change({ q: q || undefined })}
          activeFilters={Number(!!clientId) + Number(status !== 'all')}
          onClear={() =>
            change({ from: undefined, to: undefined, q: undefined, status: undefined, clientId: undefined })
          }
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
                <th>Estimate # / Client</th>
                <th>Date / Valid until</th>
                <th>Status</th>
                <th>Amount</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((e) => (
                <EstimateRow
                  key={e.id}
                  estimate={e}
                  today={today}
                  busy={busy}
                  onDelete={(est) => act(() => remove(est))}
                />
              ))}
            </tbody>
          </table>
        ) : (
          <p className="time-empty">
            {estimates.length
              ? 'No estimates match these filters.'
              : 'No estimates yet. Create an estimate to share a quote and convert it into an invoice.'}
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
      {creating && <NewEstimate close={() => setCreating(false)} />}
    </>
  )
}
