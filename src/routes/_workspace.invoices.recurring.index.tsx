import { createFileRoute } from '@tanstack/react-router'
import { BillingSwitch } from '../ui/BillingSwitch'
import { RecurringPage, type RecurringFilterStatus, type RecurringSearch } from '../ui/RecurringPage'

const statuses: Record<RecurringFilterStatus, string> = {
  all: 'All',
  active: 'Active',
  paused: 'Paused',
  completed: 'Completed',
}

export const Route = createFileRoute('/_workspace/invoices/recurring/')({
  validateSearch: ({ q, status, clientId, currency }): RecurringSearch => ({
    q: typeof q === 'string' ? q : undefined,
    status:
      typeof status === 'string' && Object.hasOwn(statuses, status)
        ? (status as RecurringFilterStatus)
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
    <RecurringPage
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
