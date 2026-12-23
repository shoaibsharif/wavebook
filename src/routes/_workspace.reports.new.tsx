import { createFileRoute, Navigate } from '@tanstack/react-router'
import { Share } from '../ui/Reports'
import { readPeriod, useWorkspace } from '../ui/Workspace'

export const Route = createFileRoute('/_workspace/reports/new')({
  head: () => ({ meta: [{ title: 'Share & export · WaveBook' }] }),
  validateSearch: readPeriod,
  component: Preview,
})

function Preview() {
  const { clientId, month } = Route.useSearch()
  const { state } = useWorkspace()
  if (!clientId || !month || !state.clients.some((c) => c.id === clientId))
    return <Navigate to="/time-tracking" replace />
  return <Share key={clientId + month} clientId={clientId} month={month} />
}
