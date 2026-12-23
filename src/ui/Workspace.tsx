import { createContext, useContext, useEffect, useState } from 'react'
import { Link, Outlet, useMatchRoute, useNavigate, useRouter } from '@tanstack/react-router'
import { Settings as Gear, PlugZap } from 'lucide-react'
import type { Client, Outcome, Publication, Run, Workspace } from '../lib/types'
import { ClientEditor, type Status } from './Account'
import { InvoiceDialog } from './Invoices'
import { api, Brand } from './shared'

type Owner = Status & { owner: string }
type Dialog = { kind: 'client'; client: Client | 'new' } | { kind: 'invoice'; publicationId: string }

export function readPeriod(search: Record<string, unknown>): Partial<Period> {
  const { clientId, month } = search
  return {
    clientId: typeof clientId === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(clientId) ? clientId : undefined,
    month:
      typeof month === 'string' && month >= '1970-01' && /^\d{4}-(0[1-9]|1[0-2])$/.test(month)
        ? month
        : undefined,
  }
}

type Period = { clientId: string; month: string }
type WorkspaceContext = Period & {
  status: Owner
  state: Workspace
  run: Run
  rememberPeriod: (period: Period) => void
  editClient: (client: Client | 'new') => void
  openInvoice: (publication: Publication) => void
  links: Record<string, string>
  remember: (id: string, token?: string) => void
}

const Context = createContext<WorkspaceContext | null>(null)
export function useWorkspace() {
  const value = useContext(Context)
  if (!value) throw Error('Workspace layout is missing.')
  return value
}

export function WorkspaceLayout({ status, state }: { status: Owner; state: Workspace }) {
  const router = useRouter()
  const navigate = useNavigate()
  const match = useMatchRoute()
  const [period, rememberPeriod] = useState({ clientId: '', month: status.today.slice(0, 7) })
  const [dialog, setDialog] = useState<Dialog>()
  const [links, setLinks] = useState<Record<string, string>>({})
  const invoiceSource =
    dialog?.kind === 'invoice' && state.publications.find((p) => p.id === dialog.publicationId)
  const paused = Boolean(dialog || match({ to: '/reports/$reportId' }))
  useEffect(
    () =>
      router.subscribe('onBeforeNavigate', ({ pathChanged }) => {
        if (pathChanged) setDialog(undefined)
      }),
    [router],
  )

  useEffect(() => {
    if (paused) return
    const check = async () => {
      if (document.hidden) return
      const revision = await api<number>('revision').catch(() => null)
      if (revision !== state.revision) await router.invalidate()
    }
    const id = setInterval(check, 20000)
    window.addEventListener('focus', check)
    return () => {
      clearInterval(id)
      window.removeEventListener('focus', check)
    }
  }, [paused, state.revision, router])

  const run: Run = async (action) => {
    const command = { ...action, requestId: crypto.randomUUID() }
    try {
      return await api<Outcome>('run', command)
    } catch (error) {
      if (!(error instanceof TypeError)) throw error
      return await api<Outcome>('run', command)
    } finally {
      await router.invalidate({ sync: true })
    }
  }

  function close() {
    setDialog(undefined)
  }
  function selectClient(clientId: string) {
    close()
    const next = { ...period, clientId }
    rememberPeriod(next)
    if (match({ to: '/time-tracking' })) void navigate({ to: '/time-tracking', search: next, replace: true })
  }

  return (
    <>
      <header className="bar">
        <Brand />
        <nav aria-label="Workspace">
          <Link to="/clients">Clients</Link>
          <Link
            to="/time-tracking"
            search={period.clientId ? period : {}}
            activeOptions={{ includeSearch: false }}
          >
            Time tracking
          </Link>
          <Link to="/reports">Reports</Link>
          <Link to="/invoices">Invoices</Link>
        </nav>
        <div className="row tools">
          <Link to="/settings" aria-label="Connect MCP" title="Connect MCP" className="icon">
            <PlugZap size={20} />
          </Link>
          <Link to="/settings" aria-label="Settings" className="icon">
            <Gear size={20} />
          </Link>
          <Link to="/settings" className="avatar" aria-label="Owner account">
            {status.owner[0].toUpperCase()}
          </Link>
        </div>
      </header>
      <main className="main">
        <Context.Provider
          value={{
            status,
            state,
            run,
            ...period,
            rememberPeriod,
            editClient: (client) => setDialog({ kind: 'client', client }),
            openInvoice: (p) => setDialog({ kind: 'invoice', publicationId: p.id }),
            links,
            remember: (id, token) =>
              setLinks((old) => ({ ...old, [id]: token ? location.origin + '/s/' + token : '' })),
          }}
        >
          <Outlet />
        </Context.Provider>
        {dialog?.kind === 'client' && (
          <ClientEditor
            client={dialog.client === 'new' ? undefined : dialog.client}
            run={run}
            close={close}
            done={selectClient}
          />
        )}
        {invoiceSource && (
          <InvoiceDialog
            publication={invoiceSource}
            invoice={state.invoices.find((i) => i.publicationId === invoiceSource.id)}
            client={state.clients.find((c) => c.id === invoiceSource.clientId)!}
            run={run}
            owner={status.owner}
            close={close}
            link={links[invoiceSource.id]}
          />
        )}
      </main>
    </>
  )
}
