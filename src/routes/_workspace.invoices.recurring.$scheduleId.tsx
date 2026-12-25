import { createFileRoute } from '@tanstack/react-router'
import { RecurringEditor } from '../ui/RecurringEditor'

export const Route = createFileRoute('/_workspace/invoices/recurring/$scheduleId')({
  component: Page,
})

function Page() {
  const { scheduleId } = Route.useParams()
  return <RecurringEditor key={scheduleId} scheduleId={scheduleId} />
}
