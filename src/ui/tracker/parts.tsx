import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import { Textarea } from '@ui-sdk/react/textarea'
import { useEffect, useRef, useState, type FormEvent, type ReactNode, type Ref } from 'react'
import { Dialog, DialogContent, DialogClose, DialogTitle } from '@ui-sdk/react/dialog'
import { Popover, PopoverClose, PopoverContent, PopoverTitle, PopoverTrigger } from '@ui-sdk/react/popover'
import { Radio, RadioGroup } from '@ui-sdk/react/radio'
import {
  ArrowLeft,
  ArrowRight,
  Archive,
  GitPullRequest,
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
import { LogDate, LogProject } from './LogPickers'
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
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="wbt-dialog">
        <div className="wbt-pop-head">
          <DialogTitle className="wbt-pop-title">{title}</DialogTitle>
          <DialogClose className="wbt-icon-btn" aria-label="Close">
            <X size={18} aria-hidden />
          </DialogClose>
        </div>
        {children}
      </DialogContent>
    </Dialog>
  )
}

export function EntryDialog({
  showPrs,
  today,
  entry,
  client,
  onClose,
  onSave,
  onDelete,
}: {
  showPrs: boolean
  today: string
  entry: Entry
  client?: Client
  onClose: () => void
  onSave: (e: Entry, input: WorkInput) => Promise<boolean>
  onDelete: (e: Entry) => Promise<boolean>
}) {
  const [f, setF] = useState(() => ({
    description: entry.description,
    date: entry.date,
    project: entry.project,
    hours: hours(entry.minutes).replace(/\.0$/, ''),
    prs: entry.prs.join('\n'),
    note: entry.note,
  }))
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF((s) => ({ ...s, [k]: e.target.value }))

  async function save(ev: FormEvent) {
    ev.preventDefault()
    if (busy) return
    const minutes = parseHours(f.hours)
    const urls = showPrs ? splitUrls(f.prs) : entry.prs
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
    if (!confirm) return setConfirm(true)
    setBusy(true)
    const ok = await onDelete(entry)
    setBusy(false)
    if (ok) onClose()
  }

  return (
    <Modal open onClose={onClose} title="Edit entry">
      <form className="wbt-form" onSubmit={save} noValidate>
        <label className="wbt-field">
          <span>Description</span>
          <Input className="wbt-input" value={f.description} onChange={set('description')} maxLength={200} />
        </label>
        <div className="wbt-form-row">
          <LogDate editor value={f.date} today={today} onChange={(date) => setF((s) => ({ ...s, date }))} />
          <label className="wbt-field">
            <span>Hours</span>
            <Input
              className="wbt-input"
              value={f.hours}
              onChange={set('hours')}
              inputMode="decimal"
              placeholder="0.0"
            />
          </label>
        </div>
        <LogProject
          editor
          projects={client?.projects ?? []}
          value={f.project}
          onChange={(project) => setF((s) => ({ ...s, project }))}
        />
        {showPrs && (
          <label className="wbt-field">
            <span>
              Pull requests <em>one https link per line</em>
            </span>
            <Textarea
              className="wbt-input"
              rows={3}
              value={f.prs}
              onChange={set('prs')}
              placeholder="https://github.com/org/repo/pull/12"
            />
          </label>
        )}
        <label className="wbt-field">
          <span>Note</span>
          <Textarea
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
          <Button
            type="button"
            className={`wbt-btn wbt-btn-danger${confirm ? ' is-confirm' : ''}`}
            onClick={remove}
            disabled={busy}
          >
            <Trash2 size={16} aria-hidden /> {confirm ? 'Confirm delete' : 'Delete'}
          </Button>
          <span>
            <Button type="button" className="wbt-btn wbt-btn-ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="wbt-btn wbt-btn-primary" disabled={busy}>
              {busy && <Loader2 className="wbt-spin" size={16} aria-hidden />} Save
            </Button>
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
        <Button type="button" className="wbt-btn wbt-btn-ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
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
        </Button>
      </div>
    </Modal>
  )
}

function TypePicker({ value, onChange }: { value: Column['type']; onChange: (t: Column['type']) => void }) {
  return (
    <RadioGroup
      className="wbt-seg"
      aria-label="Column type"
      value={value}
      onValueChange={(t) => t && onChange(t)}
    >
      {(['text', 'number', 'url'] as const).map((t) => {
        const Icon = TYPE_ICON[t]
        return (
          <Radio key={t} value={t} className="wbt-seg-btn">
            <Icon size={14} aria-hidden /> {TYPE_LABEL[t]}
          </Radio>
        )
      })}
    </RadioGroup>
  )
}

export function AddColumn({
  ref,
  showPrs,
  onTogglePrs,
  archived,
  onAdd,
  onRestore,
}: {
  ref: Ref<HTMLButtonElement>
  showPrs: boolean
  onTogglePrs: () => void
  archived: Column[]
  onAdd: (label: string, type: Column['type']) => Promise<boolean>
  onRestore: (c: Column) => Promise<boolean>
}) {
  const [open, setOpen] = useState(false)
  const builtIn = useRef<HTMLButtonElement>(null)
  const [label, setLabel] = useState('')
  const [type, setType] = useState<Column['type']>('text')
  const [busy, setBusy] = useState(false)
  const close = () => {
    setOpen(false)
    setLabel('')
    setType('text')
  }
  return (
    <Popover open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
      <PopoverTrigger ref={ref} className="wbt-add-col" title="Add column">
        <Plus size={17} aria-hidden /> Add column
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={6} className="wbt-pop" initialFocus={() => builtIn.current}>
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
            <PopoverTitle className="wbt-pop-title">Add column</PopoverTitle>
            <PopoverClose className="wbt-icon-btn" aria-label="Close">
              <X size={18} aria-hidden />
            </PopoverClose>
          </div>
          <Button
            type="button"
            ref={builtIn}
            className="wbt-builtin"
            aria-label={showPrs ? 'Hide pull requests' : 'Show pull requests'}
            disabled={busy}
            onClick={() => {
              onTogglePrs()
              close()
            }}
          >
            <GitPullRequest size={18} aria-hidden />
            <span className="wbt-grow">Pull requests</span>
            <span>{showPrs ? 'Hide' : 'Show'}</span>
          </Button>
          <label className="wbt-field">
            <span>Custom column name</span>
            <Input
              className="wbt-input"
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
            <Button type="button" className="wbt-btn wbt-btn-ghost" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" className="wbt-btn wbt-btn-primary" disabled={!label.trim() || busy}>
              {busy && <Loader2 className="wbt-spin" size={16} aria-hidden />} Add column
            </Button>
          </div>
          {archived.length > 0 && (
            <div className="wbt-archived">
              <p className="wbt-archived-title">Archived columns</p>
              <ul>
                {archived.map((c) => (
                  <li key={c.id}>
                    <span>{c.label}</span>
                    <Button type="button" className="wbt-link-btn" onClick={() => onRestore(c)}>
                      <RotateCcw size={14} aria-hidden /> Restore
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </form>
      </PopoverContent>
    </Popover>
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
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o)
        if (o) setLabel(column.label)
      }}
    >
      <PopoverTrigger className="wbt-col-btn" aria-label={`${column.label} column options`}>
        <span>{column.label}</span>
        <Icon size={13} aria-hidden className="wbt-col-icon" />
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} className="wbt-pop wbt-pop-sm">
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            if (!label.trim()) return
            if (label.trim() === column.label) return setOpen(false)
            if (await onRename(label.trim())) setOpen(false)
          }}
        >
          <PopoverTitle className="wbt-sr">Edit {column.label} column</PopoverTitle>
          <label className="wbt-field">
            <span>Column name</span>
            <span className="wbt-inline">
              <Input
                className="wbt-input"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                maxLength={40}
              />
              <Button type="submit" className="wbt-btn wbt-btn-primary wbt-btn-sm" disabled={!label.trim()}>
                Rename
              </Button>
            </span>
          </label>
        </form>
        <div className="wbt-menu-list">
          <Button type="button" className="wbt-menu-item" disabled={first} onClick={() => onMove(-1)}>
            <ArrowLeft size={15} aria-hidden /> Move left
          </Button>
          <Button type="button" className="wbt-menu-item" disabled={last} onClick={() => onMove(1)}>
            <ArrowRight size={15} aria-hidden /> Move right
          </Button>
          <Button
            type="button"
            className="wbt-menu-item"
            onClick={async () => {
              if (await onArchive()) setOpen(false)
            }}
          >
            <Archive size={15} aria-hidden /> Archive column
          </Button>
        </div>
      </PopoverContent>
    </Popover>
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
        <Input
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
      <Button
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
      </Button>
    </span>
  )
}
