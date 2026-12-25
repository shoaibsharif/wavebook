import { createContext, useContext, useEffect, useState } from 'react'
import { Link, Outlet, useRouter } from '@tanstack/react-router'
import { Select, SelectContent, SelectLabel, SelectTrigger, SelectValue } from '@ui-sdk/react/select'
import { Settings as Gear, PlugZap, ChevronDown } from 'lucide-react'
import type { Client, Outcome, Run, Workspace } from '../lib/types'
import { ClientEditor, type Status } from './Account'
import { api } from './shared'

type Owner = Status & { owner: string }
type WorkspaceContext = {
  status: Owner
  state: Workspace
  run: Run
  refresh: () => Promise<void>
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
  const businessName = state.billing.businessName.trim()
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

  const refresh = () => router.invalidate({ sync: true })

  function close() {
    setDialog(undefined)
  }
  return (
    <>
      <header className="bar">
        {businessName && (
          <Link className="brand-plain" to="/time-tracking">
            {businessName}
          </Link>
        )}
        <nav aria-label="Workspace">
          <Link to="/clients">Clients</Link>
          <Link to="/time-tracking" aria-label="Time tracking">
            <span>
              Time<span className="nav-tail"> tracking</span>
            </span>
          </Link>
          <Link to="/expenses">Expenses</Link>
          <Link to="/invoices">Invoices</Link>
          <Link to="/reports">Reports</Link>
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
        <Context.Provider value={{ status, state, run, refresh, editClient: setDialog }}>
          <Outlet />
        </Context.Provider>
        {dialog && (
          <ClientEditor
            defaultCurrency={state.billing.defaultCurrency}
            client={dialog === 'new' ? undefined : dialog}
            run={run}
            close={close}
            done={close}
          />
        )}
      </main>
    </>
  )
}

export function SelectField<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string
  value: T
  options: Record<T, string>
  onChange: (value: T) => void
  disabled?: boolean
}) {
  const items = (Object.keys(options) as T[]).map((key) => ({ value: key, label: options[key] }))
  return (
    <Select<T>
      items={items}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null) onChange(next)
      }}
    >
      <div className="select-field">
        <SelectLabel>{label}</SelectLabel>
        <SelectTrigger className="field row between" disabled={disabled}>
          <SelectValue />
          <ChevronDown size={17} />
        </SelectTrigger>
      </div>
      <SelectContent className="select-menu" sideOffset={5} />
    </Select>
  )
}
