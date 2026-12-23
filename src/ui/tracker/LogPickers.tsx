import {
  Autocomplete,
  AutocompleteContent,
  AutocompleteEmpty,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteLabel,
  AutocompleteList,
} from '@ui-sdk/react/autocomplete'
import {
  CalendarGrid,
  CalendarHeading,
  CalendarNext,
  CalendarPrevious,
  DatePicker,
  DatePickerContent,
  DatePickerTrigger,
} from '@ui-sdk/react/date-picker'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@ui-sdk/react/select'
import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import type { Client } from '../../lib/types'
import { clientColor, shortDate } from './util'

export function LogClient({
  clients,
  value,
  onChange,
}: {
  clients: Client[]
  value: string
  onChange: (id: string) => void
}) {
  const items = clients.map(({ id, name }) => ({ value: id, label: name }))
  return (
    <div className="wbt-log-field wbt-log-client">
      <Select items={items} value={value} onValueChange={(id) => id && onChange(id)}>
        <SelectLabel className="wbt-log-label">Client</SelectLabel>
        <SelectTrigger className="wbt-log-input wbt-log-select">
          <SelectValue className="wbt-client-name" />
          <ChevronDown aria-hidden size={16} />
        </SelectTrigger>
        <SelectContent className="wbt-menu wbt-clients" alignItemWithTrigger={false} sideOffset={10}>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value} className="wbt-menu-item">
              <span className="wbt-dot" style={{ background: clientColor(item.value) }} aria-hidden />
              <span className="wbt-grow">{item.label}</span>
              <SelectItemIndicator>
                <Check size={16} aria-hidden />
              </SelectItemIndicator>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

export function LogDate({
  editor = false,
  value,
  today,
  onChange,
}: {
  value: string
  editor?: boolean
  today: string
  onChange: (date: string) => void
}) {
  return (
    <DatePicker
      className={editor ? 'wbt-field' : 'wbt-log-field wbt-log-date'}
      value={value}
      today={today}
      min="1970-01-01"
      max="9999-12-31"
      onValueChange={(next) => {
        if (typeof next === 'string') onChange(next)
      }}
    >
      <span className={editor ? undefined : 'wbt-log-label'}>Date</span>
      <DatePickerTrigger
        className={editor ? 'wbt-input wbt-log-with-icon' : 'wbt-log-input wbt-log-with-icon'}
        aria-label={`Date: ${shortDate(value)}, ${value.slice(0, 4)}`}
      >
        <CalendarDays aria-hidden size={17} />
        <time dateTime={value}>
          {shortDate(value)}
          {editor && `, ${value.slice(0, 4)}`}
        </time>
      </DatePickerTrigger>
      <DatePickerContent
        className="wbt-pop wbt-calendar"
        align="center"
        sideOffset={10}
        aria-label="Choose date"
      >
        <div className="wbt-calendar-nav">
          <CalendarPrevious aria-label="Previous month">
            <ChevronLeft aria-hidden size={17} />
          </CalendarPrevious>
          <CalendarHeading className="wbt-calendar-month" />
          <CalendarNext aria-label="Next month">
            <ChevronRight aria-hidden size={17} />
          </CalendarNext>
        </div>
        <CalendarGrid />
      </DatePickerContent>
    </DatePicker>
  )
}

export function LogProject({
  editor = false,
  projects,
  value,
  onChange,
}: {
  editor?: boolean
  projects: string[]
  value: string
  onChange: (project: string) => void
}) {
  return (
    <div className={editor ? 'wbt-field' : 'wbt-log-field'}>
      <Autocomplete value={value} onValueChange={onChange} openOnFocus autoHighlight>
        <AutocompleteLabel className={editor ? undefined : 'wbt-log-label'}>Project</AutocompleteLabel>
        <AutocompleteInput
          className={editor ? 'wbt-input' : 'wbt-log-input'}
          placeholder="Optional"
          autoComplete="off"
        />
        {projects.length > 0 && (
          <AutocompleteContent className="wbt-menu wbt-projects" align="start" sideOffset={6}>
            <AutocompleteEmpty className="wbt-muted">No matching projects.</AutocompleteEmpty>
            <AutocompleteList>
              {projects.map((project) => (
                <AutocompleteItem key={project} value={project} className="wbt-menu-item">
                  {project}
                </AutocompleteItem>
              ))}
            </AutocompleteList>
          </AutocompleteContent>
        )}
      </Autocomplete>
    </div>
  )
}
