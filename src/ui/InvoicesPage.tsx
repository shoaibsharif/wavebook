import { useEffect, useRef, useState } from 'react'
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
import { Checkbox, CheckboxIndicator } from '@ui-sdk/react/checkbox'
import { Check, Clock3, Copy, Download, Minus, Plus, Trash2, X } from 'lucide-react'
import {
  buildInitialDesign,
  invoiceDisplayStatus,
  invoiceDueNote,
  invoicePaymentSummary,
  money,
  type InvoiceDisplayStatus,
} from '../lib/invoice'
import type { Invoice } from '../lib/types'
import { sanitizeFilenameSegment } from '../lib/zip'
import { Modal } from './Account'
import { FilterBar } from './FilterBar'
import { deletePrompt } from './InvoiceEditor'
import { DownloadInvoice, StatusBadge } from './InvoiceSheet'
import { saveFile, useTask } from './shared'
import { dateLabel, entryLookup } from './time/DayView'
import { GenerateInvoiceModal } from './time/GenerateInvoiceModal'
import { SelectField, useWorkspace } from './Workspace'

type Status = InvoiceDisplayStatus | 'outstanding' | 'collected' | 'all'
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
  const payment = invoicePaymentSummary(invoice)
  if (status === 'outstanding') return invoice.status === 'issued' && payment.state !== 'paid'
  if (status === 'partial') return payment.state === 'partial'
  if (status === 'collected') return invoice.status === 'issued' && invoice.paidTotalCents > 0
  return invoiceDisplayStatus(invoice, today) === status
}
const dateStyle = { month: 'short', day: 'numeric', year: 'numeric' } as const
function InvoiceRow({
  invoice: i,
  today,
  busy,
  selected,
  onSelect,
  onDuplicate,
  onDelete,
}: {
  invoice: Invoice
  today: string
  busy: boolean
  selected: boolean
  onSelect: (checked: boolean) => void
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
      <td className="col-select">
        <Checkbox
          className="wb-checkbox"
          aria-label={'Select ' + label}
          checked={selected}
          onCheckedChange={(next) => onSelect(next === true)}
        >
          <CheckboxIndicator>
            <Check size={15} />
          </CheckboxIndicator>
        </Checkbox>
      </td>
      <td className="col-invoice">
        <Link className="text-link" {...link}>
          {i.number || i.design.customNumber || 'Draft invoice'}
        </Link>
        <div>{i.client || i.design.billTo.split('\n')[0] || 'No client'}</div>
      </td>
      <td className="col-dates">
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
      <td className="col-status">
        <StatusBadge status={status} />
      </td>
      <td className="col-amount">
        <strong>{money(i.amountCents, i.currency)}</strong>
        {i.paidTotalCents > 0 && i.balanceDueCents > 0 && (
          <div className="small">{money(i.balanceDueCents, i.currency)} due</div>
        )}
      </td>
      <td className="col-actions">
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
  switcher,
}: {
  statuses: Record<Status, string>
  search: InvoiceSearch
  change: (patch: InvoiceSearch) => void
  switcher?: React.ReactNode
}) {
  const {
    state,
    run,
    status: { today },
  } = useWorkspace()
  const navigate = useNavigate()
  const [modal, setModal] = useState<'new' | 'time'>()
  const [selectedIds, setSelectedIds] = useState(() => new Set<string>())
  const [zipProgress, setZipProgress] = useState<{ done: number; total: number } | null>(null)
  const [zipWarning, setZipWarning] = useState('')
  const zipAbort = useRef<AbortController | null>(null)
  useEffect(() => () => zipAbort.current?.abort(), [])
  const { act, busy, error } = useTask()
  const [ask] = useState(() => createConfirm<{ action: string; description: string }>())
  const { invoices, billing } = state
  async function duplicate(invoice: Invoice) {
    const { id } = await run({ op: 'duplicateInvoice', id: invoice.id })
    await navigate({ to: '/invoices/$invoiceId', params: { invoiceId: id } })
  }
  async function remove(invoice: Invoice) {
    if (await ask(deletePrompt(invoice))) {
      await run({ op: 'discardInvoice', id: invoice.id, expectedRevision: invoice.revision })
    }
  }
  const { from = '', to = '', q = '', status = 'all', clientId = '' } = search
  const clientFiltered = clientId ? invoices.filter((i) => i.clientId === clientId) : invoices
  const currencyPool = clientFiltered.length ? clientFiltered : invoices
  const currencies = [...new Set(currencyPool.map((i) => i.currency))]
  const currency =
    [search.currency, billing.defaultCurrency].find((c) => c && currencies.includes(c)) ??
    currencies[0] ??
    billing.defaultCurrency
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
  // Only export invoices currently visible under active filters so hidden rows are never exported silently.
  const selected = visible.filter((i) => selectedIds.has(i.id))
  const allSelected = visible.length > 0 && selected.length === visible.length

  function filterChange(patch: InvoiceSearch) {
    setSelectedIds(new Set())
    change(patch)
  }

  function selectStatus(value: Status) {
    filterChange({ status: value === 'all' ? undefined : value })
  }

  async function downloadZip(targets: Invoice[]) {
    if (!targets.length || zipProgress) return
    const controller = new AbortController()
    zipAbort.current = controller
    setZipWarning('')
    setZipProgress({ done: 0, total: targets.length })
    try {
      const { bulkInvoicesZip } = await import('../lib/download')
      const res = await bulkInvoicesZip(targets, today, {
        signal: controller.signal,
        onProgress: (done, total) => setZipProgress({ done, total }),
      })
      if (res.cancelled) return
      if (res.zip) {
        const filteredClient = clientId ? state.clients.find((c) => c.id === clientId)?.name : undefined
        const slug = filteredClient ? sanitizeFilenameSegment(filteredClient) : ''
        const archiveName = slug ? `invoices-${slug}-${today}.zip` : `invoices-${today}.zip`
        saveFile(archiveName, res.zip, 'application/zip')
      }
      if (res.failed.length > 0) {
        const names = res.failed.map((f) => f.label).join(', ')
        setZipWarning(
          res.succeeded > 0
            ? `Downloaded ${res.succeeded} PDF${res.succeeded === 1 ? '' : 's'}. Skipped ${res.failed.length} that failed to render: ${names}.`
            : `Could not generate PDFs for: ${names}.`,
        )
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setZipWarning(err instanceof Error ? err.message : 'Could not prepare the ZIP download.')
      }
    } finally {
      zipAbort.current = null
      setZipProgress(null)
    }
  }

  function cancelZip() {
    zipAbort.current?.abort()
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
              onChange={(currency) => filterChange({ currency })}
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
      {switcher}
      <div className="invoice-kpis">
        {(['overdue', 'outstanding', 'draft', 'collected'] as const).map((key) => {
          const group = filtered.filter((i) => matches(i, key, today))
          const partialCount =
            key === 'collected' ? group.filter((i) => invoicePaymentSummary(i).state === 'partial').length : 0
          const totalCents =
            key === 'collected'
              ? group.reduce((sum, i) => sum + i.paidTotalCents, 0)
              : key === 'draft'
                ? group.reduce((sum, i) => sum + i.amountCents, 0)
                : group.reduce((sum, i) => sum + i.balanceDueCents, 0)
          const countLabel =
            key === 'collected' && partialCount > 0
              ? `${group.length} · ${partialCount} partial`
              : String(group.length)
          return (
            <Button
              key={key}
              className={'panel ' + (group.length ? key : '')}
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
        {zipWarning && (
          <p className="warning" role="alert" style={{ margin: '16px 26px 0' }}>
            {zipWarning}
          </p>
        )}
        <FilterBar
          today={today}
          weekStart={billing.weekStart}
          range={{ start: from, end: to }}
          onRange={({ start, end }) => filterChange({ from: start || undefined, to: end || undefined })}
          placeholder="Search invoices"
          query={q}
          onQuery={(q) => filterChange({ q: q || undefined })}
          activeFilters={Number(!!clientId) + Number(status !== 'all')}
          onClear={() =>
            filterChange({
              from: undefined,
              to: undefined,
              q: undefined,
              status: undefined,
              clientId: undefined,
            })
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
                onChange={(v) => filterChange({ clientId: v || undefined })}
              />
            </>
          }
          actions={
            <Button
              className="btn"
              disabled={!visible.length || !!zipProgress}
              onClick={() => void downloadZip(visible)}
            >
              <Download size={17} />
              Download ZIP
            </Button>
          }
        />
        {(selected.length > 0 || zipProgress) && (
          <div className="row between wrap action-strip">
            {zipProgress ? (
              <>
                <strong role="status" aria-live="polite">
                  Preparing PDF {Math.min(zipProgress.done + 1, zipProgress.total)} of {zipProgress.total}…
                </strong>
                <Button className="btn" onClick={cancelZip}>
                  <X size={16} />
                  Cancel
                </Button>
              </>
            ) : (
              <>
                <strong>
                  {selected.length} invoice{selected.length === 1 ? '' : 's'} selected
                </strong>
                <div className="row actions wrap">
                  <Button className="btn" onClick={() => setSelectedIds(new Set())}>
                    Clear
                  </Button>
                  <Button className="btn primary" onClick={() => void downloadZip(selected)}>
                    <Download size={16} />
                    Download PDFs (.zip)
                  </Button>
                </div>
              </>
            )}
          </div>
        )}
        {visible.length ? (
          <table className="time-table invoices-table selectable">
            <thead>
              <tr>
                <th className="col-select" scope="col">
                  <Checkbox
                    className="wb-checkbox"
                    aria-label="Select all visible invoices"
                    checked={allSelected || (selected.length > 0 ? 'indeterminate' : false)}
                    onCheckedChange={(next) =>
                      setSelectedIds(new Set(next === true ? visible.map((i) => i.id) : []))
                    }
                  >
                    <CheckboxIndicator>
                      {selected.length > 0 && !allSelected ? <Minus size={15} /> : <Check size={15} />}
                    </CheckboxIndicator>
                  </Checkbox>
                </th>
                <th className="col-invoice" scope="col">
                  Invoice # / Client
                </th>
                <th className="col-dates" scope="col">
                  Issue / Due date
                </th>
                <th className="col-status" scope="col">
                  Status
                </th>
                <th className="col-amount" scope="col">
                  Amount
                </th>
                <th className="col-actions" scope="col">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((i) => (
                <InvoiceRow
                  key={i.id}
                  invoice={i}
                  today={today}
                  busy={busy}
                  selected={selectedIds.has(i.id)}
                  onSelect={(checked) => {
                    const next = new Set(selectedIds)
                    if (checked) next.add(i.id)
                    else next.delete(i.id)
                    setSelectedIds(next)
                  }}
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
