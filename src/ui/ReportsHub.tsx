import { Link } from '@tanstack/react-router'
import { ArrowRight, ChartColumn, CalendarClock, Clock3, FileText, ReceiptText, Wallet } from 'lucide-react'
import { REPORT_CATALOG } from '../lib/analytics'

const icons = {
  'revenue-by-client': ChartColumn,
  'invoice-details': FileText,
  'accounts-aging': CalendarClock,
  'payments-collected': Wallet,
  'tax-summary': ReceiptText,
  'time-entry-details': Clock3,
}

export function ReportsHub() {
  return (
    <>
      <h1 className="page-head">Reports</h1>
      {['Billing and payments', 'Time tracking'].map((group) => (
        <section key={group} className="stack report-group">
          <h2>{group}</h2>
          <div className="report-grid">
            {REPORT_CATALOG.filter((report) => report.group === group).map(({ id, title, description }) => {
              const Icon = icons[id]
              return (
                <Link key={id} className="panel inset report-card" to="/reports/$kind" params={{ kind: id }}>
                  <div className="row between">
                    <Icon size={25} aria-hidden />
                    <ArrowRight size={19} aria-hidden />
                  </div>
                  <h3>{title}</h3>
                  <p>{description}</p>
                </Link>
              )
            })}
          </div>
        </section>
      ))}
    </>
  )
}
