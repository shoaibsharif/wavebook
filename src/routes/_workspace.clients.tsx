import { createFileRoute } from '@tanstack/react-router'
import { ClientsPage } from '../ui/ClientsPage'

export const Route = createFileRoute('/_workspace/clients')({
  head: () => ({ meta: [{ title: 'Clients' }] }),
  component: ClientsPage,
})
