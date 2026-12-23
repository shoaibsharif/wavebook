import { createFileRoute } from '@tanstack/react-router'
import { WorkLogs } from '../ui/WorkLogs'

export const Route = createFileRoute('/_workspace/reports/')({
  head: () => ({ meta: [{ title: 'Reports · WaveBook' }] }),
  component: () => <WorkLogs view="reports" />,
})
