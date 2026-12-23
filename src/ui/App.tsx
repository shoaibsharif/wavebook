import { useCallback, useState, useEffect, useRef } from 'react'
import { Settings as Gear, Plus, FileText, PlugZap } from 'lucide-react'
import { api, Brand } from './shared'
import { Account, Settings, ClientEditor, type Status } from './Account'
import { Tracker } from './Tracker'
import { Share, PublicPage } from './Reports'
import { InvoiceDialog } from './Invoices'
import { money, monthLabel } from '../lib/report'
import type { Client, Outcome, Workspace, Report, Run } from '../lib/types'

const nav = {
  work: 'Time tracking',
  clients: 'Clients',
  reports: 'Reports',
  invoices: 'Invoices',
  settings: 'Settings',
}
type Tab = keyof typeof nav
function currentTab(): Tab {
  const key = location.hash.slice(1)
  return Object.hasOwn(nav, key) ? (key as Tab) : 'work'
}
export function App() {
  const [status, setStatus] = useState<Status>(),
    [shared, setShared] = useState<Report>(),
    [failure, fail] = useState('')
  useEffect(() => {
    const match = location.pathname.match(/^\/s\/([a-zA-Z0-9_-]+)$/)
    if (match) {
      api<Report>('shared/' + match[1])
        .then(setShared)
        .catch((err) => fail(err.message))
      const check = () => {
        if (!document.hidden) api<Report>('shared/' + match[1]).catch((err) => fail(err.message))
      }
      document.addEventListener('visibilitychange', check)
      return () => document.removeEventListener('visibilitychange', check)
    }
    api<Status>('status')
      .then(setStatus)
      .catch((err) => fail(err.message))
  }, [])
  if (failure)
    return (
      <main className="auth">
        <Brand />
        <div role="alert" className="panel inset">
          {failure}
        </div>
      </main>
    )
  if (shared)
    return (
      <>
        <header className="bar">
          <Brand />
        </header>
        <main className="main">
          <PublicPage report={shared} />
        </main>
      </>
    )
  if (!status)
    return (
      <main className="auth">
        <Brand />
        <p role="status">Opening workspace…</p>
      </main>
    )
  if (!status.owner || location.pathname === '/connect')
    return <Account status={status} connect={location.pathname === '/connect'} />
  return <Dashboard status={status} />
}
function Dashboard({ status }: { status: Status }) {
  const [state, setState] = useState<Workspace>()
  const [tab, setTab] = useState<Tab>(currentTab)
  const [clientId, setClientId] = useState(''),
    [month, setMonth] = useState(status.today.slice(0, 7))
  const [edit, setEdit] = useState<Client | 'new'>(),
    [share, setShare] = useState<string>(),
    [billing, setBilling] = useState<string>()
  const [links, setLinks] = useState<Record<string, string>>({})
  const [failure, fail] = useState('')
  const serial = useRef(0)
  const refresh = useCallback(() => {
    const key = ++serial.current
    return api<Workspace>('workspace').then(
      (next) => {
        if (key !== serial.current) return
        setState(next)
        fail('')
      },
      (err: unknown) => {
        if (key !== serial.current) return
        if (err instanceof Error && err.message === 'Sign in to continue.') location.reload()
        else fail('Could not load the workspace. Check your connection and reload.')
      },
    )
  }, [])
  useEffect(() => {
    const route = () => {
      setTab(currentTab())
      setShare(undefined)
      setBilling(undefined)
      setEdit(undefined)
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', route)
    void refresh()
    return () => window.removeEventListener('hashchange', route)
  }, [refresh])
  useEffect(() => {
    const check = async () => {
      if (document.hidden || share || edit || billing) return
      try {
        if ((await api<number>('revision')) !== state?.revision) await refresh()
      } catch {
        await refresh()
      }
    }
    const id = setInterval(check, 20000)
    window.addEventListener('focus', check)
    return () => {
      clearInterval(id)
      window.removeEventListener('focus', check)
    }
  }, [share, edit, billing, state?.revision, refresh])
  const run: Run = async (action) => {
    const command = { ...action, requestId: crypto.randomUUID() }
    let outcome: Outcome
    try {
      outcome = await api<Outcome>('run', command)
    } catch (e) {
      if (!(e instanceof TypeError)) {
        await refresh()
        throw e
      }
      outcome = await api<Outcome>('run', command)
    }
    await refresh()
    return outcome
  }
  const publication = state?.publications.find((p) => p.id === share)
  const invoiceSource = state?.publications.find((p) => p.id === billing)
  function go(target: Tab) {
    setShare(undefined)
    setTab(target)
    location.hash = target
  }
  function openReport(id: string) {
    setShare(id)
    window.scrollTo(0, 0)
  }
  const items = state?.publications.slice().reverse() ?? []
  return (
    <>
      <header className="bar">
        <Brand />
        <nav>
          {(['clients', 'work', 'reports', 'invoices'] as const).map((k) => (
            <button key={k} aria-current={tab === k ? 'page' : undefined} onClick={() => go(k)}>
              {nav[k]}
            </button>
          ))}
        </nav>
        <div className="row tools">
          <button
            aria-label="Connect MCP"
            title="Connect MCP"
            className="icon"
            onClick={() => go('settings')}
          >
            <PlugZap size={20} />
          </button>
          <button aria-label="Settings" className="icon" onClick={() => go('settings')}>
            <Gear size={20} />
          </button>
          <button className="avatar" aria-label="Owner account" onClick={() => go('settings')}>
            {status.owner?.[0].toUpperCase()}
          </button>
        </div>
      </header>
      <main className="main">
        {failure && <p className="warning">{failure}</p>}
        {!state ? null : share ? (
          <Share
            key={share}
            state={state}
            run={run}
            clientId={clientId}
            month={month}
            publication={publication}
            back={() => go(publication ? 'reports' : 'work')}
            onInvoice={(p) => setBilling(p.id)}
            onSaved={openReport}
            links={links}
            remember={(id, token) =>
              setLinks((old) => ({ ...old, [id]: token ? location.origin + '/s/' + token : '' }))
            }
          />
        ) : tab === 'work' ? (
          <Tracker
            state={state}
            run={run}
            {...{ clientId, setClientId, month, setMonth }}
            today={status.today}
            onAddClient={() => setEdit('new')}
            onShare={() => openReport('new')}
          />
        ) : tab === 'clients' ? (
          <>
            <div className="page-head">
              <h1>Clients</h1>
              <button className="btn primary" onClick={() => setEdit('new')}>
                <Plus />
                Add client
              </button>
            </div>
            <div className="panel inset">
              {state.clients.length === 0 && <p>Add a client to start logging work.</p>}
              {state.clients.map((c) => (
                <div className="list" key={c.id}>
                  <div>
                    <h3>{c.name}</h3>
                    <p className="small">
                      {c.projects.join(' · ') || 'No projects'}
                      {c.rateCents ? ' · ' + money(c.rateCents, c.currency) + '/hour' : ''}
                    </p>
                  </div>
                  <div className="row wrap">
                    <button className="btn" onClick={() => setEdit(c)}>
                      Edit
                    </button>
                    <button
                      className="btn"
                      onClick={() => {
                        setClientId(c.id)
                        go('work')
                      }}
                    >
                      View work
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : tab === 'settings' ? (
          <Settings status={status} />
        ) : (
          <>
            <div className="page-head">
              <h1>{nav[tab]}</h1>
              <button className="btn primary" onClick={() => go(tab === 'reports' ? 'work' : 'reports')}>
                {tab === 'reports' ? 'Go to time tracking' : 'Choose a work log'}
              </button>
            </div>
            <section className="panel inset">
              <h3 className="mb">{tab === 'reports' ? 'Saved work logs' : 'Invoices by work log'}</h3>
              {!(tab === 'reports' ? items : state.invoices).length && (
                <p className="small">
                  {tab === 'reports'
                    ? 'Use Share & export in Time tracking to save your first work log.'
                    : 'Open a saved work log to create an invoice.'}
                </p>
              )}
              {items.map((p) => {
                const invoice = state.invoices.find((i) => i.publicationId === p.id)
                if (tab === 'invoices' && !invoice) return null
                return (
                  <div className="list" key={p.id}>
                    <div>
                      <h3>
                        {p.report.client} · {monthLabel(p.report.month)} · v{p.report.version}
                      </h3>
                      <p className="small">
                        {tab === 'invoices' && invoice
                          ? (invoice.number ?? 'Draft') + ' · ' + money(invoice.amountCents, invoice.currency)
                          : [
                              p.active ? 'Active link' : 'Private',
                              p.changed ? 'Tracker changed' : '',
                              invoice?.number ?? (invoice ? 'Draft' : ''),
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                      </p>
                    </div>
                    <div className="row wrap">
                      <button className="btn" onClick={() => openReport(p.id)}>
                        <FileText />
                        View work log
                      </button>
                      <button className="btn" onClick={() => setBilling(p.id)}>
                        {invoice ? 'View invoice' : 'Create invoice'}
                      </button>
                    </div>
                  </div>
                )
              })}
            </section>
          </>
        )}
        {edit && (
          <ClientEditor
            client={edit === 'new' ? undefined : edit}
            run={run}
            close={() => setEdit(undefined)}
            done={(id) => {
              setEdit(undefined)
              setClientId(id)
            }}
          />
        )}
        {state && invoiceSource && (
          <InvoiceDialog
            publication={invoiceSource}
            invoice={state.invoices.find((i) => i.publicationId === invoiceSource.id)}
            client={state.clients.find((c) => c.id === invoiceSource.clientId)!}
            run={run}
            owner={status.owner!}
            close={() => setBilling(undefined)}
            link={links[invoiceSource.id]}
          />
        )}
      </main>
    </>
  )
}
