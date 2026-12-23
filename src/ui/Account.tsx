import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import { Textarea } from '@ui-sdk/react/textarea'
import { useEffect, useState } from 'react'
import type { Client, Run } from '../lib/types'
import { api, Brand, Checkbox, Modal, CopyLink, useTask, useConfirmation } from './shared'
export type Status = { owner?: string; setup: boolean; today: string; timezone: string }
type Redirect = { url?: string }
export function Account({ status, connect }: { status: Status; connect: boolean }) {
  const { busy, error, act } = useTask()
  const query = location.search.slice(1)
  const params = new URLSearchParams(query)
  const setup = status.setup
  const permissions = (params.get('scope') ?? 'work:read work:write').split(' ')
  const [write, setWrite] = useState(permissions.includes('work:write'))
  async function consent(accept: boolean) {
    const selected = permissions.filter((s) => write || s !== 'work:write')
    const r = await api<Redirect>('auth/oauth2/consent', {
      accept,
      oauth_query: query,
      scope: selected.join(' '),
    })
    if (!r.url) throw Error('Start the connection again.')
    location.assign(r.url)
  }
  return (
    <main className="auth">
      <Brand />
      <section className="panel">
        <div className="art">
          <img alt="" src="/sailing.svg" />
        </div>
        {status.owner && connect ? (
          <div className="stack inset">
            <h1>Connect to WaveBook</h1>
            <p>
              Only approve a connection you started. This client can read work logs, projects and custom
              fields.
            </p>
            <div className="small wrap">{params.get('redirect_uri')}</div>
            {permissions.includes('work:write') && (
              <label className="choice">
                <Checkbox checked={write} onChange={setWrite} /> Allow adding and editing work
              </label>
            )}
            {permissions.includes('offline_access') && (
              <p className="small">Access continues until you disconnect the client in Settings.</p>
            )}
            {error}
            <div className="row">
              <Button className="btn" disabled={busy} onClick={() => act(() => consent(false))}>
                Deny
              </Button>
              <Button className="btn primary" disabled={busy} onClick={() => act(() => consent(true))}>
                Allow access
              </Button>
            </div>
          </div>
        ) : (
          <form
            className="stack inset"
            onSubmit={(e) => {
              e.preventDefault()
              const data = Object.fromEntries(new FormData(e.currentTarget))
              act(async () => {
                if (setup) await api('setup', data)
                const result = await api<Redirect>('auth/sign-in/email', {
                  email: data.email,
                  password: data.password,
                  ...(connect ? { oauth_query: query } : {}),
                })
                if (connect && result.url) location.assign(result.url)
                else location.reload()
              })
            }}
          >
            <h1>{setup ? 'Set up WaveBook' : 'Welcome back'}</h1>
            {setup && (
              <>
                <label>
                  Setup key
                  <Input type="password" name="key" required className="field" autoComplete="off" />
                </label>
                <p className="small">Use WAVEBOOK_SETUP_KEY from your deployment or local .dev.vars file.</p>
                <label>
                  Your name
                  <Input className="field" name="name" required autoComplete="name" />
                </label>
              </>
            )}
            <label>
              Email
              <Input className="field" type="email" name="email" autoComplete="username" required />
            </label>
            <label>
              Password
              <Input
                className="field"
                type="password"
                name="password"
                autoComplete={setup ? 'new-password' : 'current-password'}
                minLength={12}
                required
                placeholder={setup ? 'At least 12 characters' : ''}
              />
            </label>
            {error}
            <Button type="submit" className="btn primary" disabled={busy}>
              {setup ? 'Create owner account' : 'Sign in'}
            </Button>
          </form>
        )}
      </section>
    </main>
  )
}
export function ClientEditor({
  client,
  run,
  done,
  close,
}: {
  client?: Client
  run: Run
  done: (id: string) => void
  close: () => void
}) {
  const { act, busy, error } = useTask()
  return (
    <Modal initialFocus="input[name=name]" title={client ? 'Edit client' : 'Add client'} onClose={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          const data = new FormData(e.currentTarget)
          const parts = {
            name: String(data.get('name')).trim(),
            rateCents: Math.round(Number(data.get('rate')) * 100),
            currency: String(data.get('currency')).toUpperCase(),
            projects: String(data.get('projects'))
              .split('\n')
              .map((p) => p.trim())
              .filter(Boolean),
          }
          act(async () => {
            const result = await run(
              client ? { op: 'editClient', id: client.id, ...parts } : { op: 'addClient', ...parts },
            )
            done(result.id)
          })
        }}
      >
        <label>
          Client name
          <Input className="field" required name="name" defaultValue={client?.name} />
        </label>
        <label>
          Projects, one per line
          <Textarea className="field" name="projects" rows={3} defaultValue={client?.projects.join('\n')} />
        </label>
        <div className="row">
          <label>
            Hourly rate
            <Input
              className="field"
              name="rate"
              type="number"
              min="0"
              step="0.01"
              placeholder="Optional"
              defaultValue={client && String(client.rateCents / 100)}
            />
          </label>
          <label>
            Currency
            <Input
              className="field"
              name="currency"
              required
              pattern="[A-Za-z]{3}"
              maxLength={3}
              defaultValue={client?.currency ?? 'USD'}
            />
          </label>
        </div>
        {error}
        <Button type="submit" disabled={busy} className="btn primary">
          {client ? 'Save client' : 'Add client'}
        </Button>
      </form>
    </Modal>
  )
}
type Connection = { id: string; name: string; scopes: string }
export function Settings({ status }: { status: Status }) {
  const [ask, confirmation] = useConfirmation()
  const [apps, setApps] = useState<Connection[]>([])
  const { act, error, busy } = useTask()
  const load = async () => setApps(await api<Connection[]>('connections'))
  useEffect(() => {
    void act(load)
  }, [act])
  return (
    <div className="stack">
      {confirmation}
      <h1>Settings</h1>
      <section className="panel stack inset">
        <h2>Connected apps</h2>
        <p>Use this MCP address to connect an assistant to your work logs.</p>
        <CopyLink url={location.origin + '/api/mcp'} />
        {apps.length === 0 && <p className="small">No connected apps yet.</p>}
        {apps.map((app) => (
          <div className="row between" key={app.id}>
            <div>
              <strong>{app.name || 'MCP client'}</strong>
              <p className="small">{app.scopes.includes('work:write') ? 'Read and write' : 'Read only'}</p>
            </div>
            <Button
              className="btn"
              disabled={busy}
              onClick={() =>
                act(async () => {
                  await api('disconnect', { id: app.id })
                  await load()
                })
              }
            >
              Disconnect
            </Button>
          </div>
        ))}
      </section>
      <section className="panel stack inset">
        <h2>Business data</h2>
        <p>
          Back up your entries, saved reports, and invoices. Backups contain private data. Keep them in a safe
          place. Restoring requires an empty workspace. You’ll need to reconnect apps and create new links.
        </p>
        <div className="row wrap">
          <a className="btn" href="/api/backup" download>
            Download backup
          </a>
          <label className="btn">
            Restore backup
            <Input
              type="file"
              className="sr-only"
              accept=".json"
              disabled={busy}
              onChange={async (e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (
                  file &&
                  (await ask({
                    title: 'Restore this backup?',
                    description:
                      'WaveBook will import the file into your empty workspace. You will need to reconnect apps and create new links.',
                    action: 'Restore backup',
                  }))
                )
                  act(async () => {
                    await api('restore', JSON.parse(await file.text()))
                    location.reload()
                  })
              }}
            />
          </label>
        </div>
      </section>
      {error}
      <div className="row between">
        <p className="small">
          {status.owner} · {status.timezone}
        </p>
        <Button
          className="btn"
          onClick={() =>
            act(async () => {
              await api('auth/sign-out', {})
              location.replace('/')
            })
          }
        >
          Sign out
        </Button>
      </div>
    </div>
  )
}
