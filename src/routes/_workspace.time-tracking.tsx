import { createFileRoute } from '@tanstack/react-router'
import { useWorkspace } from '../ui/Workspace'
import { formatHMM } from '../lib/time'
export const Route = createFileRoute('/_workspace/time-tracking')({
  head: () => ({ meta: [{ title: 'Time tracking · WaveBook' }] }),
  component: Page,
})

function Page() {
  const { state } = useWorkspace()
  return (
    <div className="stack">
      <h1>Time tracking</h1>
      <div className="panel inset">
        {!state.entries.length && <p>No time entries yet.</p>}
        {state.entries.map((e) => (
          <div className="list" key={e.id}>
            <span>
              {e.date} · {e.note}
            </span>
            <span>{formatHMM(e.minutes)}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
