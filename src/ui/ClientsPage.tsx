import { useMemo } from 'react'
import { Link } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { Plus } from 'lucide-react'
import { formatClientTerms, formatCurrencyTotals, summarizeClients } from '../lib/clients'
import { money } from '../lib/invoice'
import { formatHMM } from '../lib/time'
import { ArchiveButton, useArchiveFilter } from './shared'
import { useWorkspace } from './Workspace'

export function ClientsPage() {
  const { state, run, editClient } = useWorkspace()
  const { visible, toggle } = useArchiveFilter(state.clients)
  const summaries = useMemo(() => summarizeClients(state), [state])
  return (
    <>
      <div className="page-head">
        <h1>Clients</h1>
        <div className="row wrap">
          {toggle}
          <Button className="btn primary" onClick={() => editClient('new')}>
            <Plus /> Add client
          </Button>
        </div>
      </div>
      {!visible.length ? (
        <p className="panel inset">
          {state.clients.length ? 'No active clients.' : 'Add a client to start logging work.'}
        </p>
      ) : (
        <section className="panel">
          <table className="time-table clients-table">
            <thead>
              <tr>
                <th>Client</th>
                <th>Projects</th>
                <th>Unbilled</th>
                <th>Outstanding</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((client) => {
                const summary = summaries.get(client.id)!
                const contact =
                  client.email || client.billingAddress.trim().split(/\r?\n/, 1)[0] || 'No contact info'
                const rateSummary = [
                  money(client.rateCents, client.currency) + '/hr',
                  formatClientTerms(client.paymentTermsDays),
                ].join(' · ')
                const outstanding = formatCurrencyTotals(
                  summary.currencies,
                  'outstandingCents',
                  client.currency,
                )
                const hasOutstanding = summary.currencies.some((c) => c.outstandingCents > 0)
                return (
                  <tr key={client.id}>
                    <td>
                      <div className="row wrap">
                        <Link
                          className="text-link client-name-link"
                          to="/clients/$clientId"
                          params={{ clientId: client.id }}
                        >
                          {client.name}
                        </Link>
                        {client.archived && <span className="badge archived">Archived</span>}
                      </div>
                      <div className="small">{contact}</div>
                      <div className="small">{rateSummary}</div>
                    </td>
                    <td>
                      {summary.activeProjectsCount ? `${summary.activeProjectsCount} active` : 'No projects'}
                    </td>
                    <td>
                      {summary.unbilledMinutes > 0 ? (
                        <>
                          <strong>{formatHMM(summary.unbilledMinutes)}</strong>
                          <div className="small">{money(summary.unbilledCents, client.currency)}</div>
                        </>
                      ) : (
                        <span className="small">—</span>
                      )}
                    </td>
                    <td>
                      <strong className={hasOutstanding ? '' : 'small'}>{outstanding}</strong>
                    </td>
                    <td>
                      <div className="row actions">
                        <Link className="text-link" to="/clients/$clientId" params={{ clientId: client.id }}>
                          View
                        </Link>
                        <Button className="btn" onClick={() => editClient(client)}>
                          Edit
                        </Button>
                        <ArchiveButton
                          archived={client.archived}
                          onChange={(archived) => run({ op: 'editClient', id: client.id, archived })}
                        />
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </section>
      )}
    </>
  )
}
