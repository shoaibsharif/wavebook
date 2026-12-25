import { Link } from '@tanstack/react-router'

export function BillingSwitch({ clientId }: { clientId?: string }) {
  const search = clientId ? { clientId } : {}
  return (
    <nav className="time-switch billing-switch" aria-label="Billing views">
      <Link to="/invoices" search={search} activeOptions={{ exact: true, includeSearch: false }}>
        Invoices
      </Link>
      <Link to="/invoices/estimates" search={search} activeOptions={{ exact: true, includeSearch: false }}>
        Estimates
      </Link>
      <Link to="/invoices/recurring" search={search} activeOptions={{ exact: true, includeSearch: false }}>
        Recurring
      </Link>
    </nav>
  )
}
