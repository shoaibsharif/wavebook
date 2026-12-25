import { createFileRoute } from '@tanstack/react-router'
import { isIsoDay } from '../lib/date-ranges'
import { BillingSwitch } from '../ui/BillingSwitch'
import { EstimatesPage, type EstimateFilterStatus, type EstimateSearch } from '../ui/EstimatesPage'

const statuses: Record<EstimateFilterStatus, string> = {
  all: 'All',
  draft: 'Draft',
  sent: 'Sent',
  accepted: 'Accepted',
  changes_requested: 'Changes requested',
  declined: 'Declined',
  expired: 'Expired',
  invoiced: 'Invoiced',
}

function day(value: unknown) {
  return typeof value === 'string' && isIsoDay(value) ? value : undefined
}

export const Route = createFileRoute('/_workspace/invoices/estimates/')({
  validateSearch: ({ q, from, to, status, clientId, currency }): EstimateSearch => ({
    q: typeof q === 'string' ? q : undefined,
    from: day(from),
    to: day(to),
    status:
      typeof status === 'string' && Object.hasOwn(statuses, status)
        ? (status as EstimateFilterStatus)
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
    <EstimatesPage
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
