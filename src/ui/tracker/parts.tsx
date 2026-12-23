import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { Popover } from '@base-ui/react/popover'
import {
  ArrowLeft,
  ArrowRight,
  Archive,
  Hash,
  Link2,
  Loader2,
  Lock,
  Plus,
  RotateCcw,
  Trash2,
  Type,
  X,
} from 'lucide-react'
import type { Client, Column, Entry, WorkInput } from '../../lib/types'
import { hours, isHttps, parseHours, splitUrls, toInput } from './util'

export const TYPE_ICON = { text: Type, number: Hash, url: Link2 } as const
const TYPE_LABEL = { text: 'Text', number: 'Number', url: 'Link' } as const

export function validField(type: Column['type'], v: string) {
  if (!v) return null
  if (type === 'number' && !/^-?\d+(\.\d+)?$/.test(v)) return 'Use a number, like 12 or 3.5.'
  if (type === 'url' && !isHttps(v)) return 'Links must start with https://'
  return null
}

function Modal({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean
  onClose: () => void
  title: string
  children: ReactNode
}) {
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="wbt-backdrop" />
        <Dialog.Popup className="wbt-dialog">
          <div className="wbt-pop-head">
            <Dialog.Title className="wbt-pop-title">{title}</Dialog.Title>
            <Dialog.Close className="wbt-icon-btn" aria-label="Close">
              <X size={18} aria-hidden />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function EntryDialog({
  entry,
  client,
  onClose,
  onSave,
  onDelete,
}: {
  entry: Entry | null
  client?: Client
  onClose: () => void
  onSave: (e: Entry, input: WorkInput) => Promise<boolean>
  onDelete: (e: Entry) => Promise<boolean>
}) {
  const id = useId()
  const [f, setF] = useState({ description: '', date: '', project: '', hours: '', prs: '', note: '' })
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  useEffect(() => {
    if (entry)
      setF({
        description: entry.description,
        date: entry.date,
        project: entry.project,
        hours: hours(entry.minutes).replace(/\.0$/, ''),
        prs: entry.prs.join('\n'),
        note: entry.note,
      })
    setProblem(null)
    setConfirm(false)
  }, [entry])
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF((s) => ({ ...s, [k]: e.target.value }))

  async function save(ev: FormEvent) {
    ev.preventDefault()
    if (!entry || busy) return
    const minutes = parseHours(f.hours)
    const urls = splitUrls(f.prs)
    const bad = urls.find((u) => !isHttps(u))
    if (!f.description.trim()) return setProblem('Describe what you worked on.')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date)) return setProblem('Pick a valid date.')
    if (minutes === null) return setProblem('Enter a positive duration in hours.')
    if (bad) return setProblem(`Pull request links must start with https:// — “${bad}” doesn’t.`)
    setBusy(true)
    const ok = await onSave(
      entry,
      toInput(entry, {
        description: f.description.trim(),
        date: f.date,
        project: f.project.trim(),
        minutes,
        prs: urls,
        note: f.note.trim(),
      }),
    )
    setBusy(false)
    if (ok) onClose()
  }
  async function remove() {
    if (!entry) return
    if (!confirm) return setConfirm(true)
    setBusy(true)
    const ok = await onDelete(entry)
    setBusy(false)
    if (ok) onClose()
  }

  return (
    <Modal open={!!entry} onClose={onClose} title="Edit entry">
      <form className="wbt-form" onSubmit={save} noValidate>
        <label className="wbt-field">
          <span>Description</span>
          <input className="wbt-input" value={f.description} onChange={set('description')} maxLength={200} />
        </label>
        <div className="wbt-form-row">
          <label className="wbt-field">
            <span>Date</span>
            <input className="wbt-input" type="date" value={f.date} onChange={set('date')} />
          </label>
          <label className="wbt-field">
            <span>Hours</span>
            <input
              className="wbt-input"
              value={f.hours}
              onChange={set('hours')}
              inputMode="decimal"
              placeholder="0.0"
            />
          </label>
        </div>
        <label className="wbt-field">
          <span>Project</span>
          <input
            className="wbt-input"
            value={f.project}
            onChange={set('project')}
            list={`${id}-p`}
            placeholder="Optional"
          />
          <datalist id={`${id}-p`}>
            {client?.projects.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
        </label>
        <label className="wbt-field">
          <span>
            Pull requests <em>one https link per line</em>
          </span>
          <textarea
            className="wbt-input"
            rows={3}
            value={f.prs}
            onChange={set('prs')}
            placeholder="https://github.com/org/repo/pull/12"
          />
        </label>
        <label className="wbt-field">
          <span>Note</span>
          <textarea
            className="wbt-input"
            rows={2}
            value={f.note}
            onChange={set('note')}
            placeholder="Optional"
          />
        </label>
        {problem && (
          <p role="alert" className="wbt-problem">
            {problem}
          </p>
        )}
        <div className="wbt-pop-actions wbt-pop-actions-split">
          <button
            type="button"
            className={`wbt-btn wbt-btn-danger${confirm ? ' is-confirm' : ''}`}
            onClick={remove}
            disabled={busy}
          >
            <Trash2 size={16} aria-hidden /> {confirm ? 'Confirm delete' : 'Delete'}
          </button>
          <span>
            <button type="button" className="wbt-btn wbt-btn-ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="wbt-btn wbt-btn-primary" disabled={busy}>
              {busy && <Loader2 className="wbt-spin" size={16} aria-hidden />} Save
            </button>
          </span>
        </div>
      </form>
    </Modal>
  )
}

export function ConfirmDelete({
  target,
  onClose,
  onConfirm,
}: {
  target: { title: string; count: number } | null
  onClose: () => void
  onConfirm: () => Promise<boolean>
}) {
  const [busy, setBusy] = useState(false)
  return (
    <Modal open={!!target} onClose={onClose} title="Delete work item?">
      <p className="wbt-pop-text">
        “{target?.title}” and its {target?.count === 1 ? 'time entry' : `${target?.count} time entries`} will
        be removed from this month.
      </p>
      <div className="wbt-pop-actions">
        <button type="button" className="wbt-btn wbt-btn-ghost" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="wbt-btn wbt-btn-danger is-confirm"
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            const ok = await onConfirm()
            setBusy(false)
            if (ok) onClose()
          }}
        >
          {busy ? <Loader2 className="wbt-spin" size={16} aria-hidden /> : <Trash2 size={16} aria-hidden />}{' '}
          Delete
        </button>
      </div>
    </Modal>
  )
}

function TypePicker({ value, onChange }: { value: Column['type']; onChange: (t: Column['type']) => void }) {
  return (
    <div className="wbt-seg" role="radiogroup" aria-label="Column type">
      {(['text', 'number', 'url'] as const).map((t) => {
        const Icon = TYPE_ICON[t]
        return (
          <button
            key={t}
            type="button"
            role="radio"
            aria-checked={value === t}
            className="wbt-seg-btn"
            onClick={() => onChange(t)}
          >
            <Icon size={14} aria-hidden /> {TYPE_LABEL[t]}
          </button>
        )
      })}
    </div>
  )
}

export function AddColumn({
  archived,
  onAdd,
  onRestore,
}: {
  archived: Column[]
  onAdd: (label: string, type: Column['type']) => Promise<boolean>
  onRestore: (c: Column) => Promise<boolean>
}) {
  const [open, setOpen] = useState(false)
  const [label, setLabel] = useState('')
  const [type, setType] = useState<Column['type']>('text')
  const [busy, setBusy] = useState(false)
  const close = () => {
    setOpen(false)
    setLabel('')
    setType('text')
  }
  return (
    <Popover.Root open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
      <Popover.Trigger className="wbt-add-col">
        <Plus size={17} aria-hidden /> Add column
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="end" sideOffset={6} className="wbt-positioner">
          <Popover.Popup className="wbt-pop">
            <form
              onSubmit={async (e) => {
                e.preventDefault()
                if (!label.trim() || busy) return
                setBusy(true)
                const ok = await onAdd(label.trim(), type)
                setBusy(false)
                if (ok) close()
              }}
            >
              <div className="wbt-pop-head">
                <Popover.Title className="wbt-pop-title">Add column</Popover.Title>
                <Popover.Close className="wbt-icon-btn" aria-label="Close">
                  <X size={18} aria-hidden />
                </Popover.Close>
              </div>
              <label className="wbt-field">
                <span>Column name</span>
                <input
                  className="wbt-input"
                  autoFocus
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="e.g. Ticket, Notes, Project"
                  maxLength={40}
                />
              </label>
              <div className="wbt-field">
                <span>Type</span>
                <TypePicker value={type} onChange={setType} />
              </div>
              <p className="wbt-pop-note">
                <Lock size={14} aria-hidden /> Hidden from exports until you include it.
              </p>
              <div className="wbt-pop-actions">
                <button type="button" className="wbt-btn wbt-btn-ghost" onClick={close}>
                  Cancel
                </button>
                <button type="submit" className="wbt-btn wbt-btn-primary" disabled={!label.trim() || busy}>
                  {busy && <Loader2 className="wbt-spin" size={16} aria-hidden />} Add column
                </button>
              </div>
              {archived.length > 0 && (
                <div className="wbt-archived">
                  <p className="wbt-archived-title">Archived columns</p>
                  <ul>
                    {archived.map((c) => (
                      <li key={c.id}>
                        <span>{c.label}</span>
                        <button type="button" className="wbt-link-btn" onClick={() => onRestore(c)}>
                          <RotateCcw size={14} aria-hidden /> Restore
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </form>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}

export function ColumnHeader({
  column,
  first,
  last,
  onRename,
  onMove,
  onArchive,
}: {
  column: Column
  first: boolean
  last: boolean
  onRename: (label: string) => Promise<boolean>
  onMove: (dir: -1 | 1) => Promise<boolean>
  onArchive: () => Promise<boolean>
}) {
  const [open, setOpen] = useState(false)
  const [label, setLabel] = useState(column.label)
  const Icon = TYPE_ICON[column.type]
  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o)
        if (o) setLabel(column.label)
      }}
    >
      <Popover.Trigger className="wbt-col-btn" aria-label={`${column.label} column options`}>
        <span>{column.label}</span>
        <Icon size={13} aria-hidden className="wbt-col-icon" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="start" sideOffset={6} className="wbt-positioner">
          <Popover.Popup className="wbt-pop wbt-pop-sm">
            <form
              onSubmit={async (e) => {
                e.preventDefault()
                if (!label.trim()) return
                if (label.trim() === column.label) return setOpen(false)
                if (await onRename(label.trim())) setOpen(false)
              }}
            >
              <Popover.Title className="wbt-sr">Edit {column.label} column</Popover.Title>
              <label className="wbt-field">
                <span>Column name</span>
                <span className="wbt-inline">
                  <input
                    className="wbt-input"
                    autoFocus
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    maxLength={40}
                  />
                  <button
                    type="submit"
                    className="wbt-btn wbt-btn-primary wbt-btn-sm"
                    disabled={!label.trim()}
                  >
                    Rename
                  </button>
                </span>
              </label>
            </form>
            <div className="wbt-menu-list">
              <button type="button" className="wbt-menu-item" disabled={first} onClick={() => onMove(-1)}>
                <ArrowLeft size={15} aria-hidden /> Move left
              </button>
              <button type="button" className="wbt-menu-item" disabled={last} onClick={() => onMove(1)}>
                <ArrowRight size={15} aria-hidden /> Move right
              </button>
              <button
                type="button"
                className="wbt-menu-item"
                onClick={async () => {
                  if (await onArchive()) setOpen(false)
                }}
              >
                <Archive size={15} aria-hidden /> Archive column
              </button>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}

export function FieldCell({
  column,
  value,
  label,
  onSave,
}: {
  column: Column
  value: string
  label: string
  onSave: (v: string) => Promise<boolean>
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const [problem, setProblem] = useState<string | null>(null)
  const ref = useRef<HTMLInputElement>(null)
  const saving = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (editing) ref.current?.focus()
  }, [editing])
  async function commit() {
    if (saving.current) return
    const v = draft.trim()
    if (v === value) return setEditing(false)
    const err = validField(column.type, v)
    if (err) return setProblem(err)
    saving.current = true
    const ok = await onSave(v)
    saving.current = false
    if (ok) {
      setEditing(false)
      setProblem(null)
      requestAnimationFrame(() => trigger.current?.focus())
    }
  }
  if (editing)
    return (
      <span className="wbt-cell-edit">
        <input
          ref={ref}
          className={`wbt-cell-input${problem ? ' is-bad' : ''}`}
          value={draft}
          placeholder="Add value"
          aria-label={`${column.label} for ${label}`}
          aria-invalid={!!problem}
          title={problem ?? undefined}
          inputMode={column.type === 'number' ? 'decimal' : column.type === 'url' ? 'url' : 'text'}
          onChange={(e) => {
            setDraft(e.target.value)
            setProblem(null)
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit()
            if (e.key === 'Escape') {
              setEditing(false)
              setProblem(null)
              requestAnimationFrame(() => trigger.current?.focus())
            }
          }}
        />
        {problem && (
          <span role="alert" className="wbt-cell-problem">
            {problem}
          </span>
        )}
      </span>
    )
  return (
    <span className="wbt-cell-view">
      {column.type === 'url' && value ? (
        <a className="wbt-pr-link" href={value} target="_blank" rel="noreferrer">
          {value.replace(/^https:\/\/(www\.)?/, '').slice(0, 28)}
        </a>
      ) : null}
      <button
        ref={trigger}
        type="button"
        className={`wbt-cell-btn${value ? '' : ' is-empty'}${column.type === 'url' && value ? ' is-compact' : ''}`}
        aria-label={
          value ? `Edit ${column.label} for ${label}: ${value}` : `Add ${column.label} for ${label}`
        }
        onClick={() => {
          setDraft(value)
          setEditing(true)
        }}
      >
        {column.type === 'url' && value ? (
          <span aria-hidden className="wbt-cell-pen">
            Edit
          </span>
        ) : (
          value || <span aria-hidden>—</span>
        )}
      </button>
    </span>
  )
}
