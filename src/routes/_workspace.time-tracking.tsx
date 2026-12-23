import { createFileRoute } from '@tanstack/react-router'
import { isIsoDay } from '../lib/date-ranges'
import { TimeTracking, type TimeSearch } from '../ui/TimeTracking'

function day(value: unknown) {
  return typeof value === 'string' && isIsoDay(value) ? value : undefined
}

export const Route = createFileRoute('/_workspace/time-tracking')({
  head: () => ({ meta: [{ title: 'Time tracking' }] }),
  validateSearch: ({ view, date, q, from, to, clientId, status }): TimeSearch => ({
    view: view === 'week' || view === 'month' || view === 'all' || view === 'day' ? view : undefined,
    date: day(date),
    q: typeof q === 'string' ? q : undefined,
    from: day(from),
    to: day(to),
    clientId: typeof clientId === 'string' && /^[\w-]{1,100}$/.test(clientId) ? clientId : undefined,
    status:
      status === 'billed' || status === 'unbilled' || status === 'non-billable' || status === 'all'
        ? status
        : undefined,
  }),
  component: Page,
})

function Page() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  return (
    <TimeTracking
      search={search}
      change={(patch) => {
        void navigate({
          search: (prev) => ({ ...prev, ...patch }),
          replace: 'q' in patch,
          resetScroll: false,
        })
      }}
    />
  )
}
