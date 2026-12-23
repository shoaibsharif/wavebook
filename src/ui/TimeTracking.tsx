import { useMemo, useState } from 'react'
import { Button } from '@ui-sdk/react/button'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@ui-sdk/react/menu'
import { DatePicker, DatePickerContent, DatePickerTrigger } from '@ui-sdk/react/date-picker'
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Download, FastForward } from 'lucide-react'
import { addDaysIso, rangePreset, weekDaysOf } from '../lib/date-ranges'
import type { TimeEntry } from '../lib/types'
import { useWorkspace } from './Workspace'
import { DayView, dateLabel, entryLookup, type entryStatus } from './time/DayView'
import { WeekMatrix } from './time/WeekMatrix'
import { MonthView } from './time/MonthView'
import { AllEntriesView, exportEntries, filterEntries } from './time/AllEntriesView'
import { LiveTimer } from './time/LiveTimer'
import { GenerateInvoiceModal } from './time/GenerateInvoiceModal'

const views = { day: 'Day', week: 'Week', month: 'Month', all: 'All' }
type View = keyof typeof views
export type TimeSearch = {
  view?: View
  date?: string
  q?: string
  from?: string
  to?: string
  clientId?: string
  status?: 'all' | ReturnType<typeof entryStatus>
}

function Period({
  view,
  date,
  latest,
  onDate,
}: {
  view: Exclude<View, 'all'>
  date: string
  latest?: string
  onDate: (day: string) => void
}) {
  const {
    state: {
      billing: { weekStart },
    },
    status: { today },
  } = useWorkspace()
  const { start, end } =
    view === 'month'
      ? rangePreset('thisMonth', date)
      : view === 'week'
        ? rangePreset('thisWeek', date, weekStart)
        : { start: date, end: date }
  const short = { weekday: 'short', month: 'short', day: 'numeric' } as const
  const label =
    view === 'month'
      ? dateLabel(date, { month: 'long', year: 'numeric' })
      : view === 'week'
        ? dateLabel(start, short) + ' – ' + dateLabel(end, short)
        : dateLabel(date)
  function step(delta: number) {
    if (view !== 'month') return onDate(addDaysIso(date, delta * (view === 'day' ? 1 : 7)))
    const next = rangePreset('thisMonth', addDaysIso(delta > 0 ? end : start, delta))
    const candidate = next.start.slice(0, 8) + date.slice(8)
    onDate(candidate > next.end ? next.end : candidate)
  }
  return (
    <div className="row between wrap period">
      <div className="row">
        <Button className="icon" aria-label={'Previous ' + view} onClick={() => step(-1)}>
          <ChevronLeft size={19} />
        </Button>
        <h3 aria-live="polite">{label}</h3>
        <Button className="icon" aria-label={'Next ' + view} onClick={() => step(1)}>
          <ChevronRight size={19} />
        </Button>
        <DatePicker
          value={date}
          today={today}
          weekStartsOn={weekStart}
          onValueChange={(next) => {
            if (typeof next === 'string') onDate(next)
          }}
        >
          <DatePickerTrigger className="icon" aria-label="Choose date">
            <CalendarDays size={18} />
          </DatePickerTrigger>
          <DatePickerContent className="panel time-picker" sideOffset={8} />
        </DatePicker>
      </div>
      <div className="row actions">
        <Button className="btn" onClick={() => onDate(today)}>
          Today
        </Button>
        {latest && (latest < start || latest > end) && (
          <Button className="btn" onClick={() => onDate(latest)}>
            Jump to latest entry
          </Button>
        )}
      </div>
    </div>
  )
}

export function TimeTracking({
  search,
  change,
}: {
  search: TimeSearch
  change: (patch: TimeSearch) => void
}) {
  const { state, status } = useWorkspace()
  const { view = 'day', date = status.today } = search
  const [invoice, setInvoice] = useState<TimeEntry[]>()
  const lookup = useMemo(() => entryLookup(state), [state])
  const entries = useMemo(
    () => (view === 'all' ? filterEntries(state.entries, lookup, search) : state.entries),
    [view, state.entries, lookup, search],
  )
  const latest = state.entries.at(-1)?.date
  const download = () => exportEntries(entries, lookup, state.billing)
  const period = { date, lookup, onDate: (date: string) => change({ date }) }
  return (
    <div className="time-page">
      <div className="page-head">
        <h1>Time tracking</h1>
        <div className="row wrap time-actions">
          <LiveTimer />
          <Menu>
            <MenuTrigger className="btn">
              More actions <ChevronDown />
            </MenuTrigger>
            <MenuContent className="time-menu panel" align="end" sideOffset={6}>
              <MenuItem value="csv" onSelect={download}>
                <Download size={17} />
                Export CSV
              </MenuItem>
              {latest && (
                <MenuItem value="latest" onSelect={() => change({ view: 'day', date: latest })}>
                  <FastForward size={17} />
                  Jump to latest entry
                </MenuItem>
              )}
            </MenuContent>
          </Menu>
          <Button className="btn primary" onClick={() => setInvoice([])}>
            Generate invoice
          </Button>
        </div>
      </div>
      <div className="stack">
        <div className="time-switch" role="group" aria-label="Time views">
          {(Object.keys(views) as View[]).map((key) => (
            <Button key={key} aria-pressed={key === view} onClick={() => change({ view: key })}>
              {views[key]}
            </Button>
          ))}
        </div>
        {view !== 'all' && <Period view={view} {...period} latest={latest} />}
        {view === 'day' && <DayView {...period} />}
        {view === 'week' && <WeekMatrix key={weekDaysOf(date, state.billing.weekStart)[0].iso} {...period} />}
        {view === 'month' && <MonthView {...period} />}
        {view === 'all' && (
          <AllEntriesView
            search={search}
            change={change}
            entries={entries}
            lookup={lookup}
            generate={setInvoice}
            download={download}
          />
        )}
      </div>
      {invoice && (
        <GenerateInvoiceModal selected={invoice} lookup={lookup} close={() => setInvoice(undefined)} />
      )}
    </div>
  )
}
