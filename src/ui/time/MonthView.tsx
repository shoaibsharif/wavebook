import { Button } from '@ui-sdk/react/button'
import { monthCalendarCells } from '../../lib/date-ranges'
import { formatHMM } from '../../lib/time'
import type { TimeEntry } from '../../lib/types'
import { useWorkspace } from '../Workspace'
import { dateLabel, DayEntries, total, type PeriodProps } from './DayView'

export function MonthView({ date, onDate, lookup }: PeriodProps) {
  const { state, status } = useWorkspace()
  const cells = monthCalendarCells(date, state.billing.weekStart)
  const entries = new Map<string, TimeEntry[]>()
  for (const entry of state.entries) {
    const list = entries.get(entry.date) ?? []
    list.push(entry)
    entries.set(entry.date, list)
  }
  const month = total(state.entries.filter((entry) => entry.date.startsWith(date.slice(0, 7))))
  return (
    <>
      <section className="panel">
        <div className="time-scroll">
          <div className="month-calendar">
            {cells.slice(0, 7).map(({ iso }) => (
              <strong key={iso}>{dateLabel(iso, { weekday: 'short' })}</strong>
            ))}
            <strong>Week</strong>
            {Array.from({ length: cells.length / 7 }, (_, i) => {
              const week = cells.slice(i * 7, i * 7 + 7)
              return (
                <div className="month-week" key={week[0].iso}>
                  {week.map(({ iso, dayNum, inMonth }) => {
                    const day = entries.get(iso) ?? []
                    const minutes = total(day)
                    const billed = total(day.filter((e) => e.invoiceId))
                    const unbilled = total(day.filter((e) => e.billable && !e.invoiceId))
                    const primary = day.find((e) => e.projectId)
                    return (
                      <Button
                        key={iso}
                        aria-pressed={date === iso}
                        aria-current={iso === status.today ? 'date' : undefined}
                        className={inMonth ? '' : 'outside'}
                        onClick={() => onDate(iso)}
                      >
                        <span className="row between">
                          <strong>
                            <span className="sr-only">{dateLabel(iso, { month: 'long' })} </span>
                            {dayNum}
                          </strong>
                          {minutes > 0 && <span className="badge">{formatHMM(minutes)}</span>}
                        </span>
                        {!!day.length && (
                          <>
                            <span>Billed {formatHMM(billed)}</span>
                            <span>Unbilled {formatHMM(unbilled)}</span>
                            {primary && (
                              <span className="month-project">{lookup(primary).project?.name}</span>
                            )}
                          </>
                        )}
                      </Button>
                    )
                  })}
                  <strong>{formatHMM(total(week.flatMap((d) => entries.get(d.iso) ?? [])))}</strong>
                </div>
              )
            })}
          </div>
        </div>
        <div className="monthly-total">Monthly total: {formatHMM(month)}</div>
      </section>
      <DayEntries key={date} date={date} lookup={lookup} />
    </>
  )
}
