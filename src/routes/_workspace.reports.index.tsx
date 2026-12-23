import { createFileRoute } from '@tanstack/react-router'
import { useWorkspace } from '../ui/Workspace'

export const Route = createFileRoute('/_workspace/reports/')({
  head: () => ({ meta: [{ title: 'Reports · WaveBook' }] }),
  component: Page,
})

function Page() {
  const { state } = useWorkspace()
  return (
    <div className="stack">
      <h1>Reports</h1>
      <p>{state.entries.length} time entries</p>
    </div>
  )
}
