import { createFileRoute } from '@tanstack/react-router'
import { useWorkspace } from '../ui/Workspace'
import { money } from '../lib/invoice'
export const Route = createFileRoute('/_workspace/invoices')({
  head: () => ({ meta: [{ title: 'Invoices · WaveBook' }] }),
  component: Page,
})

function Page() {
  const { state } = useWorkspace()
  return (
    <div className="stack">
      <h1>Invoices</h1>
      <div className="panel inset">
        {!state.invoices.length && <p>No invoices yet.</p>}
        {state.invoices.map((i) => (
          <div className="list" key={i.id}>
            <span>
              {i.number ?? 'Draft'} · {i.client}
            </span>
            <span>{money(i.amountCents, i.currency)}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
