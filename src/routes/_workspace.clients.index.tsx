import { createFileRoute } from '@tanstack/react-router'
import { ClientsPage } from '../ui/ClientsPage'

export const Route = createFileRoute('/_workspace/clients/')({
  component: ClientsPage,
})
