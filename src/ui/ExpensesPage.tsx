import { useState } from 'react'
import { Link } from '@tanstack/react-router'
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
import { Check, Download, ExternalLink, LockKeyhole, Minus, Pencil, Plus, Trash2 } from 'lucide-react'
import {
  allExpenseCategories,
  canInvoiceExpense,
  EXPENSE_DISPLAY_STATUS_LABELS,
  expenseDisplayStatus,
  expenseInvoiceLabel,
  expenseLookup,
  expenseStatus,
  filterExpenses,
  formatMileageSummary,
  isSafeHttpsUrl,
  type ExpenseStatus,
} from '../lib/expense'
import { money } from '../lib/invoice'
import type { Expense } from '../lib/types'
import { ExpenseModal } from './ExpenseModal'
import { FilterBar } from './FilterBar'
import { saveFile, useTask } from './shared'
import { dateLabel, entryLookup } from './time/DayView'
import { GenerateInvoiceModal } from './time/GenerateInvoiceModal'
import { SelectField, useWorkspace } from './Workspace'

export type ExpenseSearch = {
  q?: string
  from?: string
  to?: string
  category?: string
  clientId?: string
  status?: 'all' | ExpenseStatus
  currency?: string
}

const dateStyle = { month: 'short', day: 'numeric', year: 'numeric' } as const

function csvTextCell(value: string) {
  const safe = /^(?:[\t\r\n]|\s*[=+@-])/.test(value) ? "'" + value : value
  return '"' + safe.replaceAll('"', '""').replace(/\r\n?|\n/g, '\r\n') + '"'
}

function csvNumberCell(value: string) {
  return '"' + value.replaceAll('"', '""') + '"'
}

export function ExpensesPage({
  statuses,
  search,
  change,
}: {
  statuses: Record<'all' | ExpenseStatus, string>
  search: ExpenseSearch
  change: (patch: ExpenseSearch) => void
}) {
  const {
    state,
    run,
    status: { today },
  } = useWorkspace()
  const { act, busy, error } = useTask()
  const [ask] = useState(() => createConfirm<{ action: string; description: string }>())
  const [modal, setModal] = useState<Expense | 'new'>()
  const [selectedIds, setSelectedIds] = useState(() => new Set<string>())
  const [invoicingExpenses, setInvoicingExpenses] = useState<Expense[]>()

  const { expenses, billing } = state
  const lookup = expenseLookup(state)
  const invoiceStatusMap = new Map(state.invoices.map((i) => [i.id, { status: i.status }]))
  const categories = allExpenseCategories(expenses)

  const { from = '', to = '', q = '', category = '', clientId = '', status = 'all' } = search
  const clientScoped = clientId ? expenses.filter((e) => (e.clientId ?? 'overhead') === clientId) : expenses
  const currencyPool = clientScoped.length ? clientScoped : expenses
  const currencies = [...new Set(currencyPool.map((e) => e.currency))]
  const currency =
    [search.currency, billing.defaultCurrency].find((c) => c && currencies.includes(c)) ??
    currencies[0] ??
    billing.defaultCurrency

  const baseFiltered = filterExpenses(expenses, lookup, {
    q,
    from,
    to,
    category,
    clientId,
    currency,
    status: 'all',
  })

  const visible = status === 'all' ? baseFiltered : baseFiltered.filter((e) => expenseStatus(e) === status)

  const eligible = visible.filter(canInvoiceExpense)
  const selected = eligible.filter((e) => selectedIds.has(e.id))
  const allSelected = eligible.length > 0 && selected.length === eligible.length

  let selectionCheck = { ok: false, reason: '' }
  if (selected.length) {
    const firstClientId = selected[0].clientId
    const firstCurrency = selected[0].currency
    const sameClient = selected.every((e) => e.clientId === firstClientId)
    if (!sameClient) {
      selectionCheck = { ok: false, reason: 'Select expenses for just one client to generate an invoice.' }
    } else if (!selected.every((e) => e.currency === firstCurrency)) {
      selectionCheck = { ok: false, reason: 'Select expenses in a single currency to generate an invoice.' }
    } else {
      const client = firstClientId ? state.clients.find((c) => c.id === firstClientId) : undefined
      if (client && client.currency !== firstCurrency) {
        selectionCheck = {
          ok: false,
          reason: `Selected expenses are in ${firstCurrency}, while ${client.name} bills in ${client.currency}. Log the converted ${client.currency} amount to bill on an invoice.`,
        }
      } else {
        selectionCheck = { ok: true, reason: '' }
      }
    }
  }

  function filterChange(patch: ExpenseSearch) {
    setSelectedIds(new Set())
    change(patch)
  }

  function selectStatus(value: 'all' | ExpenseStatus) {
    filterChange({ status: value === 'all' ? undefined : value })
  }

  async function remove(expense: Expense) {
    if (
      await ask({
        action: 'Delete expense',
        description: `Delete "${expense.vendor}" (${money(expense.amountCents, expense.currency)}) on ${dateLabel(expense.date, dateStyle)}? This cannot be undone.`,
      })
    ) {
      await run({ op: 'removeExpense', id: expense.id, expectedRevision: expense.revision })
      setSelectedIds((prev) => {
        const next = new Set(prev)
        next.delete(expense.id)
        return next
      })
    }
  }

  function exportCsv() {
    const header = [
      'Date',
      'Vendor',
      'Category',
      'Client',
      'Project',
      'Description',
      'Mileage',
      'Receipt',
      'Status',
      'Invoice #',
      'Currency',
      'Tax',
      'Amount',
    ]
    const lines = [
      header.map(csvTextCell).join(','),
      ...visible.map((e) => {
        const { client, project, invoice } = lookup(e)
        const display = EXPENSE_DISPLAY_STATUS_LABELS[expenseDisplayStatus(e, invoiceStatusMap)]
        return [
          csvTextCell(e.date),
          csvTextCell(e.vendor),
          csvTextCell(e.category),
          csvTextCell(client?.name ?? 'Overhead'),
          csvTextCell(project?.name ?? ''),
          csvTextCell(e.description),
          csvTextCell(e.mileage ? formatMileageSummary(e.mileage, e.currency) : ''),
          csvTextCell(e.receiptRef),
          csvTextCell(display),
          csvTextCell(invoice ? expenseInvoiceLabel(invoice) : ''),
          csvTextCell(e.currency),
          csvNumberCell((e.taxCents / 100).toFixed(2)),
          csvNumberCell((e.amountCents / 100).toFixed(2)),
        ].join(',')
      }),
    ]
    saveFile(`expenses-${currency}.csv`, '\ufeff' + lines.join('\r\n') + '\r\n', 'text/csv;charset=utf-8')
  }

  const totalVisibleAmount = visible.reduce((sum, e) => sum + e.amountCents, 0)
  const totalVisibleTax = visible.reduce((sum, e) => sum + e.taxCents, 0)

  const kpiGroups: { key: 'all' | ExpenseStatus; label: string; className: string; items: Expense[] }[] = [
    { key: 'all', label: 'Total', className: '', items: baseFiltered },
    {
      key: 'unbilled',
      label: 'Unbilled',
      className: 'outstanding',
      items: baseFiltered.filter((e) => expenseStatus(e) === 'unbilled'),
    },
    {
      key: 'billed',
      label: 'On invoice',
      className: 'paid',
      items: baseFiltered.filter((e) => expenseStatus(e) === 'billed'),
    },
    {
      key: 'non-billable',
      label: 'Non-billable',
      className: 'draft',
      items: baseFiltered.filter((e) => expenseStatus(e) === 'non-billable'),
    },
  ]

  return (
    <>
      <div className="page-head">
        <h1>Expenses</h1>
        <div className="row wrap invoice-create">
          {currencies.length > 1 && (
            <SelectField
              label="Currency"
              value={currency}
              options={Object.fromEntries(currencies.map((c) => [c, c]))}
              onChange={(next) => filterChange({ currency: next })}
            />
          )}
          <Button className="btn" disabled={!visible.length} onClick={exportCsv}>
            <Download size={17} />
            Export CSV
          </Button>
          <Button className="btn primary" onClick={() => setModal('new')}>
            <Plus /> New expense
          </Button>
        </div>
      </div>

      <div className="invoice-kpis">
        {kpiGroups.map(({ key, label, className, items }) => {
          const sum = items.reduce((acc, e) => acc + e.amountCents, 0)
          const pressed = key === 'all' ? status === 'all' : status === key
          return (
            <Button
              key={key}
              className={'panel ' + (items.length ? className : '')}
              aria-pressed={pressed}
              onClick={() => selectStatus(key === status ? 'all' : key)}
            >
              <span className="row between">
                {label}
                <span>{items.length}</span>
              </span>
              <strong>{money(sum, currency)}</strong>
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
          onRange={({ start, end }) => filterChange({ from: start || undefined, to: end || undefined })}
          placeholder="Search vendor, category, note or receipt"
          query={q}
          onQuery={(next) => filterChange({ q: next || undefined })}
          activeFilters={Number(!!category) + Number(!!clientId) + Number(status !== 'all')}
          onClear={() =>
            filterChange({
              from: undefined,
              to: undefined,
              q: undefined,
              category: undefined,
              clientId: undefined,
              status: undefined,
            })
          }
          filters={
            <>
              <SelectField
                label="Category"
                value={category}
                options={{ '': 'All categories', ...Object.fromEntries(categories.map((c) => [c, c])) }}
                onChange={(next) => filterChange({ category: next || undefined })}
              />
              <SelectField
                label="Client"
                value={clientId}
                options={{
                  '': 'All clients',
                  overhead: 'Business overhead',
                  ...Object.fromEntries(state.clients.map((c) => [c.id, c.name])),
                }}
                onChange={(next) => filterChange({ clientId: next || undefined })}
              />
              <SelectField label="Status" value={status} options={statuses} onChange={selectStatus} />
            </>
          }
        />

        {selected.length > 0 && (
          <div className="row between wrap action-strip">
            <div>
              <strong>
                {selected.length} selected ·{' '}
                {money(
                  selected.reduce((sum, e) => sum + e.amountCents, 0),
                  selected[0].currency,
                )}
              </strong>
              {!selectionCheck.ok && (
                <div id="expense-selection-reason" role="status" className="small">
                  {selectionCheck.reason}
                </div>
              )}
            </div>
            <div className="row actions wrap">
              <Button className="btn" onClick={() => setSelectedIds(new Set())}>
                Clear
              </Button>
              <Button
                className="btn primary"
                disabled={!selectionCheck.ok}
                aria-describedby={!selectionCheck.ok ? 'expense-selection-reason' : undefined}
                onClick={() => setInvoicingExpenses(selected)}
              >
                Generate invoice for selected
              </Button>
            </div>
          </div>
        )}

        {visible.length ? (
          <div className="time-scroll">
            {eligible.length > 0 && (
              <div className="expenses-mobile-select row between">
                <label className="choice">
                  <Checkbox
                    className="wb-checkbox"
                    aria-label="Select all eligible billable expenses"
                    checked={allSelected || (selected.length > 0 ? 'indeterminate' : false)}
                    onCheckedChange={(next) =>
                      setSelectedIds(new Set(next === true ? eligible.map((e) => e.id) : []))
                    }
                  >
                    <CheckboxIndicator>
                      {selected.length > 0 && !allSelected ? <Minus size={15} /> : <Check size={15} />}
                    </CheckboxIndicator>
                  </Checkbox>
                  <span>Select all eligible ({eligible.length})</span>
                </label>
              </div>
            )}
            <table className="time-table expenses-table" role="table">
              <thead role="rowgroup">
                <tr role="row">
                  <th className="col-select" scope="col" role="columnheader">
                    <Checkbox
                      className="wb-checkbox"
                      aria-label="Select all eligible billable expenses"
                      disabled={!eligible.length}
                      checked={allSelected || (selected.length > 0 ? 'indeterminate' : false)}
                      onCheckedChange={(next) =>
                        setSelectedIds(new Set(next === true ? eligible.map((e) => e.id) : []))
                      }
                    >
                      <CheckboxIndicator>
                        {selected.length > 0 && !allSelected ? <Minus size={15} /> : <Check size={15} />}
                      </CheckboxIndicator>
                    </Checkbox>
                  </th>
                  <th scope="col" role="columnheader">
                    Date
                  </th>
                  <th scope="col" role="columnheader">
                    Vendor / Details
                  </th>
                  <th scope="col" role="columnheader">
                    Category
                  </th>
                  <th scope="col" role="columnheader">
                    Client
                  </th>
                  <th scope="col" role="columnheader">
                    Status
                  </th>
                  <th scope="col" className="col-amount" role="columnheader">
                    Amount
                  </th>
                  <th scope="col" className="col-actions" role="columnheader">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {visible.map((expense) => {
                  const { client, project, invoice } = lookup(expense)
                  const display = expenseDisplayStatus(expense, invoiceStatusMap)
                  const badgeClass = display
                  const invoiceLabel = invoice ? expenseInvoiceLabel(invoice) : ''
                  const locked = !!expense.invoiceId
                  const receiptIsUrl = isSafeHttpsUrl(expense.receiptRef)
                  return (
                    <tr key={expense.id} role="row">
                      <td className="col-select" role="cell">
                        <Checkbox
                          className="wb-checkbox"
                          aria-label={`Select ${expense.vendor} on ${expense.date}`}
                          disabled={!canInvoiceExpense(expense)}
                          checked={selectedIds.has(expense.id) && canInvoiceExpense(expense)}
                          onCheckedChange={(checked) => {
                            const next = new Set(selectedIds)
                            if (checked === true) next.add(expense.id)
                            else next.delete(expense.id)
                            setSelectedIds(next)
                          }}
                        >
                          <CheckboxIndicator>
                            <Check size={15} />
                          </CheckboxIndicator>
                        </Checkbox>
                      </td>
                      <td className="col-date" role="cell">
                        {dateLabel(expense.date, dateStyle)}
                      </td>
                      <td className="col-vendor" role="cell">
                        <strong>{expense.vendor}</strong>
                        {expense.mileage && (
                          <div className="small">
                            {formatMileageSummary(expense.mileage, expense.currency)}
                          </div>
                        )}
                        {expense.description && <div className="small time-note">{expense.description}</div>}
                        {expense.receiptRef && (
                          <div className="small">
                            {receiptIsUrl ? (
                              <a
                                className="text-link expense-receipt-link"
                                href={expense.receiptRef.trim()}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                Receipt <ExternalLink size={12} />
                              </a>
                            ) : (
                              <span>Receipt: {expense.receiptRef}</span>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="col-category" role="cell">
                        {expense.category}
                      </td>
                      <td className="col-client" role="cell">
                        <span>{client?.name ?? 'Overhead'}</span>
                        {project && <div className="small">{project.name}</div>}
                      </td>
                      <td className="col-status" role="cell">
                        <span className={'badge ' + badgeClass}>
                          {EXPENSE_DISPLAY_STATUS_LABELS[display]}
                        </span>
                        {invoice && (
                          <div className="small">
                            <Link
                              className="text-link"
                              to="/invoices/$invoiceId"
                              params={{ invoiceId: invoice.id }}
                            >
                              {invoiceLabel}
                            </Link>
                          </div>
                        )}
                      </td>
                      <td className="col-amount" role="cell">
                        <strong>{money(expense.amountCents, expense.currency)}</strong>
                        {expense.taxCents > 0 && (
                          <div className="small">Incl. {money(expense.taxCents, expense.currency)} tax</div>
                        )}
                      </td>
                      <td className="col-actions" role="cell">
                        <div className="row actions">
                          {locked && (
                            <span className="small row" title="Billing fields locked while on an invoice">
                              <LockKeyhole size={14} aria-hidden />
                            </span>
                          )}
                          <Button
                            className="icon"
                            aria-label={`Edit ${expense.vendor} on ${expense.date}`}
                            title={locked ? 'Edit bookkeeping metadata' : 'Edit expense'}
                            onClick={() => setModal(expense)}
                          >
                            <Pencil size={16} />
                          </Button>
                          <Button
                            className="icon invoice-delete"
                            disabled={busy || locked}
                            aria-label={`Delete ${expense.vendor} on ${expense.date}`}
                            title={
                              locked ? 'Remove from invoice before deleting this expense' : 'Delete expense'
                            }
                            onClick={() => act(() => remove(expense))}
                          >
                            <Trash2 size={16} />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
              <tfoot role="rowgroup">
                <tr role="row">
                  <th colSpan={6} scope="row" role="rowheader">
                    Total ({visible.length} {visible.length === 1 ? 'expense' : 'expenses'})
                    {totalVisibleTax > 0 && (
                      <span className="small"> · Incl. {money(totalVisibleTax, currency)} tax</span>
                    )}
                  </th>
                  <td className="col-amount" role="cell">
                    {money(totalVisibleAmount, currency)}
                  </td>
                  <td role="cell" />
                </tr>
              </tfoot>
            </table>
          </div>
        ) : (
          <p className="time-empty">
            {expenses.length
              ? 'No expenses match these filters.'
              : 'No expenses yet. Log a business expense or mileage trip to track costs and client reimbursements.'}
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

      {modal && (
        <ExpenseModal expense={modal === 'new' ? undefined : modal} close={() => setModal(undefined)} />
      )}

      {invoicingExpenses && (
        <GenerateInvoiceModal
          selected={[]}
          selectedExpenses={invoicingExpenses}
          lookup={entryLookup(state)}
          onCreated={() => setSelectedIds(new Set())}
          close={() => setInvoicingExpenses(undefined)}
        />
      )}
    </>
  )
}
