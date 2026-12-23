import { useId, useState, type FormEvent, type RefObject } from 'react'
import { CalendarDays, ChevronDown, CornerDownLeft, GitPullRequest, Plus, Loader2 } from 'lucide-react'
import type { Client, WorkInput } from '../../lib/types'
import { defaultDate, isHttps, parseHours, shortDate, splitUrls } from './util'

type Props = {
  clients: Client[]
  clientId: string
  setClientId: (id: string) => void
  month: string
  today: string
  descRef: RefObject<HTMLInputElement | null>
  onLog: (input: WorkInput) => Promise<boolean>
}

export function LogForm({ clients, clientId, setClientId, month, today, descRef, onLog }: Props) {
  const id = useId()
  const [description, setDescription] = useState('')
  const [date, setDate] = useState(() => defaultDate(month, today))
  const [dateTouched, setDateTouched] = useState(false)
  const [prs, setPrs] = useState('')
  const [hoursText, setHoursText] = useState('')
  const [project, setProject] = useState('')
  const [note, setNote] = useState('')
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [lastMonth, setLastMonth] = useState(month)
  if (lastMonth !== month) {
    setLastMonth(month)
    if (!dateTouched || !date.startsWith(month)) setDate(defaultDate(month, today))
  }
  const client = clients.find((c) => c.id === clientId)
  const dirty = description || prs || hoursText

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    const minutes = parseHours(hoursText)
    const urls = splitUrls(prs)
    const bad = urls.find((u) => !isHttps(u))
    if (!client) return setProblem('Choose a client first.')
    if (!description.trim()) return (setProblem('Describe what you worked on.'), descRef.current?.focus())
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return setProblem('Pick a valid date.')
    if (bad) return setProblem(`Pull request links must start with https:// — “${bad}” doesn’t.`)
    if (minutes === null) return setProblem('Enter a positive duration in hours, like 1.5.')
    setProblem(null)
    setBusy(true)
    const ok = await onLog({
      clientId: client.id,
      date,
      description: description.trim(),
      minutes,
      project: project.trim(),
      prs: urls,
      fields: {},
      note: note.trim(),
    })
    setBusy(false)
    if (ok) {
      setDescription('')
      setPrs('')
      setHoursText('')
      setNote('')
      descRef.current?.focus()
    }
  }

  return (
    <form className="wbt-log" onSubmit={submit} aria-label="Log hours" noValidate>
      <div className="wbt-log-card">
        <label className="wbt-log-field wbt-log-desc">
          <span className="wbt-log-label">Description</span>
          <input
            ref={descRef}
            className="wbt-log-input"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What did you work on?"
            autoComplete="off"
            maxLength={200}
          />
        </label>
        <label className="wbt-log-field wbt-log-client">
          <span className="wbt-log-label">Client</span>
          <span className="wbt-log-select">
            <select
              className="wbt-log-input"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              disabled={!clients.length}
            >
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <ChevronDown aria-hidden size={16} />
          </span>
        </label>
        <label className="wbt-log-field wbt-log-date">
          <span className="wbt-log-label">Date</span>
          <span className="wbt-log-with-icon wbt-log-datebox">
            <CalendarDays aria-hidden size={17} />
            <span aria-hidden className="wbt-log-dateText">
              {shortDate(date)}
            </span>
            <input
              type="date"
              className="wbt-log-dateInput"
              value={date}
              required
              onChange={(e) => {
                setDate(e.target.value)
                setDateTouched(true)
              }}
              onClick={(e) => {
                try {
                  e.currentTarget.showPicker?.()
                } catch {}
              }}
            />
          </span>
        </label>
        <label className="wbt-log-field wbt-log-prs">
          <span className="wbt-log-label">Pull requests</span>
          <span className="wbt-log-with-icon">
            <GitPullRequest aria-hidden size={17} />
            <input
              className="wbt-log-input"
              value={prs}
              onChange={(e) => setPrs(e.target.value)}
              placeholder="Paste PR links"
              autoComplete="off"
              inputMode="url"
              aria-describedby={`${id}-prs`}
            />
          </span>
          <span id={`${id}-prs`} className="wbt-sr">
            Separate multiple https links with spaces or commas
          </span>
        </label>
        <label className="wbt-log-field wbt-log-hours">
          <span className="wbt-log-label">Hours</span>
          <input
            className="wbt-log-input"
            value={hoursText}
            onChange={(e) => setHoursText(e.target.value)}
            placeholder="0.0"
            inputMode="decimal"
            autoComplete="off"
          />
        </label>
        <button type="submit" className="wbt-btn wbt-btn-primary wbt-log-submit" disabled={busy || !client}>
          {busy ? <Loader2 className="wbt-spin" aria-hidden size={18} /> : <Plus aria-hidden size={19} />}
          Log hours
        </button>
        {more && (
          <div className="wbt-log-more">
            <label className="wbt-log-field">
              <span className="wbt-log-label">Project</span>
              <input
                className="wbt-log-input"
                value={project}
                onChange={(e) => setProject(e.target.value)}
                placeholder="Optional"
                list={`${id}-projects`}
                autoComplete="off"
              />
              <datalist id={`${id}-projects`}>
                {client?.projects.map((p) => (
                  <option key={p} value={p} />
                ))}
              </datalist>
            </label>
            <label className="wbt-log-field">
              <span className="wbt-log-label">Note</span>
              <input
                className="wbt-log-input"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Optional detail for this entry"
                autoComplete="off"
              />
            </label>
          </div>
        )}
      </div>
      <div className="wbt-log-foot">
        <button
          type="button"
          className="wbt-link-btn"
          aria-expanded={more}
          onClick={() => setMore((m) => !m)}
        >
          {more ? 'Hide project & note' : 'Add project & note'}
        </button>
        {problem ? (
          <p role="alert" className="wbt-log-problem">
            {problem}
          </p>
        ) : (
          <span className={`wbt-log-hint${dirty ? ' is-on' : ''}`} aria-hidden={!dirty}>
            <CornerDownLeft size={14} aria-hidden /> Enter to save
          </span>
        )}
      </div>
    </form>
  )
}
