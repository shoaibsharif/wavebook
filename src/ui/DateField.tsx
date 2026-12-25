import { useId } from 'react'
import { DatePicker, DatePickerContent, DatePickerInput, DatePickerTrigger } from '@ui-sdk/react/date-picker'
import { CalendarDays } from 'lucide-react'
import { useWorkspace } from './Workspace'

export type DateFieldProps = {
  label?: string
  ariaLabel?: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  min?: string
  max?: string
  required?: boolean
  disabled?: boolean
  invalid?: boolean
  today?: string
  weekStartsOn?: number
  variant?: 'field' | 'paper'
  className?: string
}

export function DateField({
  label,
  ariaLabel,
  value,
  onChange,
  placeholder,
  min,
  max,
  required,
  disabled,
  invalid,
  today: todayProp,
  weekStartsOn: weekStartsOnProp,
  variant = 'field',
  className,
}: DateFieldProps) {
  const {
    state: {
      billing: { weekStart },
    },
    status: { today: workspaceToday },
  } = useWorkspace()
  const inputId = useId()
  const today = todayProp ?? workspaceToday
  const weekStartsOn = weekStartsOnProp ?? weekStart
  const isPaper = variant === 'paper'

  const picker = (
    <DatePicker
      className={isPaper ? 'date-picker-root paper-date-root' : 'date-picker-root'}
      value={value || null}
      today={today}
      weekStartsOn={weekStartsOn}
      min={min}
      max={max}
      required={required}
      disabled={disabled}
      onValueChange={(next) => {
        if (typeof next === 'string') onChange(next)
        else if (next === null) onChange('')
      }}
    >
      <div
        className={[
          isPaper ? 'paper-field date-input-wrap paper-date-wrap' : 'field date-input-wrap',
          className,
        ]
          .filter(Boolean)
          .join(' ')}
        data-invalid={invalid ? '' : undefined}
        data-disabled={disabled ? '' : undefined}
      >
        <DatePickerInput
          id={inputId}
          className="date-input-text"
          aria-label={label ? undefined : ariaLabel}
          aria-invalid={invalid || undefined}
          placeholder={placeholder}
        />
        <DatePickerTrigger
          className={isPaper ? 'date-trigger paper-date-trigger' : 'date-trigger'}
          aria-label="Open calendar"
          disabled={disabled}
        >
          <CalendarDays size={isPaper ? 15 : 16} />
        </DatePickerTrigger>
      </div>
      <DatePickerContent className="panel time-picker" sideOffset={6} />
    </DatePicker>
  )

  if (!label) return picker

  return (
    <div className={isPaper ? 'paper-date-row' : 'date-field'}>
      <label htmlFor={inputId}>{label}</label>
      {picker}
    </div>
  )
}
