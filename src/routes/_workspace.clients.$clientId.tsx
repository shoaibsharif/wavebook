import { createFileRoute } from '@tanstack/react-router'
import { ClientDetailPage } from '../ui/ClientDetailPage'

export const Route = createFileRoute('/_workspace/clients/$clientId')({
  head: () => ({ meta: [{ title: 'Client' }] }),
  component: Page,
})

function Page() {
  const { clientId } = Route.useParams()
  return <ClientDetailPage key={clientId} clientId={clientId} />
}
