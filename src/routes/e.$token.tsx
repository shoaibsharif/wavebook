import { createFileRoute, notFound, useRouter } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import { Textarea } from '@ui-sdk/react/textarea'
import { CircleAlert, CircleCheck, Info, MessageSquare, Printer } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { estimateDisplayStatus, money } from '../lib/invoice'
import type { PublicEstimate } from '../lib/types'
import { DownloadEstimate, EstimateSheet } from '../ui/InvoiceSheet'

export const Route = createFileRoute('/e/$token')({
  ssr: false,
  gcTime: 0,
  head: () => ({
    meta: [{ title: 'Estimate' }],
    links: [{ rel: 'icon', href: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>' }],
  }),
  loader: async ({ params }): Promise<PublicEstimate | null> => {
    if (!/^[A-Za-z0-9_-]{16,200}$/.test(params.token)) throw notFound()
    const response = await fetch(`/api/shared-estimate/${params.token}`, { credentials: 'omit' })
    if (response.status === 404) return null
    if (!response.ok) throw Error('Could not open this estimate.')
    return response.json()
  },
  pendingComponent: () => (
    <main className="main" role="status">
      Opening estimate…
    </main>
  ),
  notFoundComponent: () => <Unavailable />,
  errorComponent: () => <ErrorState />,
  component: PublicEstimatePage,
})

function ErrorState() {
  const router = useRouter()
  return <Unavailable message="Could not open this estimate." onRetry={() => void router.invalidate()} />
}

function Unavailable({
  message = 'This estimate is no longer available.',
  onRetry,
}: {
  message?: string
  onRetry?: () => void
}) {
  return (
    <main className="main stack">
      <p className="warning" role="alert">
        {message}
      </p>
      {onRetry && (
        <div>
          <Button className="btn" onClick={onRetry}>
            Try again
          </Button>
        </div>
      )}
    </main>
  )
}

function formatDate(iso: string) {
  return new Date(iso.slice(0, 10)).toLocaleDateString('en-US', { dateStyle: 'medium', timeZone: 'UTC' })
}

function EstimateStatusBanner({ estimate }: { estimate: PublicEstimate }) {
  const display = estimateDisplayStatus(estimate, estimate.today)
  const amount = money(estimate.amountCents, estimate.currency)
  const { dueDate } = estimate.design

  function banner(tone: string, text: string, Icon = Info) {
    return (
      <div className={'public-invoice-banner row no-print ' + tone} role="status">
        <Icon size={20} aria-hidden />
        <span>{text}</span>
      </div>
    )
  }

  if (display === 'accepted') {
    const datePart = estimate.respondedAt ? ` on ${formatDate(estimate.respondedAt)}` : ''
    if (estimate.responseSource === 'owner') {
      return banner('paid', `Marked accepted by the sender${datePart} · ${amount}`, CircleCheck)
    }
    const whoPart =
      estimate.responseSource === 'client' && estimate.responderName ? ` by ${estimate.responderName}` : ''
    return banner('paid', `Accepted${datePart}${whoPart} · ${amount}`, CircleCheck)
  }
  if (display === 'changes_requested') {
    const datePart = estimate.respondedAt ? ` on ${formatDate(estimate.respondedAt)}` : ''
    const label =
      estimate.responseSource === 'owner'
        ? `Changes recorded by the sender${datePart}`
        : `Changes requested${datePart}`
    return banner('neutral', label, MessageSquare)
  }
  if (display === 'declined') {
    const datePart = estimate.respondedAt ? ` on ${formatDate(estimate.respondedAt)}` : ''
    const label =
      estimate.responseSource === 'owner' ? `Marked declined by the sender${datePart}` : `Declined${datePart}`
    return banner('overdue', label, CircleAlert)
  }
  if (display === 'expired' && dueDate) {
    return banner('overdue', `This estimate expired on ${formatDate(dueDate)}`, CircleAlert)
  }
  if (dueDate) {
    return banner('due', `Estimate for ${amount} · Valid until ${formatDate(dueDate)}`)
  }
  return banner('neutral', `Estimate for ${amount}`)
}

function RespondCard({
  token,
  estimate,
  onUpdated,
  onFeedback,
}: {
  token: string
  estimate: PublicEstimate
  onUpdated: (next: PublicEstimate) => void
  onFeedback: (message: string) => void
}) {
  const [mode, setMode] = useState<'idle' | 'accept' | 'other'>('idle')
  const [reviewedRevision, setReviewedRevision] = useState(estimate.revision)
  const [otherAction, setOtherAction] = useState<'request_changes' | 'decline'>('request_changes')
  const [signerName, setSignerName] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const expired = estimateDisplayStatus(estimate, estimate.today) === 'expired'

  async function submit(action: 'accept' | 'request_changes' | 'decline') {
    if (busy) return
    setBusy(true)
    onFeedback('')
    try {
      const res = await fetch(`/api/shared-estimate/${token}/respond`, {
        method: 'POST',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          revision: reviewedRevision,
          action,
          signerName: signerName.trim() || undefined,
          note: note.trim() || undefined,
        }),
      })
      const data = (await res.json()) as Partial<PublicEstimate> & {
        error?: string
        estimate?: PublicEstimate
      }
      if (res.ok && data.number) {
        onUpdated(data as PublicEstimate)
        setMode('idle')
        onFeedback('')
        return
      }
      if (res.status === 409 && data.estimate) {
        onUpdated(data.estimate)
        setMode('idle')
      }
      onFeedback(data.error ?? 'Could not submit your response. Please try again.')
    } catch {
      onFeedback('Could not submit your response. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel public-pay-card public-estimate-actions no-print stack">
      {mode === 'idle' && (
        <div className="row between wrap">
          <div>
            <h2>Respond to this estimate</h2>
            <p className="small">
              {expired
                ? 'This estimate has expired. Request updated terms or decline below.'
                : 'Accept this estimate to approve the scope and pricing, or request changes.'}
            </p>
          </div>
          <div className="row actions wrap">
            <Button
              className="btn"
              disabled={busy}
              onClick={() => {
                onFeedback('')
                setReviewedRevision(estimate.revision)
                setMode('other')
              }}
            >
              Request changes / Decline
            </Button>
            <Button
              className="btn primary"
              disabled={busy || expired}
              onClick={() => {
                onFeedback('')
                setReviewedRevision(estimate.revision)
                setMode('accept')
              }}
            >
              Accept estimate
            </Button>
          </div>
        </div>
      )}
      {mode === 'accept' && (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault()
            void submit('accept')
          }}
        >
          <h2>Accept estimate</h2>
          <label>
            Your name
            <Input
              className="field"
              required
              maxLength={200}
              placeholder="Full name"
              value={signerName}
              onValueChange={setSignerName}
            />
          </label>
          <label>
            Note (optional)
            <Textarea
              className="field"
              rows={2}
              maxLength={2000}
              placeholder="PO reference, preferred start date, or comments"
              value={note}
              onValueChange={setNote}
            />
          </label>
          <div className="row actions wrap">
            <Button type="button" className="btn" disabled={busy} onClick={() => setMode('idle')}>
              Cancel
            </Button>
            <Button type="submit" className="btn primary" disabled={busy || !signerName.trim()}>
              {busy ? 'Submitting…' : 'Confirm acceptance'}
            </Button>
          </div>
        </form>
      )}
      {mode === 'other' && (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault()
            void submit(otherAction)
          }}
        >
          <div className="row between wrap">
            <h2>{otherAction === 'request_changes' ? 'Request changes' : 'Decline estimate'}</h2>
            <div className="time-switch" role="group" aria-label="Response type">
              <Button
                type="button"
                aria-pressed={otherAction === 'request_changes'}
                onClick={() => setOtherAction('request_changes')}
              >
                Request changes
              </Button>
              <Button
                type="button"
                aria-pressed={otherAction === 'decline'}
                onClick={() => setOtherAction('decline')}
              >
                Decline
              </Button>
            </div>
          </div>
          <label>
            Your name (optional)
            <Input
              className="field"
              maxLength={200}
              placeholder="Full name"
              value={signerName}
              onValueChange={setSignerName}
            />
          </label>
          <label>
            {otherAction === 'request_changes' ? 'What needs to change?' : 'Reason (optional)'}
            <Textarea
              className="field"
              rows={3}
              required={otherAction === 'request_changes'}
              maxLength={2000}
              placeholder={
                otherAction === 'request_changes'
                  ? 'Describe requested scope, quantity, or timeline updates'
                  : 'Optional note for the sender'
              }
              value={note}
              onValueChange={setNote}
            />
          </label>
          <div className="row actions wrap">
            <Button type="button" className="btn" disabled={busy} onClick={() => setMode('idle')}>
              Cancel
            </Button>
            <Button
              type="submit"
              className={otherAction === 'decline' ? 'btn danger' : 'btn primary'}
              disabled={busy || (otherAction === 'request_changes' && !note.trim())}
            >
              {busy
                ? 'Submitting…'
                : otherAction === 'request_changes'
                  ? 'Send change request'
                  : 'Decline estimate'}
            </Button>
          </div>
        </form>
      )}
    </section>
  )
}

function PublicEstimatePage() {
  const loaded = Route.useLoaderData()
  const { token } = Route.useParams()
  const [override, setOverride] = useState<{ token: string; value: PublicEstimate | null } | null>(null)
  const [feedback, setFeedback] = useState<{ token: string; message: string } | null>(null)
  const activeOverride = override && override.token === token ? override : null
  const estimate =
    activeOverride === null
      ? loaded
      : activeOverride.value === null
        ? null
        : !loaded || activeOverride.value.revision >= loaded.revision
          ? activeOverride.value
          : loaded
  const currentRevisionRef = useRef<number | null>(estimate?.revision ?? null)
  useEffect(() => {
    currentRevisionRef.current = estimate?.revision ?? null
  }, [estimate?.revision])

  useEffect(() => {
    let cancelled = false
    async function refresh() {
      if (document.hidden) return
      try {
        const response = await fetch(`/api/shared-estimate/${token}`, { credentials: 'omit' })
        if (cancelled) return
        if (response.status === 404) {
          setOverride({ token, value: null })
          return
        }
        if (!response.ok) return
        const fresh = (await response.json()) as PublicEstimate
        if (cancelled) return
        if (currentRevisionRef.current !== null && fresh.revision > currentRevisionRef.current) {
          setFeedback((prev) => (prev && prev.token === token ? null : prev))
        }
        setOverride((prev) => {
          const prevVal = prev && prev.token === token ? prev.value : undefined
          if (prevVal === null) return prev
          if (prevVal && prevVal.revision > fresh.revision) return prev
          return { token, value: fresh }
        })
      } catch {
        // Ignore transient network errors on background tab refocus.
      }
    }
    document.addEventListener('visibilitychange', refresh)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [token])

  if (!estimate) return <Unavailable />
  const activeFeedback = feedback && feedback.token === token ? feedback.message : ''
  const sender = estimate.design.businessName.trim() || estimate.business.trim().split(/\r?\n/, 1)[0]
  return (
    <>
      <header className="public-invoice-bar row wrap no-print">
        {sender && <strong>{sender}</strong>}
        <div className="row actions wrap">
          <DownloadEstimate estimate={estimate} today={estimate.today} />
          <Button className="btn" onClick={() => window.print()}>
            <Printer size={18} aria-hidden />
            Print
          </Button>
        </div>
      </header>
      <main className="main public-invoice stack">
        <EstimateStatusBanner estimate={estimate} />
        {activeFeedback && (
          <p className="warning no-print" role="alert">
            {activeFeedback}
          </p>
        )}
        {estimate.status === 'sent' && (
          <RespondCard
            token={token}
            estimate={estimate}
            onFeedback={(message) => setFeedback(message ? { token, message } : null)}
            onUpdated={(value) =>
              setOverride((prev) => {
                const prevVal = prev && prev.token === token ? prev.value : undefined
                if (prevVal && prevVal.revision > value.revision) return prev
                return { token, value }
              })
            }
          />
        )}
        {estimate.status !== 'sent' && estimate.responseSource === 'client' && estimate.responseNote && (
          <section className="panel public-pay-card no-print">
            <h2>Recorded note</h2>
            <p>{estimate.responseNote}</p>
          </section>
        )}
        <EstimateSheet estimate={estimate} today={estimate.today} />
      </main>
    </>
  )
}
