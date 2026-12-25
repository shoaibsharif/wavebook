import { useState, type ReactNode } from 'react'
import { Input } from '@ui-sdk/react/input'
import { Button } from '@ui-sdk/react/button'
import { Popover, PopoverContent, PopoverTrigger, PopoverTitle } from '@ui-sdk/react/popover'
import { CalendarDays, ChevronDown, Search, X } from 'lucide-react'
import { rangePreset, type DateRange, type RangePresetKey } from '../lib/date-ranges'
import { SelectField } from './Workspace'

const presets = {
  allTime: 'All Time',
  thisWeek: 'This Week',
  lastWeek: 'Last Week',
  thisMonth: 'This Month',
  lastMonth: 'Last Month',
  thisQuarter: 'This Quarter',
  lastQuarter: 'Last Quarter',
  thisYear: 'This Year',
  lastYear: 'Last Year',
  custom: 'Custom',
}
type Preset = keyof typeof presets

export function DateFields({ range, onChange }: { range: DateRange; onChange: (range: DateRange) => void }) {
  const invalid = Boolean(range.start && range.end && range.start > range.end)
  return (
    <>
      <div className="range-dates">
        <label>
          Start Date
          <Input
            type="date"
            className="field"
            value={range.start}
            aria-invalid={invalid}
            onValueChange={(start) => onChange({ ...range, start })}
          />
        </label>
        <label>
          End Date
          <Input
            type="date"
            className="field"
            value={range.end}
            aria-invalid={invalid}
            onValueChange={(end) => onChange({ ...range, end })}
          />
        </label>
      </div>
      {invalid && (
        <p className="warning" role="alert">
          Start Date must be on or before End Date.
        </p>
      )}
    </>
  )
}

type RangeProps = {
  today: string
  weekStart: number
  range: DateRange
  onRange: (range: DateRange) => void
}

function RangeFilter({ today, weekStart, range, onRange }: RangeProps) {
  const current =
    (Object.keys(presets) as Preset[]).find((key): key is RangePresetKey => {
      if (key === 'custom') return false
      const { start, end } = rangePreset(key, today, weekStart)
      return start === range.start && end === range.end
    }) ?? 'custom'
  const label =
    current === 'allTime'
      ? 'All Dates'
      : current === 'custom'
        ? (range.start || 'Start') + ' – ' + (range.end || 'End')
        : presets[current]
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(range)
  const [preset, setPreset] = useState<Preset>(current)
  function apply(next: DateRange) {
    onRange(next)
    setOpen(false)
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setDraft(range)
          setPreset(current)
        }
        setOpen(next)
      }}
    >
      <PopoverTrigger className="btn" aria-label={'Date Range, ' + label}>
        <CalendarDays />
        {label}
        <ChevronDown />
      </PopoverTrigger>
      <PopoverContent className="panel inset stack range-popover" sideOffset={8}>
        <PopoverTitle>Date Range</PopoverTitle>
        <SelectField
          label="Preset"
          value={preset}
          options={presets}
          onChange={(key) => {
            setPreset(key)
            if (key !== 'custom') setDraft(rangePreset(key, today, weekStart))
          }}
        />
        <DateFields
          range={draft}
          onChange={(next) => {
            setPreset('custom')
            setDraft(next)
          }}
        />
        <div className="row between">
          <Button className="btn" onClick={() => apply({ start: '', end: '' })}>
            Clear
          </Button>
          <Button
            className="btn primary"
            disabled={!!draft.end && draft.start > draft.end}
            onClick={() => apply(draft)}
          >
            Apply
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

type FilterBarProps = {
  today: string
  weekStart: number
  range?: DateRange
  onRange?: (range: DateRange) => void
  query: string
  placeholder: string
  onQuery: (query: string) => void
  filters?: ReactNode
  activeFilters?: number
  onClear: () => void
  actions?: ReactNode
}

export function FilterBar({
  today,
  weekStart,
  range,
  onRange,
  query,
  placeholder,
  onQuery,
  filters,
  activeFilters = 0,
  onClear,
  actions,
}: FilterBarProps) {
  const count = activeFilters + Number(!!query) + Number(!!(range?.start || range?.end))
  return (
    <div className="filter-bar">
      <div className="row wrap filter-controls">
        <div className="filter-search">
          <Search size={18} />
          <Input
            className="field"
            aria-label={placeholder}
            placeholder={placeholder}
            value={query}
            onValueChange={onQuery}
          />
          {query && (
            <Button className="icon" aria-label="Clear search" onClick={() => onQuery('')}>
              <X size={16} />
            </Button>
          )}
        </div>
        {range && onRange && (
          <RangeFilter today={today} weekStart={weekStart} range={range} onRange={onRange} />
        )}
        {filters}
        {actions}
      </div>
      {count > 0 && (
        <div className="row small filter-summary">
          {count} {count === 1 ? 'filter' : 'filters'} applied
          <Button className="text-link" onClick={onClear}>
            Clear filters
          </Button>
        </div>
      )}
    </div>
  )
}
