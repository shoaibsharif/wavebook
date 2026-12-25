import { createFileRoute } from '@tanstack/react-router'
import { EstimateEditor } from '../ui/EstimateEditor'

export const Route = createFileRoute('/_workspace/invoices/estimates/$estimateId')({
  component: Page,
})

function Page() {
  const { estimateId } = Route.useParams()
  return <EstimateEditor key={estimateId} estimateId={estimateId} />
}
