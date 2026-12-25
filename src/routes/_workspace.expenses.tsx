import { createFileRoute } from '@tanstack/react-router'
import { isIsoDay } from '../lib/date-ranges'
import { ExpensesPage, type ExpenseSearch } from '../ui/ExpensesPage'

const statuses = {
  all: 'All',
  unbilled: 'Unbilled',
  billed: 'On invoice',
  'non-billable': 'Non-billable',
} as const

function day(value: unknown) {
  return typeof value === 'string' && isIsoDay(value) ? value : undefined
}

export const Route = createFileRoute('/_workspace/expenses')({
  head: () => ({ meta: [{ title: 'Expenses' }] }),
  validateSearch: ({ q, from, to, category, clientId, status, currency }): ExpenseSearch => ({
    q: typeof q === 'string' ? q : undefined,
    from: day(from),
    to: day(to),
    category:
      typeof category === 'string' && category.trim().length > 0 && category.trim().length <= 100
        ? category.trim()
        : undefined,
    clientId: typeof clientId === 'string' && /^[\w-]{1,100}$/.test(clientId) ? clientId : undefined,
    status:
      typeof status === 'string' && Object.hasOwn(statuses, status)
        ? (status as keyof typeof statuses)
        : undefined,
    currency: typeof currency === 'string' && /^[A-Z]{3}$/.test(currency) ? currency : undefined,
  }),
  component: Page,
})

function Page() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  return (
    <ExpensesPage
      statuses={statuses}
      search={search}
      change={(patch) =>
        void navigate({
          search: (prev) => ({ ...prev, ...patch }),
          replace: Object.keys(patch).length === 1 && 'q' in patch,
          resetScroll: false,
        })
      }
    />
  )
}
