import { createFileRoute } from '@tanstack/react-router'
import { isIsoDay } from '../lib/date-ranges'
import { BillingSwitch } from '../ui/BillingSwitch'
import { InvoicesPage, type InvoiceSearch } from '../ui/InvoicesPage'

const statuses = {
  all: 'All',
  draft: 'Draft',
  outstanding: 'Outstanding',
  issued: 'Issued',
  sent: 'Sent',
  partial: 'Partially paid',
  overdue: 'Overdue',
  collected: 'Collected',
  paid: 'Paid',
}

function day(value: unknown) {
  return typeof value === 'string' && isIsoDay(value) ? value : undefined
}

export const Route = createFileRoute('/_workspace/invoices/')({
  validateSearch: ({ q, from, to, status, clientId, currency }): InvoiceSearch => ({
    q: typeof q === 'string' ? q : undefined,
    from: day(from),
    to: day(to),
    status:
      typeof status === 'string' && Object.hasOwn(statuses, status)
        ? (status as keyof typeof statuses)
        : undefined,
    clientId: typeof clientId === 'string' ? clientId : undefined,
    currency: typeof currency === 'string' ? currency : undefined,
  }),
  component: Page,
})

function Page() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  return (
    <InvoicesPage
      statuses={statuses}
      search={search}
      switcher={<BillingSwitch clientId={search.clientId} />}
      change={(patch) =>
        void navigate({
          search: (prev) => ({ ...prev, ...patch }),
          replace: 'q' in patch,
          resetScroll: false,
        })
      }
    />
  )
}
