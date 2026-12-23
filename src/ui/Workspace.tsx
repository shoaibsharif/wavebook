import { createContext, useContext, useEffect, useState } from 'react'
import { Link, Outlet, useRouter } from '@tanstack/react-router'
import { Settings as Gear, PlugZap } from 'lucide-react'
import type { Client, Outcome, Run, Workspace } from '../lib/types'
import { ClientEditor, type Status } from './Account'
import { api, Brand } from './shared'

type Owner = Status & { owner: string }
type WorkspaceContext = {
  status: Owner
  state: Workspace
  run: Run
  editClient: (client: Client | 'new') => void
}

const Context = createContext<WorkspaceContext | null>(null)
export function useWorkspace() {
  const value = useContext(Context)
  if (!value) throw Error('Workspace layout is missing.')
  return value
}

export function WorkspaceLayout({ status, state }: { status: Owner; state: Workspace }) {
  const router = useRouter()
  const [dialog, setDialog] = useState<Client | 'new'>()
  useEffect(
    () =>
      router.subscribe('onBeforeNavigate', ({ pathChanged }) => {
        if (pathChanged) setDialog(undefined)
      }),
    [router],
  )

  useEffect(() => {
    if (dialog) return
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
  }, [dialog, state.revision, router])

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
  return (
    <>
      <header className="bar">
        <Brand />
        <nav aria-label="Workspace">
          <Link to="/clients">Clients</Link>
          <Link to="/time-tracking">Time tracking</Link>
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
        <Context.Provider value={{ status, state, run, editClient: setDialog }}>
          <Outlet />
        </Context.Provider>
        {dialog && (
          <ClientEditor client={dialog === 'new' ? undefined : dialog} run={run} close={close} done={close} />
        )}
      </main>
    </>
  )
}
