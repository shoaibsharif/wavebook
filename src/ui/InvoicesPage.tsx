import { useState } from 'react'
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
import { Clock3, Copy, Plus, Trash2 } from 'lucide-react'
import {
  buildInitialDesign,
  invoiceDisplayStatus,
  invoiceDueNote,
  money,
  type InvoiceDisplayStatus,
} from '../lib/invoice'
import type { Invoice } from '../lib/types'
import { Modal } from './Account'
import { FilterBar } from './FilterBar'
import { DownloadInvoice, StatusBadge } from './InvoiceSheet'
import { useTask } from './shared'
import { dateLabel, entryLookup } from './time/DayView'
import { GenerateInvoiceModal } from './time/GenerateInvoiceModal'
import { SelectField, useWorkspace } from './Workspace'

type Status = InvoiceDisplayStatus | 'outstanding' | 'all'
export type InvoiceSearch = {
  q?: string
  from?: string
  to?: string
  clientId?: string
  status?: Status
  currency?: string
}

function NewInvoice({ close }: { close: () => void }) {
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
    const design = buildInitialDesign({
      client,
      billing: state.billing,
      today,
      lineItems: [
        { id: crypto.randomUUID(), title: '', description: '', quantity: 1, unit: '', rateCents: 0 },
      ],
    })
    const { id } = await run({
      op: 'draftInvoice',
      clientId: client.id,
      design: { ...design, title: 'INVOICE' },
    })
    await navigate({ to: '/invoices/$invoiceId', params: { invoiceId: id } })
  }
  return (
    <Modal title="New invoice" onClose={close}>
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
                Create draft invoice
              </Button>
            </div>
          </>
        ) : (
          <>
            <p>Add a client to start your invoice.</p>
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

function matches(invoice: Invoice, status: Status, today: string) {
  if (status === 'all') return true
  if (status === 'outstanding') return invoice.status === 'issued' && invoice.balanceDueCents > 0
  return invoiceDisplayStatus(invoice, today) === status
}
const dateStyle = { month: 'short', day: 'numeric', year: 'numeric' } as const
function InvoiceRow({
  invoice: i,
  today,
  busy,
  onDuplicate,
  onDelete,
}: {
  invoice: Invoice
  today: string
  busy: boolean
  onDuplicate: (invoice: Invoice) => void
  onDelete: (invoice: Invoice) => void
}) {
  const status = invoiceDisplayStatus(i, today)
  const issued = i.design.issueDate || i.issuedAt?.slice(0, 10)
  const due = i.design.dueDate
  const link = { to: '/invoices/$invoiceId', params: { invoiceId: i.id } } as const
  const label = i.number || i.design.customNumber || 'draft invoice'
  return (
    <tr>
      <td>
        <Link className="text-link" {...link}>
          {i.number || i.design.customNumber || 'Draft invoice'}
        </Link>
        <div>{i.client || i.design.billTo.split('\n')[0] || 'No client'}</div>
      </td>
      <td>
        {issued ? dateLabel(issued, dateStyle) : '—'}
        <div className={'small ' + status}>
          {i.paidAt
            ? 'Paid ' + dateLabel(i.paidAt.slice(0, 10), dateStyle)
            : due
              ? 'Due ' +
                dateLabel(due, dateStyle) +
                (status === 'draft' ? '' : ' · ' + invoiceDueNote(i, today))
              : 'No due date'}
        </div>
      </td>
      <td>
        <StatusBadge status={status} />
      </td>
      <td>
        <strong>{money(i.amountCents, i.currency)}</strong>
        {i.paidTotalCents > 0 && i.balanceDueCents > 0 && (
          <div className="small">{money(i.balanceDueCents, i.currency)} due</div>
        )}
      </td>
      <td>
        <div className="row actions">
          <Link className="text-link" {...link}>
            {status === 'draft' ? 'Edit draft' : 'View'}
          </Link>
          <DownloadInvoice invoice={i} today={today} compact />
          <Button
            className="icon"
            disabled={busy}
            aria-label={'Duplicate ' + label}
            title="Duplicate invoice"
            onClick={() => onDuplicate(i)}
          >
            <Copy size={16} />
          </Button>
          <Button
            className="icon invoice-delete"
            disabled={busy}
            aria-label={'Delete ' + label}
            title="Delete invoice"
            onClick={() => onDelete(i)}
          >
            <Trash2 size={16} />
          </Button>
        </div>
      </td>
    </tr>
  )
}

export function InvoicesPage({
  statuses,
  search,
  change,
}: {
  statuses: Record<Status, string>
  search: InvoiceSearch
  change: (patch: InvoiceSearch) => void
}) {
  const {
    state,
    run,
    status: { today },
  } = useWorkspace()
  const navigate = useNavigate()
  const [modal, setModal] = useState<'new' | 'time'>()
  const { act, busy, error } = useTask()
  const [ask] = useState(() => createConfirm<{ action: string; description: string }>())
  const { invoices, billing } = state
  async function duplicate(invoice: Invoice) {
    const { id } = await run({ op: 'duplicateInvoice', id: invoice.id })
    await navigate({ to: '/invoices/$invoiceId', params: { invoiceId: id } })
  }
  async function remove(invoice: Invoice) {
    const isDraft = invoice.status === 'draft'
    const label = invoice.number ? `invoice ${invoice.number}` : 'this invoice'
    const description = isDraft
      ? 'This will delete the draft and release any billed time entries. This cannot be undone.'
      : invoice.payments.length > 0 || invoice.sentAt
        ? `${invoice.payments.length > 0 && !invoice.paidAt ? 'This invoice has recorded payments.' : `This invoice has already been marked ${invoice.paidAt ? 'paid' : 'sent'}.`} Deleting ${label} permanently removes it, removes any recorded payments, revokes any active share link, and releases any billed time entries. This cannot be undone.`
        : `This will permanently delete ${label} and release any billed time entries. This cannot be undone.`
    if (await ask({ action: isDraft ? 'Discard draft' : 'Delete invoice', description })) {
      await run({ op: 'discardInvoice', id: invoice.id, expectedRevision: invoice.revision })
    }
  }
  const currencies = [...new Set(invoices.map((i) => i.currency))]
  const currency =
    [search.currency, billing.defaultCurrency].find((c) => c && currencies.includes(c)) ??
    currencies[0] ??
    billing.defaultCurrency
  const { from = '', to = '', q = '', status = 'all', clientId = '' } = search
  const query = q.toLowerCase().trim()
  const filtered = invoices.filter((i) => {
    const date = i.design.issueDate || i.issuedAt?.slice(0, 10) || ''
    if (
      i.currency !== currency ||
      (clientId && clientId !== i.clientId) ||
      (from && date < from) ||
      (to && (!date || date > to))
    )
      return false
    return (
      !query ||
      [
        i.number,
        i.design.customNumber,
        i.client,
        i.design.billTo,
        i.design.poNumber,
        ...i.design.lineItems.map((l) => l.title),
      ].some((v) => v?.toLowerCase().includes(query))
    )
  })
  const visible = filtered.filter((i) => matches(i, status, today)).reverse()
  function selectStatus(value: Status) {
    change({ status: value === 'all' ? undefined : value })
  }
  return (
    <>
      <div className="page-head">
        <h1>Invoices</h1>
        <div className="row wrap invoice-create">
          {currencies.length > 1 && (
            <SelectField
              label="Currency"
              value={currency}
              options={Object.fromEntries(currencies.map((c) => [c, c]))}
              onChange={(currency) => change({ currency })}
            />
          )}
          <Button className="btn" onClick={() => setModal('time')}>
            <Clock3 /> From unbilled time
          </Button>
          <Button className="btn primary" onClick={() => setModal('new')}>
            <Plus /> New invoice
          </Button>
        </div>
      </div>
      <div className="invoice-kpis">
        {(['overdue', 'outstanding', 'draft', 'paid'] as const).map((key) => {
          const group = filtered.filter((i) => matches(i, key, today))
          const partialCount =
            key === 'paid'
              ? filtered.filter((i) => i.status === 'issued' && i.paidTotalCents > 0 && i.balanceDueCents > 0)
                  .length
              : 0
          const totalCents =
            key === 'paid'
              ? filtered.filter((i) => i.status === 'issued').reduce((sum, i) => sum + i.paidTotalCents, 0)
              : key === 'draft'
                ? group.reduce((sum, i) => sum + i.amountCents, 0)
                : group.reduce((sum, i) => sum + i.balanceDueCents, 0)
          const countLabel =
            key === 'paid' && partialCount > 0
              ? group.length
                ? `${group.length} · ${partialCount} partial`
                : `${partialCount} partial`
              : String(group.length)
          return (
            <Button
              key={key}
              className={'panel ' + (group.length || totalCents > 0 ? key : '')}
              aria-pressed={status === key}
              onClick={() => selectStatus(key === status ? 'all' : key)}
            >
              <span className="row between">
                {statuses[key]}
                <span>{countLabel}</span>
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
          placeholder="Search invoices"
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
                <th>Invoice # / Client</th>
                <th>Issue / Due date</th>
                <th>Status</th>
                <th>Amount</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((i) => (
                <InvoiceRow
                  key={i.id}
                  invoice={i}
                  today={today}
                  busy={busy}
                  onDuplicate={(inv) => act(() => duplicate(inv))}
                  onDelete={(inv) => act(() => remove(inv))}
                />
              ))}
            </tbody>
          </table>
        ) : (
          <p className="time-empty">
            {invoices.length
              ? 'No invoices match these filters.'
              : 'No invoices yet. Create a new invoice or start from unbilled time.'}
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
      {modal === 'new' && <NewInvoice close={() => setModal(undefined)} />}
      {modal === 'time' && (
        <GenerateInvoiceModal selected={[]} lookup={entryLookup(state)} close={() => setModal(undefined)} />
      )}
    </>
  )
}
