import { createFileRoute, notFound, useRouter } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { CircleAlert, CircleCheck, ExternalLink, Info, Printer } from 'lucide-react'
import { useEffect } from 'react'
import {
  invoiceDisplayStatus,
  invoicePaymentSummary,
  money,
  paymentUrlHost,
  safePaymentUrl,
} from '../lib/invoice'
import type { PublicInvoice } from '../lib/types'
import { DownloadInvoice, InvoiceSheet } from '../ui/InvoiceSheet'

export const Route = createFileRoute('/i/$token')({
  ssr: false,
  gcTime: 0,
  head: () => ({
    meta: [{ title: 'Invoice' }],
    links: [{ rel: 'icon', href: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>' }],
  }),
  loader: async ({ params }): Promise<PublicInvoice | null> => {
    if (!/^[A-Za-z0-9_-]{16,200}$/.test(params.token)) throw notFound()
    const response = await fetch(`/api/shared-invoice/${params.token}`, { credentials: 'omit' })
    if (response.status === 404) return null
    if (!response.ok) throw Error('Could not open this invoice.')
    return response.json()
  },
  pendingComponent: () => (
    <main className="main" role="status">
      Opening invoice…
    </main>
  ),
  notFoundComponent: () => <Unavailable />,
  errorComponent: () => <Unavailable message="Could not open this invoice." />,
  component: PublicInvoicePage,
})

function Unavailable({ message = 'This invoice is no longer available.' }: { message?: string }) {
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

function PaymentStatus({ invoice }: { invoice: PublicInvoice }) {
  const {
    design: { dueDate },
  } = invoice
  const summary = invoicePaymentSummary(invoice)
  const display = invoiceDisplayStatus(invoice, invoice.today)
  const amount = money(invoice.amountCents, invoice.currency)
  function banner(tone: string, text: string, Icon = Info) {
    return (
      <div className={'public-invoice-banner row no-print ' + tone} role="status">
        <Icon size={20} aria-hidden />
        <span>{text}</span>
      </div>
    )
  }
  if (summary.state === 'paid')
    return banner(
      'paid',
      `Paid on ${formatDate(summary.paidAt!)} · ${money(summary.paidTotalCents, invoice.currency)}`,
      CircleCheck,
    )
  if (summary.state === 'partial') {
    const balance = money(summary.balanceDueCents, invoice.currency)
    const paid = money(summary.paidTotalCents, invoice.currency)
    if (display === 'overdue')
      return banner(
        'overdue',
        `${balance} balance due · overdue (due ${formatDate(dueDate)}) · ${paid} paid`,
        CircleAlert,
      )
    if (dueDate) return banner('partial', `${balance} balance due by ${formatDate(dueDate)} (${paid} paid)`)
    return banner('partial', `Balance due: ${balance} (${paid} paid)`)
  }
  if (!dueDate) return banner('neutral', `Amount due: ${amount}`)
  if (display === 'overdue')
    return banner('overdue', `${amount} overdue (due ${formatDate(dueDate)})`, CircleAlert)
  return banner('due', `${amount} due by ${formatDate(dueDate)}`)
}

function PublicInvoicePage() {
  const invoice = Route.useLoaderData()
  const router = useRouter()
  useEffect(() => {
    function refresh() {
      if (!document.hidden) void router.invalidate()
    }
    document.addEventListener('visibilitychange', refresh)
    return () => document.removeEventListener('visibilitychange', refresh)
  }, [router])

  if (!invoice) return <Unavailable />
  const sender = invoice.design.businessName.trim() || invoice.business.trim().split(/\r?\n/, 1)[0]
  const summary = invoicePaymentSummary(invoice)
  const payHref = safePaymentUrl(invoice.paymentUrl)
  const payHost = payHref ? paymentUrlHost(payHref) : ''
  const showPayButton = !!payHref && summary.state !== 'paid' && summary.balanceDueCents > 0

  return (
    <>
      <header className="public-invoice-bar row wrap no-print">
        {sender && <strong>{sender}</strong>}
        <div className="row actions wrap">
          <DownloadInvoice invoice={invoice} today={invoice.today} />
          <Button className="btn" onClick={() => window.print()}>
            <Printer size={18} aria-hidden />
            Print
          </Button>
        </div>
      </header>
      <main className="main public-invoice stack">
        <PaymentStatus invoice={invoice} />
        {showPayButton && (
          <section className="panel public-pay-action row between wrap no-print">
            <div>
              <div className="small">
                {summary.state === 'partial' ? 'Remaining balance' : 'Amount due'}
                {payHost ? ` · Opens ${payHost}` : ''}
              </div>
              <strong className="pay-action-amount">
                {money(summary.balanceDueCents, invoice.currency)}
              </strong>
            </div>
            <a className="btn primary" href={payHref} target="_blank" rel="noopener noreferrer">
              Pay invoice
              <ExternalLink size={16} aria-hidden />
            </a>
          </section>
        )}
        {invoice.details.trim() && (
          <section className="panel public-pay-card no-print">
            <h2>How to pay</h2>
            <p>{invoice.details}</p>
          </section>
        )}
        <InvoiceSheet invoice={invoice} today={invoice.today} />
      </main>
    </>
  )
}
