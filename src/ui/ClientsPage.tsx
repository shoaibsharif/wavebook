import { useState } from 'react'
import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import { Mail, MapPin, Plus } from 'lucide-react'
import { money } from '../lib/invoice'
import type { BillingMethod, Client, Project } from '../lib/types'
import { ArchiveButton, RateField, useArchiveFilter, useTask } from './shared'
import { Modal } from './Account'
import { SelectField, useWorkspace } from './Workspace'

const methods: Record<BillingMethod, string> = {
  client_rate: 'Client rate',
  project_rate: 'Project rate',
  service_rate: 'Service rates',
  flat_rate: 'Flat rate',
}

export function ClientsPage() {
  const { state, editClient } = useWorkspace()
  const { visible, toggle } = useArchiveFilter(state.clients)
  const projects = new Map<string, Project[]>()
  for (const project of state.projects) {
    const list = projects.get(project.clientId) ?? []
    list.push(project)
    projects.set(project.clientId, list)
  }
  return (
    <>
      <div className="page-head">
        <h1>Clients</h1>
        <div className="row wrap">
          {toggle}
          <Button className="btn primary" onClick={() => editClient('new')}>
            <Plus /> Add client
          </Button>
        </div>
      </div>
      <div className="stack">
        {!visible.length && (
          <p className="panel inset">
            {state.clients.length ? 'No active clients.' : 'Add a client to start logging work.'}
          </p>
        )}
        {visible.map((client) => (
          <ClientCard key={client.id} client={client} projects={projects.get(client.id) ?? []} />
        ))}
      </div>
    </>
  )
}

function ClientCard({ client, projects }: { client: Client; projects: Project[] }) {
  const { run, editClient } = useWorkspace()
  const [editor, setEditor] = useState<Project | 'new'>()
  const { visible, toggle } = useArchiveFilter(projects, 'Show archived projects')
  const terms = client.paymentTermsDays
  return (
    <section className="panel inset stack">
      <div className="row between wrap">
        <div className="row wrap">
          <h2>{client.name}</h2>
          {client.archived && <span className="badge archived">Archived</span>}
        </div>
        <div className="row wrap actions">
          <Button className="btn" onClick={() => editClient(client)}>
            Edit
          </Button>
          <ArchiveButton
            archived={client.archived}
            onChange={(archived) => run({ op: 'editClient', id: client.id, archived })}
          />
        </div>
      </div>
      <div className="client-details">
        {(client.email || client.billingAddress) && (
          <div className="client-contact">
            {client.email && (
              <p className="row">
                <Mail size={16} />
                {client.email}
              </p>
            )}
            {client.billingAddress && (
              <p className="row top">
                <MapPin size={16} />
                <span>{client.billingAddress}</span>
              </p>
            )}
          </div>
        )}
        <div>
          <p className="small">Hourly rate</p>
          {money(client.rateCents, client.currency)}/hr {client.currency}
        </div>
        <div>
          <p className="small">Payment terms</p>
          {terms === null ? 'Default terms' : terms === 0 ? 'Due on receipt' : 'Net ' + terms}
        </div>
      </div>
      <div className="project-list">
        <div className="row between wrap">
          <h3>Projects</h3>
          <div className="row wrap actions">
            {toggle}
            <Button className="btn" onClick={() => setEditor('new')}>
              <Plus /> Add project
            </Button>
          </div>
        </div>
        {!visible.length && (
          <p className="small mt-3">{projects.length ? 'No active projects.' : 'No projects yet.'}</p>
        )}
        {visible.map((project) => (
          <div className="list" key={project.id}>
            <div className="row wrap">
              <strong>{project.name}</strong>
              <span className="badge">{methods[project.billingMethod]}</span>
              {project.archived && <span className="badge archived">Archived</span>}
              {project.billingMethod === 'project_rate' && (
                <span>{money(project.rateCents, client.currency)}/hr</span>
              )}
              {project.billingMethod === 'flat_rate' && (
                <span>{money(project.rateCents, client.currency)}</span>
              )}
            </div>
            <div className="row wrap actions">
              <Button className="btn" onClick={() => setEditor(project)}>
                Edit
              </Button>
              <ArchiveButton
                archived={project.archived}
                onChange={(archived) => run({ op: 'editProject', id: project.id, archived })}
              />
            </div>
          </div>
        ))}
      </div>
      {editor && (
        <ProjectEditor
          clientId={client.id}
          project={editor === 'new' ? undefined : editor}
          close={() => setEditor(undefined)}
        />
      )}
    </section>
  )
}

function ProjectEditor({
  clientId,
  project,
  close,
}: {
  clientId: string
  project?: Project
  close: () => void
}) {
  const { run } = useWorkspace()
  const { act, busy, error } = useTask()
  const [billingMethod, setMethod] = useState<BillingMethod>(project?.billingMethod ?? 'client_rate')
  const priced = billingMethod === 'project_rate' || billingMethod === 'flat_rate'
  return (
    <Modal initialFocus="input[name=name]" title={project ? 'Edit project' : 'Add project'} onClose={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          const data = new FormData(e.currentTarget)
          const fields = {
            name: String(data.get('name')).trim(),
            billingMethod,
            rateCents: priced
              ? Math.round(Number(data.get('rate')) * 100)
              : project?.billingMethod === billingMethod
                ? project.rateCents
                : 0,
          }
          act(async () => {
            await run(
              project
                ? { op: 'editProject', id: project.id, ...fields }
                : { op: 'addProject', clientId, ...fields },
            )
            close()
          })
        }}
      >
        <label>
          Project name
          <Input className="field" name="name" required maxLength={200} defaultValue={project?.name} />
        </label>
        <SelectField label="Billing method" options={methods} value={billingMethod} onChange={setMethod} />
        {priced && (
          <RateField
            label={billingMethod === 'flat_rate' ? 'Flat price' : 'Hourly rate'}
            cents={project?.rateCents}
          />
        )}
        {error}
        <Button type="submit" className="btn primary" disabled={busy}>
          {project ? 'Save project' : 'Add project'}
        </Button>
      </form>
    </Modal>
  )
}
