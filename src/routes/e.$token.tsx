import { createFileRoute, notFound, useRouter } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import { Textarea } from '@ui-sdk/react/textarea'
import { CircleAlert, CircleCheck, Info, MessageSquare, Printer } from 'lucide-react'
import { useEffect, useState } from 'react'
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
  errorComponent: () => <Unavailable message="Could not open this estimate." />,
  component: PublicEstimatePage,
})

function Unavailable({ message = 'This estimate is no longer available.' }: { message?: string }) {
  return (
    <main className="main">
      <p className="warning" role="alert">
        {message}
      </p>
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
    const whoPart =
      estimate.responseSource === 'client' && estimate.responderName ? ` by ${estimate.responderName}` : ''
    return banner('paid', `Accepted${datePart}${whoPart} · ${amount}`, CircleCheck)
  }
  if (display === 'changes_requested') {
    const datePart = estimate.respondedAt ? ` on ${formatDate(estimate.respondedAt)}` : ''
    return banner('neutral', `Changes requested${datePart}`, MessageSquare)
  }
  if (display === 'declined') {
    const datePart = estimate.respondedAt ? ` on ${formatDate(estimate.respondedAt)}` : ''
    return banner('overdue', `Declined${datePart}`, CircleAlert)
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
}: {
  token: string
  estimate: PublicEstimate
  onUpdated: (next: PublicEstimate) => void
}) {
  const [mode, setMode] = useState<'idle' | 'accept' | 'other'>('idle')
  const [otherAction, setOtherAction] = useState<'request_changes' | 'decline'>('request_changes')
  const [signerName, setSignerName] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState('')
  const expired = estimateDisplayStatus(estimate, estimate.today) === 'expired'

  async function submit(action: 'accept' | 'request_changes' | 'decline') {
    if (busy) return
    setBusy(true)
    setFeedback('')
    try {
      const res = await fetch(`/api/shared-estimate/${token}/respond`, {
        method: 'POST',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          revision: estimate.revision,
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
        setFeedback('')
        return
      }
      if (res.status === 409 && data.estimate) {
        onUpdated(data.estimate)
        setMode('idle')
      }
      setFeedback(data.error ?? 'Could not submit your response. Please try again.')
    } catch {
      setFeedback('Could not submit your response. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel public-pay-card public-estimate-actions no-print stack">
      {feedback && (
        <p className="warning" role="alert">
          {feedback}
        </p>
      )}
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
                setFeedback('')
                setMode('other')
              }}
            >
              Request changes / Decline
            </Button>
            <Button
              className="btn primary"
              disabled={busy || expired}
              onClick={() => {
                setFeedback('')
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
  const router = useRouter()
  const [override, setOverride] = useState<{ base: PublicEstimate | null; value: PublicEstimate } | null>(
    null,
  )

  useEffect(() => {
    function refresh() {
      if (!document.hidden) void router.invalidate()
    }
    document.addEventListener('visibilitychange', refresh)
    return () => document.removeEventListener('visibilitychange', refresh)
  }, [router])

  const estimate = override && override.base === loaded ? override.value : loaded
  if (!estimate) return <Unavailable />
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
        {estimate.status === 'sent' && (
          <RespondCard
            token={token}
            estimate={estimate}
            onUpdated={(value) => setOverride({ base: loaded, value })}
          />
        )}
        {estimate.status !== 'sent' && estimate.responseNote && (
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
