import { useCallback, useRef, useState, useEffect, type ReactNode } from 'react'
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
    <a className="brand" href="/">
      <img width="39" height="34" src="/wave.svg" alt="" />
      WaveBook
    </a>
  )
}
export function Modal({
  title,
  onClose,
  children,
}: {
  title: string
  onClose: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog ref={ref} className="wb-dialog" aria-label={title} onCancel={onClose}>
      <div className="row between">
        <h2>{title}</h2>
        <button aria-label="Close" className="icon" onClick={onClose}>
          <X />
        </button>
      </div>
      {children}
    </dialog>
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
      <input aria-label="Link" className="field" value={url} readOnly onFocus={(e) => e.target.select()} />
      <button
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
      </button>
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
