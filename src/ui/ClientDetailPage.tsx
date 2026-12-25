import { useMemo, useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import { ArrowLeft, Clock3, ExternalLink, Link2, Mail, MapPin, Plus } from 'lucide-react'
import { formatClientTerms, formatCurrencyTotals, projectBudgetMap, summarizeClient } from '../lib/clients'
import { canInvoiceExpense } from '../lib/expense'
import { buildInitialDesign, invoiceDisplayStatus, invoiceDueNote, money } from '../lib/invoice'
import { formatHMM } from '../lib/time'
import type { BillingMethod, Client, Project, ProjectBudgetType } from '../lib/types'
import { Modal } from './Account'
import { BudgetIndicator } from './BudgetIndicator'
import { useConfirmation } from './DocumentPaperEditor'
import { StatusBadge } from './InvoiceSheet'
import { ArchiveButton, CopyLink, RateField, useArchiveFilter, useTask } from './shared'
import { canInvoice } from './time/AllEntriesView'
import { dateLabel, entryLookup, EntryStatus } from './time/DayView'
import { GenerateInvoiceModal } from './time/GenerateInvoiceModal'
import { SelectField, useWorkspace } from './Workspace'

const methods: Record<BillingMethod, string> = {
  client_rate: 'Client rate',
  project_rate: 'Project rate',
  service_rate: 'Service rates',
  flat_rate: 'Flat rate',
}

const budgetTypes: Record<ProjectBudgetType, string> = {
  none: 'No budget',
  hours: 'Hours budget',
  amount: 'Amount budget',
}

const flatRateBudgetTypes: Record<Exclude<ProjectBudgetType, 'amount'>, string> = {
  none: 'No budget',
  hours: 'Hours budget',
}

function ProjectEditor({ client, project, close }: { client: Client; project?: Project; close: () => void }) {
  const { run } = useWorkspace()
  const { act, busy, error } = useTask()
  const [billingMethod, setMethod] = useState<BillingMethod>(project?.billingMethod ?? 'client_rate')
  const [budgetType, setBudgetType] = useState<ProjectBudgetType>(project?.budgetType ?? 'none')
  const [budgetRaw, setBudgetRaw] = useState(() => {
    if (!project || project.budgetType === 'none' || project.budgetValue <= 0) return ''
    return project.budgetType === 'hours'
      ? String(Number((project.budgetValue / 60).toFixed(2)))
      : String(project.budgetValue / 100)
  })
  const priced = billingMethod === 'project_rate' || billingMethod === 'flat_rate'
  return (
    <Modal initialFocus="input[name=name]" title={project ? 'Edit project' : 'Add project'} onClose={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          const data = new FormData(e.currentTarget)
          const numericBudget = Number(budgetRaw)
          const budgetValue =
            budgetType === 'none'
              ? 0
              : budgetType === 'hours'
                ? Math.round(numericBudget * 60)
                : Math.round(numericBudget * 100)
          const fields = {
            name: String(data.get('name')).trim(),
            billingMethod,
            rateCents: priced
              ? Math.round(Number(data.get('rate')) * 100)
              : project?.billingMethod === billingMethod
                ? project.rateCents
                : 0,
            budgetType,
            budgetValue,
          }
          act(async () => {
            await run(
              project
                ? { op: 'editProject', id: project.id, ...fields }
                : { op: 'addProject', clientId: client.id, ...fields },
            )
            close()
          })
        }}
      >
        <label>
          Project name
          <Input className="field" name="name" required maxLength={200} defaultValue={project?.name} />
        </label>
        <SelectField
          label="Billing method"
          options={methods}
          value={billingMethod}
          onChange={(next) => {
            setMethod(next)
            if (next === 'flat_rate' && budgetType === 'amount') {
              setBudgetType('none')
              setBudgetRaw('')
            }
          }}
        />
        {priced && (
          <RateField
            label={billingMethod === 'flat_rate' ? 'Flat price' : 'Hourly rate'}
            cents={project?.rateCents}
          />
        )}
        <SelectField<ProjectBudgetType>
          label="Project budget"
          options={
            billingMethod === 'flat_rate'
              ? (flatRateBudgetTypes as Record<ProjectBudgetType, string>)
              : budgetTypes
          }
          value={budgetType}
          onChange={(next) => {
            setBudgetType(next)
            setBudgetRaw('')
          }}
        />
        {budgetType !== 'none' && (
          <label>
            {budgetType === 'hours' ? 'Budget (hours)' : `Budget (${client.currency})`}
            <Input
              className="field"
              name="budgetValue"
              type="number"
              required
              min="0.01"
              max={budgetType === 'hours' ? '100000' : '1000000000'}
              step={budgetType === 'hours' ? 'any' : '0.01'}
              placeholder={budgetType === 'hours' ? '20' : '5000.00'}
              value={budgetRaw}
              onValueChange={setBudgetRaw}
            />
          </label>
        )}
        {error}
        <Button type="submit" className="btn primary" disabled={busy}>
          {project ? 'Save project' : 'Add project'}
        </Button>
      </form>
    </Modal>
  )
}

const dateStyle = { month: 'short', day: 'numeric', year: 'numeric' } as const

function ClientPortalPanel({ client }: { client: Client }) {
  const { run } = useWorkspace()
  const { act, busy, error } = useTask()
  const [ask, confirmation] = useConfirmation()
  const [token, setToken] = useState<string>()
  const { activePortalLink, id } = client

  async function createOrReplace() {
    if (
      activePortalLink &&
      !(await ask({
        action: 'Replace portal link',
        description: 'Replacing creates a new link and invalidates earlier links.',
      }))
    ) {
      return
    }
    const result = await run({ op: 'clientPortalLink', id })
    setToken(result.token)
  }

  async function revoke() {
    if (
      await ask({
        action: 'Revoke portal link',
        description: 'Anyone with this client portal URL will immediately lose access.',
      })
    ) {
      await run({ op: 'clientPortalRevoke', id })
      setToken(undefined)
    }
  }

  const portalUrl = token ? location.origin + '/c/' + token : ''

  return (
    <section className="panel inset stack">
      <div className="row between wrap">
        <div>
          <h2>Client portal</h2>
          <p className="small">
            Share one private link where {client.name} can review estimates, view open and paid invoices, and
            download PDFs without signing in.
          </p>
        </div>
        <div className="row actions wrap">
          <Button className="btn" disabled={busy} onClick={() => act(createOrReplace)}>
            <Link2 size={16} aria-hidden />
            {activePortalLink ? 'Replace portal link' : 'Create portal link'}
          </Button>
          {activePortalLink && (
            <Button className="btn danger" disabled={busy} onClick={() => act(revoke)}>
              Revoke portal link
            </Button>
          )}
        </div>
      </div>
      {activePortalLink &&
        (portalUrl ? (
          <div className="stack">
            <p className="small">
              Copy this link now. For security, WaveBook only stores a digest and cannot show this URL again.
            </p>
            <CopyLink key={token} url={portalUrl} />
            <div>
              <a className="text-link row" href={portalUrl} target="_blank" rel="noopener noreferrer">
                Open client portal
                <ExternalLink size={15} aria-hidden />
              </a>
            </div>
          </div>
        ) : (
          <p className="small">
            An active portal link exists. Replace link to generate a new URL, or revoke access.
          </p>
        ))}
      <p className="small">
        Revoking an individual invoice share link does not hide issued invoices from this portal. Revoke the
        portal link here to remove portal access.
      </p>
      {error}
      {confirmation}
    </section>
  )
}

export function ClientDetailPage({ clientId }: { clientId: string }) {
  const {
    state,
    run,
    editClient,
    status: { today },
  } = useWorkspace()
  const navigate = useNavigate()
  const { act, busy, error } = useTask()
  const [editor, setEditor] = useState<Project | 'new'>()
  const [invoicingTime, setInvoicingTime] = useState(false)
  const client = state.clients.find((c) => c.id === clientId)
  const projects = useMemo(
    () => state.projects.filter((p) => p.clientId === clientId),
    [state.projects, clientId],
  )
  const { visible: visibleProjects, toggle: projectToggle } = useArchiveFilter(
    projects,
    'Show archived projects',
  )
  const lookup = useMemo(() => entryLookup(state), [state])
  const clientEntries = useMemo(
    () => state.entries.filter((e) => e.clientId === clientId).sort((a, b) => b.date.localeCompare(a.date)),
    [state.entries, clientId],
  )
  const unbilledEntries = useMemo(() => clientEntries.filter(canInvoice), [clientEntries])
  const clientExpenses = useMemo(
    () => state.expenses.filter((e) => e.clientId === clientId),
    [state.expenses, clientId],
  )
  const unbilledExpenses = useMemo(
    () => clientExpenses.filter((e) => canInvoiceExpense(e) && (!client || e.currency === client.currency)),
    [clientExpenses, client],
  )
  const mismatchedUnbilledExpenses = useMemo(
    () => clientExpenses.filter((e) => canInvoiceExpense(e) && !!client && e.currency !== client.currency),
    [clientExpenses, client],
  )
  const clientInvoices = useMemo(
    () => state.invoices.filter((i) => i.clientId === clientId).reverse(),
    [state.invoices, clientId],
  )
  const estimateCount = useMemo(
    () => state.estimates.filter((e) => e.clientId === clientId).length,
    [state.estimates, clientId],
  )
  const recurringCount = useMemo(
    () => state.recurringSchedules.filter((s) => s.clientId === clientId).length,
    [state.recurringSchedules, clientId],
  )
  const summary = useMemo(() => (client ? summarizeClient(client, state) : null), [client, state])
  const budgets = useMemo(() => projectBudgetMap(state), [state])

  if (!client || !summary) {
    return (
      <div className="client-detail stack">
        <Link className="text-link row" to="/clients">
          <ArrowLeft size={17} />
          Back to clients
        </Link>
        <p className="panel inset">Client not found.</p>
      </div>
    )
  }

  async function createInvoice() {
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

  const recentEntries = clientEntries.slice(0, 10)
  return (
    <div className="client-detail stack">
      <Link className="text-link row" to="/clients">
        <ArrowLeft size={17} />
        Back to clients
      </Link>
      <div className="page-head">
        <div>
          <div className="row wrap">
            <h1>{client.name}</h1>
            {client.archived && <span className="badge archived">Archived</span>}
          </div>
          <div className="client-details client-detail-meta">
            {(client.email || client.billingAddress) && (
              <div className="client-contact">
                {client.email && (
                  <p className="row">
                    <Mail size={15} />
                    {client.email}
                  </p>
                )}
                {client.billingAddress && (
                  <p className="row top">
                    <MapPin size={15} />
                    <span>{client.billingAddress}</span>
                  </p>
                )}
              </div>
            )}
            <div>
              <p className="small">Hourly rate</p>
              {money(client.rateCents, client.currency)}/hr {client.currency}
            </div>
            <div>
              <p className="small">Payment terms</p>
              {formatClientTerms(client.paymentTermsDays)}
            </div>
          </div>
        </div>
        <div className="row actions wrap">
          <Button className="btn" onClick={() => editClient(client)}>
            Edit
          </Button>
          <ArchiveButton
            archived={client.archived}
            onChange={(archived) => run({ op: 'editClient', id: client.id, archived })}
          />
          {(unbilledEntries.length > 0 || unbilledExpenses.length > 0) && (
            <Button className="btn" onClick={() => setInvoicingTime(true)}>
              <Clock3 size={16} />
              Invoice unbilled work
            </Button>
          )}
          <Button className="btn primary" disabled={busy} onClick={() => act(createInvoice)}>
            <Plus />
            New invoice
          </Button>
        </div>
      </div>
      {error}
      <dl className="report-metrics">
        <div className="panel">
          <dt>Unbilled time</dt>
          <dd>
            {formatHMM(summary.unbilledMinutes) || '0:00'}{' '}
            <span className="small metric-sub">{money(summary.unbilledCents, client.currency)}</span>
          </dd>
        </div>
        <div className="panel">
          <dt>Outstanding</dt>
          <dd>{formatCurrencyTotals(summary.currencies, 'outstandingCents', client.currency)}</dd>
        </div>
        <div className="panel">
          <dt>Total billed</dt>
          <dd>{formatCurrencyTotals(summary.currencies, 'billedCents', client.currency)}</dd>
        </div>
        <div className="panel">
          <dt>Collected</dt>
          <dd>{formatCurrencyTotals(summary.currencies, 'collectedCents', client.currency)}</dd>
        </div>
      </dl>

      <ClientPortalPanel key={client.id} client={client} />

      <section className="panel inset stack">
        <div className="row between wrap">
          <h2>Projects</h2>
          <div className="row wrap actions">
            {projectToggle}
            <Button className="btn" onClick={() => setEditor('new')}>
              <Plus /> Add project
            </Button>
          </div>
        </div>
        {!visibleProjects.length ? (
          <p className="small">{projects.length ? 'No active projects.' : 'No projects yet.'}</p>
        ) : (
          <div>
            {visibleProjects.map((project) => {
              const progress = budgets.get(project.id)
              return (
                <div className="list project-row" key={project.id}>
                  <div className="project-row-main stack">
                    <div className="row wrap">
                      <strong>{project.name}</strong>
                      <span className="badge">{methods[project.billingMethod]}</span>
                      {project.archived && <span className="badge archived">Archived</span>}
                      {project.billingMethod === 'project_rate' && (
                        <span>{money(project.rateCents, client.currency)}/hr</span>
                      )}
                      {project.billingMethod === 'flat_rate' && (
                        <span>{money(project.rateCents, client.currency)}</span>
                      )}
                    </div>
                    {progress && <BudgetIndicator progress={progress} />}
                  </div>
                  <div className="row wrap actions">
                    <Button className="btn" onClick={() => setEditor(project)}>
                      Edit
                    </Button>
                    <ArchiveButton
                      archived={project.archived}
                      onChange={(archived) => run({ op: 'editProject', id: project.id, archived })}
                    />
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>

      <section className="panel">
        <div className="row between wrap time-heading">
          <h2>Invoices</h2>
          <div className="row wrap actions">
            <Link className="text-link" to="/expenses" search={{ clientId: client.id }}>
              Expenses{clientExpenses.length > 0 ? ` (${clientExpenses.length})` : ''}
              {mismatchedUnbilledExpenses.length > 0
                ? ` · ${mismatchedUnbilledExpenses.length} other currency`
                : ''}
            </Link>
            <Link className="text-link" to="/invoices/estimates" search={{ clientId: client.id }}>
              Estimates{estimateCount > 0 ? ` (${estimateCount})` : ''}
            </Link>
            <Link className="text-link" to="/invoices/recurring" search={{ clientId: client.id }}>
              Recurring{recurringCount > 0 ? ` (${recurringCount})` : ''}
            </Link>
            {clientInvoices.length > 0 && (
              <Link className="text-link" to="/invoices" search={{ clientId: client.id }}>
                View all invoices
              </Link>
            )}
          </div>
        </div>
        {!clientInvoices.length ? (
          <p className="time-empty small">No invoices for this client yet.</p>
        ) : (
          <table className="time-table invoices-table">
            <thead>
              <tr>
                <th>Invoice #</th>
                <th>Issue / Due date</th>
                <th>Status</th>
                <th>Amount</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {clientInvoices.map((inv) => {
                const status = invoiceDisplayStatus(inv, today)
                const issued = inv.design.issueDate || inv.issuedAt?.slice(0, 10)
                const due = inv.design.dueDate
                return (
                  <tr key={inv.id}>
                    <td>
                      <Link className="text-link" to="/invoices/$invoiceId" params={{ invoiceId: inv.id }}>
                        {inv.number || inv.design.customNumber || 'Draft invoice'}
                      </Link>
                    </td>
                    <td>
                      {issued ? dateLabel(issued, dateStyle) : '—'}
                      <div className={'small ' + status}>
                        {inv.paidAt
                          ? 'Paid ' + dateLabel(inv.paidAt.slice(0, 10), dateStyle)
                          : due
                            ? 'Due ' +
                              dateLabel(due, dateStyle) +
                              (status === 'draft' ? '' : ' · ' + invoiceDueNote(inv, today))
                            : 'No due date'}
                      </div>
                    </td>
                    <td>
                      <StatusBadge status={status} />
                    </td>
                    <td>
                      <strong>{money(inv.amountCents, inv.currency)}</strong>
                      {inv.paidTotalCents > 0 && inv.balanceDueCents > 0 && (
                        <div className="small">{money(inv.balanceDueCents, inv.currency)} due</div>
                      )}
                    </td>
                    <td>
                      <div className="row actions">
                        <Link className="text-link" to="/invoices/$invoiceId" params={{ invoiceId: inv.id }}>
                          {status === 'draft' ? 'Edit draft' : 'View'}
                        </Link>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </section>

      <section className="panel">
        <div className="row between wrap time-heading">
          <h2>Recent time</h2>
          {clientEntries.length > 0 && (
            <Link className="text-link" to="/time-tracking" search={{ view: 'all', clientId: client.id }}>
              View all time
            </Link>
          )}
        </div>
        {!recentEntries.length ? (
          <p className="time-empty small">No time logged for this client yet.</p>
        ) : (
          <div className="time-scroll">
            <table className="time-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Project / Service</th>
                  <th>Note</th>
                  <th>Duration</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {recentEntries.map((entry) => {
                  const { project, service } = lookup(entry)
                  return (
                    <tr key={entry.id}>
                      <td>{dateLabel(entry.date, dateStyle)}</td>
                      <td>
                        <strong>{project?.name ?? 'No project'}</strong>
                        {service && <div className="small">{service.name}</div>}
                      </td>
                      <td className="time-note">{entry.note || '—'}</td>
                      <td>
                        <strong>{formatHMM(entry.minutes) || '—'}</strong>
                      </td>
                      <td>
                        <EntryStatus entry={entry} />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {editor && (
        <ProjectEditor
          client={client}
          project={editor === 'new' ? undefined : editor}
          close={() => setEditor(undefined)}
        />
      )}
      {invoicingTime && (
        <GenerateInvoiceModal
          selected={unbilledEntries}
          selectedExpenses={unbilledExpenses}
          lookup={lookup}
          close={() => setInvoicingTime(false)}
        />
      )}
    </div>
  )
}
