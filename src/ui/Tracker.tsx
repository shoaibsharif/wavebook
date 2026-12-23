import { Button } from '@ui-sdk/react/button'
import { Link } from '@tanstack/react-router'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@ui-sdk/react/menu'
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  EyeOff,
  FolderGit2,
  MoreHorizontal,
  Pencil,
  Plus,
  Share2,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react'
import type { Column, Entry, Run, WorkInput, Workspace } from '../lib/types'
import { LogForm } from './tracker/LogForm'
import { AddColumn, ColumnHeader, ConfirmDelete, EntryDialog, FieldCell } from './tracker/parts'
import {
  byRepo,
  clientColor,
  hours,
  message,
  monthLabel,
  shiftMonth,
  shortDate,
  toInput,
} from './tracker/util'
import './tracker.css'

const PR_COLUMN = 'wavebook.tracker.pullRequests'

type Props = {
  state: Workspace
  run: Run
  clientId: string
  setClientId: (id: string) => void
  month: string
  setMonth: (m: string) => void
  onAddClient: () => void
  today: string
}

export function Tracker({ state, run, clientId, setClientId, month, setMonth, onAddClient, today }: Props) {
  const [error, setError] = useState<string | null>(null)
  const [sort, setSort] = useState<'desc' | 'asc'>('desc')
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [editing, setEditing] = useState<Entry | null>(null)
  const [deleting, setDeleting] = useState<Entry | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [showPrs, setShowPrs] = useState(() => {
    try {
      return localStorage.getItem(PR_COLUMN) === 'true'
    } catch {
      return false
    }
  })
  const addColumnRef = useRef<HTMLButtonElement>(null)
  const descRef = useRef<HTMLInputElement>(null)

  const clients = state.clients
  const client = clients.find((c) => c.id === clientId)

  const entries = useMemo(
    () => state.entries.filter((e) => e.clientId === client?.id && e.date.startsWith(month)),
    [state.entries, client?.id, month],
  )
  const sorted = useMemo(() => {
    const list = [...entries]
    return list.sort(
      (a, b) =>
        (sort === 'desc' ? b.minutes - a.minutes : a.minutes - b.minutes) ||
        a.description.localeCompare(b.description),
    )
  }, [entries, sort])
  const columns = state.columns.filter((c) => !c.archived)
  const archived = state.columns.filter((c) => c.archived)
  const totalMinutes = entries.reduce((s, e) => s + e.minutes, 0)
  const prCount = showPrs ? new Set(entries.flatMap((e) => e.prs)).size : 0

  async function act(fn: () => Promise<unknown>, done?: string) {
    setError(null)
    try {
      await fn()
      if (done) setNotice(done)
      return true
    } catch (err) {
      setError(message(err))
      return false
    }
  }
  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 2600)
    return () => clearTimeout(t)
  }, [notice])

  const log = (entry: WorkInput) =>
    act(
      async () => {
        await run({ op: 'log', entry })
        if (!entry.date.startsWith(month)) setMonth(entry.date.slice(0, 7))
      },
      `Logged ${hours(entry.minutes)} h`,
    )
  const update = (e: Entry, entry: WorkInput) =>
    act(() => run({ op: 'update', id: e.id, expectedRevision: e.revision, entry }), 'Entry updated')
  const remove = (e: Entry) =>
    act(() => run({ op: 'remove', id: e.id, expectedRevision: e.revision }), 'Entry deleted')
  const saveField = (e: Entry, col: Column, value: string) =>
    act(() =>
      run({
        op: 'update',
        id: e.id,
        expectedRevision: e.revision,
        entry: toInput(e, { fields: { ...e.fields, [col.id]: value } }),
      }),
    )
  const position = (c: Column) => state.columns.findIndex((x) => x.id === c.id)
  const editColumn = (
    c: Column,
    patch: Partial<Pick<Column, 'label' | 'archived'>> & { position?: number },
  ) =>
    act(() =>
      run({
        op: 'editColumn',
        id: c.id,
        label: patch.label ?? c.label,
        archived: patch.archived ?? c.archived,
        position: patch.position ?? position(c),
      }),
    )
  const move = (c: Column, dir: -1 | 1) => {
    const i = columns.findIndex((x) => x.id === c.id)
    const neighbor = columns[i + dir]
    return neighbor ? editColumn(c, { position: position(neighbor) }) : Promise.resolve(false)
  }
  const toggle = (key: string) =>
    setOpen((s) => {
      const n = new Set(s)
      if (n.has(key)) n.delete(key)
      else n.add(key)
      return n
    })

  function togglePrs() {
    setShowPrs(!showPrs)
    try {
      localStorage.setItem(PR_COLUMN, String(!showPrs))
    } catch {
      // Keep the setting for this view if browser storage is unavailable.
    }
  }
  const colCount = 4 + Number(showPrs) + columns.length

  return (
    <div className="wbt">
      <div className="wbt-title-row">
        <h1 className="wbt-title">Time tracking</h1>
        <div className="wbt-toast-slot" aria-live="polite">
          {notice && (
            <div className="wbt-toast">
              <Check size={17} aria-hidden /> {notice}
            </div>
          )}
        </div>
        <Link
          className="wbt-btn wbt-btn-outline wbt-share"
          to="/reports/new"
          search={{ clientId, month }}
          disabled={!client}
        >
          <Share2 size={18} aria-hidden /> Share &amp; export
        </Link>
      </div>

      {error && (
        <div className="wbt-error" role="alert">
          <span>{error}</span>
          <Button
            type="button"
            className="wbt-icon-btn"
            aria-label="Dismiss error"
            onClick={() => setError(null)}
          >
            <X size={16} aria-hidden />
          </Button>
        </div>
      )}

      {!clients.length ? (
        <section className="wbt-empty-start" aria-labelledby="wbt-empty-title">
          <img src="/sailing.svg" alt="" className="wbt-empty-art" />
          <h2 id="wbt-empty-title" className="wbt-empty-title">
            Start your first work log
          </h2>
          <p className="wbt-empty-text">
            Add a client to log hours here or through MCP and share a monthly report.
          </p>
          <Button type="button" className="wbt-btn wbt-btn-primary" onClick={onAddClient}>
            <UserPlus size={18} aria-hidden /> Add your first client
          </Button>
        </section>
      ) : (
        <>
          <LogForm
            showPrs={showPrs}
            clients={clients}
            clientId={client?.id ?? ''}
            setClientId={setClientId}
            month={month}
            today={today}
            descRef={descRef}
            onLog={log}
          />

          <section className="wbt-sheet" aria-labelledby="wbt-month">
            <div className="wbt-hero">
              <div className="wbt-hero-main">
                <div className="wbt-hero-month">
                  <h2 id="wbt-month" className="wbt-month" aria-live="polite">
                    {monthLabel(month)}
                  </h2>
                  <div className="wbt-month-nav">
                    <Button
                      type="button"
                      className="wbt-round"
                      aria-label="Previous month"
                      onClick={() => setMonth(shiftMonth(month, -1))}
                    >
                      <ChevronLeft size={17} aria-hidden />
                    </Button>
                    <Button
                      type="button"
                      className="wbt-round"
                      aria-label="Next month"
                      onClick={() => setMonth(shiftMonth(month, 1))}
                    >
                      <ChevronRight size={17} aria-hidden />
                    </Button>
                  </div>
                </div>
                <div className="wbt-hero-meta">
                  <Menu>
                    <MenuTrigger
                      className="wbt-client-pill"
                      aria-label={`Client: ${client?.name ?? 'none'}. Change client`}
                    >
                      <span
                        className="wbt-dot"
                        style={{ background: clientColor(client?.id ?? '') }}
                        aria-hidden
                      />
                      <span className="wbt-client-name">{client?.name}</span>
                      <ChevronDown size={16} aria-hidden />
                    </MenuTrigger>
                    <MenuContent sideOffset={6} align="start" className="wbt-menu">
                      {clients.map((c) => (
                        <MenuItem key={c.id} className="wbt-menu-item" onSelect={() => setClientId(c.id)}>
                          <span className="wbt-dot" style={{ background: clientColor(c.id) }} aria-hidden />
                          <span className="wbt-grow">{c.name}</span>
                          {c.id === client?.id && <Check size={15} aria-label="Selected" />}
                        </MenuItem>
                      ))}
                      <MenuSeparator className="wbt-menu-sep" />
                      <MenuItem className="wbt-menu-item wbt-menu-accent" onSelect={onAddClient}>
                        <Plus size={15} aria-hidden /> New client
                      </MenuItem>
                    </MenuContent>
                  </Menu>
                  <span className="wbt-stats">
                    {entries.length} work {entries.length === 1 ? 'item' : 'items'}
                    {showPrs && (
                      <>
                        <span aria-hidden> · </span>
                        {prCount} pull {prCount === 1 ? 'request' : 'requests'}
                      </>
                    )}
                  </span>
                </div>
              </div>
              <img src="/sailing.svg" alt="" className="wbt-hero-art" />
              <div className="wbt-hero-total">
                <span className="wbt-total-label">Total hours</span>
                <span className="wbt-total">{hours(totalMinutes)}</span>
              </div>
            </div>

            <div className="wbt-table-wrap">
              <table className="wbt-table">
                <caption className="wbt-sr">
                  Work items for {client?.name} in {monthLabel(month)}, sorted by hours{' '}
                  {sort === 'desc' ? 'high to low' : 'low to high'}
                </caption>
                <thead>
                  <tr>
                    <th scope="col" className="wbt-th-item">
                      Work item
                    </th>
                    <th
                      scope="col"
                      className="wbt-th-hours"
                      aria-sort={sort === 'desc' ? 'descending' : 'ascending'}
                    >
                      <Button
                        type="button"
                        className="wbt-sort"
                        onClick={() => setSort((s) => (s === 'desc' ? 'asc' : 'desc'))}
                      >
                        {sort === 'desc' ? (
                          <ArrowDown size={14} aria-hidden />
                        ) : (
                          <ArrowUp size={14} aria-hidden />
                        )}
                        Hours
                        <span className="wbt-sr">, sort {sort === 'desc' ? 'ascending' : 'descending'}</span>
                      </Button>
                    </th>
                    <th scope="col" className="wbt-th-date">
                      Date
                    </th>
                    {showPrs && (
                      <th scope="col" className="wbt-th-prs">
                        <Menu>
                          <MenuTrigger className="wbt-col-btn">
                            Pull requests <ChevronDown className="wbt-col-icon" size={15} aria-hidden />
                          </MenuTrigger>
                          <MenuContent sideOffset={4} align="start" className="wbt-menu">
                            <MenuItem
                              className="wbt-menu-item"
                              onSelect={() => {
                                togglePrs()
                                addColumnRef.current?.focus()
                              }}
                            >
                              <EyeOff size={15} aria-hidden /> Hide pull requests
                            </MenuItem>
                          </MenuContent>
                        </Menu>
                      </th>
                    )}
                    {columns.map((c, i) => (
                      <th scope="col" key={c.id} className="wbt-th-custom">
                        <ColumnHeader
                          column={c}
                          first={i === 0}
                          last={i === columns.length - 1}
                          onRename={(label) => editColumn(c, { label })}
                          onMove={(d) => move(c, d)}
                          onArchive={() => editColumn(c, { archived: true })}
                        />
                      </th>
                    ))}
                    <th scope="col" className="wbt-th-actions">
                      <span className="wbt-th-divider" aria-hidden />
                      <AddColumn
                        ref={addColumnRef}
                        showPrs={showPrs}
                        onTogglePrs={togglePrs}
                        archived={archived}
                        onAdd={(label, type) =>
                          act(() => run({ op: 'addColumn', label, type }), `Added ${label} column`)
                        }
                        onRestore={(c) => editColumn(c, { archived: false })}
                      />
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {entries.length === 0 && (
                    <tr>
                      <td colSpan={colCount} className="wbt-empty-cell">
                        <div className="wbt-empty-month">
                          <p className="wbt-empty-head">
                            No work logged for {client?.name} in {monthLabel(month)}
                          </p>
                          <p>Describe the work, pick a date and enter your hours.</p>
                          <Button
                            type="button"
                            className="wbt-btn wbt-btn-soft"
                            onClick={() => descRef.current?.focus()}
                          >
                            <Plus size={17} aria-hidden /> Log first entry
                          </Button>
                        </div>
                      </td>
                    </tr>
                  )}
                  {sorted.map((entry) => {
                    const isOpen = open.has(entry.id)
                    const detailId = `wbt-d-${entry.id}`
                    return (
                      <Fragment key={entry.id}>
                        <tr className={`wbt-row${isOpen ? ' is-open' : ''}`}>
                          <td className="wbt-td-item">
                            <span className="wbt-item">{entry.description}</span>
                            {entry.project && <span className="wbt-project">{entry.project}</span>}
                          </td>
                          <td className="wbt-td-hours">{hours(entry.minutes)}</td>
                          <td className="wbt-td-date">
                            <time dateTime={entry.date}>{shortDate(entry.date)}</time>
                          </td>
                          {showPrs && (
                            <td className="wbt-td-prs">
                              <Prs
                                entry={entry}
                                open={isOpen}
                                controls={detailId}
                                onToggle={() => toggle(entry.id)}
                              />
                            </td>
                          )}
                          {columns.map((c) => (
                            <td key={c.id} className="wbt-td-custom" data-name={c.label}>
                              <FieldCell
                                column={c}
                                value={entry.fields[c.id] ?? ''}
                                label={entry.description}
                                onSave={(v) => saveField(entry, c, v)}
                              />
                            </td>
                          ))}
                          <td className="wbt-td-actions">
                            <Menu>
                              <MenuTrigger
                                className="wbt-icon-btn wbt-more"
                                aria-label={`Actions for ${entry.description}`}
                              >
                                <MoreHorizontal size={18} aria-hidden />
                              </MenuTrigger>
                              <MenuContent sideOffset={4} align="end" className="wbt-menu">
                                <MenuItem className="wbt-menu-item" onSelect={() => setEditing(entry)}>
                                  <Pencil size={15} aria-hidden /> Edit entry
                                </MenuItem>

                                <MenuItem className="wbt-menu-item" onSelect={() => toggle(entry.id)}>
                                  {isOpen ? (
                                    <ChevronUp size={15} aria-hidden />
                                  ) : (
                                    <ChevronDown size={15} aria-hidden />
                                  )}
                                  {isOpen ? 'Hide details' : 'Show details'}
                                </MenuItem>
                                <MenuSeparator className="wbt-menu-sep" />
                                <MenuItem
                                  className="wbt-menu-item wbt-menu-danger"
                                  onSelect={() => setDeleting(entry)}
                                >
                                  <Trash2 size={15} aria-hidden /> Delete
                                </MenuItem>
                              </MenuContent>
                            </Menu>
                          </td>
                        </tr>
                        {isOpen && (
                          <tr className="wbt-detail-row" id={detailId}>
                            <td colSpan={colCount}>
                              <Detail showPrs={showPrs} entry={entry} onEdit={setEditing} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {editing && (
        <EntryDialog
          showPrs={showPrs}
          entry={editing}
          today={today}
          client={client}
          onClose={() => setEditing(null)}
          onSave={update}
          onDelete={remove}
        />
      )}
      <ConfirmDelete
        target={deleting && { title: deleting.description, count: 1 }}
        onClose={() => setDeleting(null)}
        onConfirm={() => (deleting ? remove(deleting) : Promise.resolve(false))}
      />
    </div>
  )
}

function Prs({
  entry,
  open,
  controls,
  onToggle,
}: {
  entry: Entry
  open: boolean
  controls: string
  onToggle: () => void
}) {
  if (!entry.prs.length)
    return (
      <span className="wbt-none" aria-label="No pull requests">
        —
      </span>
    )
  if (entry.prs.length > 3)
    return (
      <Button
        type="button"
        className="wbt-pr-toggle"
        aria-expanded={open}
        aria-controls={controls}
        onClick={onToggle}
      >
        {entry.prs.length} PRs{' '}
        {open ? <ChevronUp size={15} aria-hidden /> : <ChevronDown size={15} aria-hidden />}
      </Button>
    )
  return (
    <span className="wbt-pr-inline">
      {byRepo(entry.prs).map(([repo, list], ri) => (
        <Fragment key={repo}>
          {ri > 0 && <span className="wbt-pr-sep">, </span>}
          {list.map((p, i) => (
            <Fragment key={p.url}>
              {i > 0 && <span className="wbt-pr-sep">, </span>}
              <a className="wbt-pr-link" href={p.url} target="_blank" rel="noreferrer">
                {i === 0 ? `${repo} ${p.label}` : p.label}
              </a>
            </Fragment>
          ))}
        </Fragment>
      ))}
    </span>
  )
}

function Detail({ showPrs, entry, onEdit }: { showPrs: boolean; entry: Entry; onEdit: (e: Entry) => void }) {
  return (
    <div className="wbt-detail">
      <div className="wbt-detail-entries">
        <p className="wbt-detail-title">Work entry</p>
        <ul>
          <li key={entry.id} className="wbt-entry">
            <span className="wbt-entry-date">{shortDate(entry.date)}</span>
            <span className="wbt-entry-note">
              {entry.note || entry.description}
              {entry.project && <span className="wbt-project">{entry.project}</span>}
            </span>
            <span className="wbt-entry-hours">{hours(entry.minutes)} h</span>
            <Button
              type="button"
              className="wbt-icon-btn"
              aria-label={`Edit entry from ${shortDate(entry.date)}`}
              onClick={() => onEdit(entry)}
            >
              <Pencil size={15} aria-hidden />
            </Button>
          </li>
        </ul>
      </div>
      {showPrs && (
        <div className="wbt-detail-prs">
          <p className="wbt-detail-title">
            {entry.prs.length} pull {entry.prs.length === 1 ? 'request' : 'requests'}
          </p>
          {entry.prs.length === 0 ? (
            <p className="wbt-muted">No pull requests linked yet. Edit an entry to add some.</p>
          ) : (
            <dl className="wbt-repos">
              {byRepo(entry.prs).map(([repo, list]) => (
                <div key={repo} className="wbt-repo">
                  <dt>
                    <FolderGit2 size={15} aria-hidden /> {repo}
                  </dt>
                  <dd>
                    {list.map((p) => (
                      <a
                        key={p.url}
                        className="wbt-pr-link"
                        href={p.url}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`${repo} ${p.label}`}
                      >
                        {p.label}
                      </a>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      )}
    </div>
  )
}
