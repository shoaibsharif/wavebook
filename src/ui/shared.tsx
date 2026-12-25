import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import { useCallback, useRef, useState } from 'react'
import { Checkbox as Control, CheckboxIndicator } from '@ui-sdk/react/checkbox'
import { Link } from '@tanstack/react-router'
import { Copy, Check } from 'lucide-react'
export async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(
    '/api/' + path,
    body === undefined
      ? {}
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
  )
  const data = (await res.json()) as { message?: string; error?: string }
  if (!res.ok) throw Error(data.message ?? data.error ?? 'Request failed.')
  return data as T
}
export function Brand() {
  return (
    <Link className="brand" to="/time-tracking">
      <img width="39" height="34" src="/wave.svg" alt="" />
      WaveBook
    </Link>
  )
}
export function Checkbox({
  checked,
  onChange,
  name,
  required,
  disabled,
}: {
  checked?: boolean
  onChange?: (selected: boolean) => void
  name?: string
  required?: boolean
  disabled?: boolean
}) {
  return (
    <Control
      className="wb-checkbox"
      name={name}
      required={required}
      disabled={disabled}
      checked={checked}
      onCheckedChange={(next) => onChange?.(next === true)}
    >
      <CheckboxIndicator>
        <Check aria-hidden size={15} />
      </CheckboxIndicator>
    </Control>
  )
}

export function useTask() {
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const act = useCallback(async (fn: () => Promise<unknown>) => {
    if (inFlight.current) return
    inFlight.current = true
    setError('')
    setBusy(true)
    try {
      await fn()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Try again.')
    } finally {
      setBusy(false)
      inFlight.current = false
    }
  }, [])
  return {
    act,
    busy,
    error: error ? (
      <p className="warning" role="alert">
        {error}
      </p>
    ) : null,
  }
}
export function CopyLink({ url }: { url: string }) {
  const [copied, set] = useState(false)
  return (
    <div className="copy row">
      <Input aria-label="Link" className="field" value={url} readOnly onFocus={(e) => e.target.select()} />
      <Button
        className="btn"
        onClick={async (e) => {
          try {
            await navigator.clipboard.writeText(url)
            set(true)
            setTimeout(() => set(false), 2400)
          } catch {
            ;(e.target as HTMLElement).closest('.copy')?.querySelector('input')?.select()
          }
        }}
      >
        {copied ? <Check /> : <Copy />}
        {copied ? 'Copied' : 'Copy link'}
      </Button>
    </div>
  )
}
export function saveFile(name: string, contents: Uint8Array | string, type: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(
    new Blob([typeof contents === 'string' ? contents : new Uint8Array(contents)], { type }),
  )
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 30000)
}

export function RateField({ label, cents }: { label: string; cents?: number }) {
  return (
    <label>
      {label}
      <Input
        className="field"
        name="rate"
        type="number"
        min="0"
        max="10000000"
        step="0.01"
        defaultValue={String((cents ?? 0) / 100)}
      />
    </label>
  )
}

export function useArchiveFilter<T extends { archived: boolean }>(items: T[], label = 'Show archived') {
  const [show, setShow] = useState(false)
  const toggle = items.some((item) => item.archived) && (
    <label className="choice small">
      <Checkbox checked={show} onChange={setShow} /> {label}
    </label>
  )
  return { visible: show ? items : items.filter((item) => !item.archived), toggle }
}

export function ArchiveButton({
  archived,
  onChange,
}: {
  archived: boolean
  onChange: (archived: boolean) => Promise<unknown>
}) {
  const { act, busy, error } = useTask()
  return (
    <>
      <Button
        className={archived ? 'btn' : 'btn danger'}
        disabled={busy}
        onClick={() => act(() => onChange(!archived))}
      >
        {archived ? 'Restore' : 'Archive'}
      </Button>
      {error}
    </>
  )
}
