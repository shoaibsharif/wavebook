import { useEffect } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { Tracker } from '../ui/Tracker'
import { readPeriod, useWorkspace } from '../ui/Workspace'

export const Route = createFileRoute('/_workspace/time-tracking')({
  head: () => ({ meta: [{ title: 'Time tracking · WaveBook' }] }),
  validateSearch: readPeriod,
  component: TimeTracking,
})

function TimeTracking() {
  const { status, state, run, editClient, rememberPeriod } = useWorkspace()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const month = search.month ?? status.today.slice(0, 7)
  const clientId = (state.clients.find((c) => c.id === search.clientId) ?? state.clients[0])?.id ?? ''
  useEffect(() => rememberPeriod({ clientId, month }), [clientId, month, rememberPeriod])
  return (
    <Tracker
      state={state}
      run={run}
      clientId={clientId}
      month={month}
      setClientId={(id) =>
        void navigate({ search: { clientId: id, month }, replace: true, resetScroll: false })
      }
      setMonth={(value) =>
        void navigate({ search: { clientId, month: value }, replace: true, resetScroll: false })
      }
      today={status.today}
      onAddClient={() => editClient('new')}
    />
  )
}
