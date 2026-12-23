import { Button } from '@ui-sdk/react/button'
import { createFileRoute, Link } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import { money } from '../lib/report'
import { useWorkspace } from '../ui/Workspace'

export const Route = createFileRoute('/_workspace/clients')({
  head: () => ({ meta: [{ title: 'Clients · WaveBook' }] }),
  component: Clients,
})

function Clients() {
  const { state, month, editClient } = useWorkspace()
  return (
    <>
      <div className="page-head">
        <h1>Clients</h1>
        <Button className="btn primary" onClick={() => editClient('new')}>
          <Plus />
          Add client
        </Button>
      </div>
      <div className="panel inset">
        {state.clients.length === 0 && <p>Add a client to start logging work.</p>}
        {state.clients.map((client) => (
          <div className="list" key={client.id}>
            <div>
              <h3>{client.name}</h3>
              <p className="small">
                {client.projects.join(' · ') || 'No projects'}
                {client.rateCents ? ' · ' + money(client.rateCents, client.currency) + '/hour' : ''}
              </p>
            </div>
            <div className="row wrap">
              <Button className="btn" onClick={() => editClient(client)}>
                Edit
              </Button>
              <Link className="btn" to="/time-tracking" search={{ clientId: client.id, month }}>
                View work
              </Link>
            </div>
          </div>
        ))}
      </div>
    </>
  )
}
