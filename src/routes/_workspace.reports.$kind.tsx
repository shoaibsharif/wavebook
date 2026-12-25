import { createFileRoute, Link } from '@tanstack/react-router'
import {
  REPORT_CATALOG,
  invoiceStatuses,
  billingStatuses,
  type BusinessReportFilters,
} from '../lib/analytics'
import { isIsoDay } from '../lib/date-ranges'
import { AnalyticsReport } from '../ui/AnalyticsReport'

// An explicitly empty date is an open bound. Missing dates select the default preset.
function day(value: unknown) {
  return typeof value === 'string' && (value === '' || isIsoDay(value)) ? value : undefined
}

export const Route = createFileRoute('/_workspace/reports/$kind')({
  head: ({ params }) => ({
    meta: [{ title: REPORT_CATALOG.find((r) => r.id === params.kind)?.title ?? 'Report not found' }],
  }),
  validateSearch: ({
    from,
    to,
    clientId,
    currency,
    status,
    billingStatus,
    category,
    compare,
    q,
  }): Partial<BusinessReportFilters> => ({
    from: day(from),
    to: day(to),
    clientId: typeof clientId === 'string' && /^[\w-]{1,100}$/.test(clientId) ? clientId : undefined,
    currency: typeof currency === 'string' && /^[A-Z]{3}$/.test(currency) ? currency : undefined,
    status: typeof status === 'string' && Object.hasOwn(invoiceStatuses, status) ? status : undefined,
    billingStatus:
      typeof billingStatus === 'string' && Object.hasOwn(billingStatuses, billingStatus)
        ? billingStatus
        : undefined,
    category:
      typeof category === 'string' && category.trim().length > 0 && category.length <= 100
        ? category.trim()
        : undefined,
    compare: compare === 'prior' ? 'prior' : undefined,
    q: typeof q === 'string' ? q : undefined,
  }),
  component: Page,
})

function Page() {
  const { kind } = Route.useParams()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const report = REPORT_CATALOG.find((r) => r.id === kind)
  if (!report)
    return (
      <div className="stack">
        <h1>Report not found</h1>
        <Link to="/reports" className="text-link">
          Back to reports
        </Link>
      </div>
    )
  return (
    <AnalyticsReport
      kind={report.id}
      search={search}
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
