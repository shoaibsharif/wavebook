import { createFileRoute } from '@tanstack/react-router'
import { InvoiceEditor } from '../ui/InvoiceEditor'

export const Route = createFileRoute('/_workspace/invoices/$invoiceId')({
  component: Page,
})

function Page() {
  const { invoiceId } = Route.useParams()
  return <InvoiceEditor key={invoiceId} invoiceId={invoiceId} />
}
