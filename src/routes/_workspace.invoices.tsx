import { createFileRoute } from '@tanstack/react-router'
import { WorkLogs } from '../ui/WorkLogs'

export const Route = createFileRoute('/_workspace/invoices')({
  head: () => ({ meta: [{ title: 'Invoices · WaveBook' }] }),
  component: () => <WorkLogs view="invoices" />,
})
