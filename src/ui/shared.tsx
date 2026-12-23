import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import { useCallback, useRef, useState, type ReactNode } from 'react'
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@ui-sdk/react/dialog'
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  createConfirm,
} from '@ui-sdk/react/alert-dialog'
import { Checkbox as Control, CheckboxIndicator } from '@ui-sdk/react/checkbox'
import { Link } from '@tanstack/react-router'
import { X, Copy, Check } from 'lucide-react'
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
export function Modal({
  initialFocus,
  title,
  onClose,
  children,
}: {
  initialFocus?: string
  title: string
  onClose: () => void
  children: ReactNode
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="wb-dialog" initialFocus={initialFocus}>
        <div className="row between">
          <DialogTitle>{title}</DialogTitle>
          <DialogClose aria-label="Close" className="icon">
            <X />
          </DialogClose>
        </div>
        {children}
      </DialogContent>
    </Dialog>
  )
}

type Question = { title: string; description: string; action: string }

export function useConfirmation() {
  const [ask] = useState(() => createConfirm<Question>())
  const dialog = (
    <AlertDialog controller={ask.controller}>
      <AlertDialogContent<Question> className="wb-dialog">
        {({ payload }) => (
          <>
            <AlertDialogTitle>{payload?.title}</AlertDialogTitle>
            <AlertDialogDescription className="mb">{payload?.description}</AlertDialogDescription>
            <div className="row justify-end">
              <AlertDialogClose className="btn">Cancel</AlertDialogClose>
              <AlertDialogClose className="btn primary" value="confirm">
                {payload?.action}
              </AlertDialogClose>
            </div>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  )
  return [ask, dialog] as const
}

export function Checkbox({
  checked,
  onChange,
  name,
  required,
}: {
  checked?: boolean
  onChange?: (selected: boolean) => void
  name?: string
  required?: boolean
}) {
  return (
    <Control
      className="wb-checkbox"
      name={name}
      required={required}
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
