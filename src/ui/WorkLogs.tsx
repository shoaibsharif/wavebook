import { Button } from '@ui-sdk/react/button'
import { Link } from '@tanstack/react-router'
import { FileText } from 'lucide-react'
import { money, monthLabel } from '../lib/report'
import { useWorkspace } from './Workspace'

export function WorkLogs({ view }: { view: 'reports' | 'invoices' }) {
  const { state, openInvoice, clientId, month } = useWorkspace()
  const invoicesOnly = view === 'invoices'
  const items = state.publications.slice().reverse()
  return (
    <>
      <div className="page-head">
        <h1>{invoicesOnly ? 'Invoices' : 'Reports'}</h1>
        {invoicesOnly ? (
          <Link className="btn primary" to="/reports">
            Choose a work log
          </Link>
        ) : (
          <Link className="btn primary" to="/time-tracking" search={clientId ? { clientId, month } : {}}>
            Go to time tracking
          </Link>
        )}
      </div>
      <section className="panel inset">
        <h3 className="mb">{invoicesOnly ? 'Invoices by work log' : 'Saved work logs'}</h3>
        {!(invoicesOnly ? state.invoices : items).length && (
          <p className="small">
            {invoicesOnly
              ? 'Open a saved work log to create an invoice.'
              : 'Use Share & export in Time tracking to save your first work log.'}
          </p>
        )}
        {items.map((publication) => {
          const invoice = state.invoices.find((i) => i.publicationId === publication.id)
          if (invoicesOnly && !invoice) return null
          const { report } = publication
          return (
            <div className="list" key={publication.id}>
              <div>
                <h3>
                  {report.client} · {monthLabel(report.month)} · v{report.version}
                </h3>
                <p className="small">
                  {invoicesOnly && invoice
                    ? (invoice.number ?? 'Draft') + ' · ' + money(invoice.amountCents, invoice.currency)
                    : [
                        publication.active ? 'Active link' : 'Private',
                        publication.changed ? 'Tracker changed' : '',
                        invoice?.number ?? (invoice ? 'Draft' : ''),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                </p>
              </div>
              <div className="row wrap">
                <Link className="btn" to="/reports/$reportId" params={{ reportId: publication.id }}>
                  <FileText />
                  View work log
                </Link>
                <Button className="btn" onClick={() => openInvoice(publication)}>
                  {invoice ? 'View invoice' : 'Create invoice'}
                </Button>
              </div>
            </div>
          )
        })}
      </section>
    </>
  )
}
