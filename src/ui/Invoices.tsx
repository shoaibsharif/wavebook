import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import { Textarea } from '@ui-sdk/react/textarea'
import { useState } from 'react'
import { Download } from 'lucide-react'
import type { Client, Invoice, Publication, Run } from '../lib/types'
import { hours, monthLabel, money, invoiceTotal } from '../lib/report'
import { Modal, api, saveFile, useTask, useConfirmation, Checkbox } from './shared'
type Props = {
  publication: Publication
  client: Client
  invoice?: Invoice
  run: Run
  close: () => void
  link?: string
  owner: string
}
export function InvoiceDialog({ publication: p, client, invoice, run, close, link, owner }: Props) {
  const [ask, confirmation] = useConfirmation()
  const { busy, error, act } = useTask()
  const [rate, setRate] = useState(String(client.rateCents / 100)),
    [show, setShow] = useState(p.report.minutes !== undefined)
  const [attach, setAttach] = useState(false),
    [include, setInclude] = useState(false),
    [url, setUrl] = useState(link ?? '')
  const cents = Math.round(Number(rate) * 100)
  const title = monthLabel(p.report.month) + ' · v' + p.report.version
  const issued = invoice?.status === 'issued'
  async function download(item: Invoice) {
    let verified: string | undefined
    if (include) {
      const source = new URL(url)
      const token = source.pathname.split('/')[2]
      if (
        source.origin !== location.origin ||
        !token ||
        source.pathname !== '/s/' + token ||
        !/^[A-Za-z0-9_-]+$/.test(token)
      )
        throw Error('Enter a WaveBook report link.')
      const report = await api('shared/' + token)
      if (JSON.stringify(report) !== JSON.stringify(p.report))
        throw Error('Use the link to this exact version.')
      verified = location.origin + source.pathname
    }
    const { invoicePdf } = await import('../lib/download')
    saveFile(
      (item.number || 'Draft') + '.pdf',
      await invoicePdf(item, verified, attach ? p.report : undefined),
      'application/pdf',
    )
  }
  return (
    <Modal title={invoice?.number ?? (invoice ? 'Draft invoice' : 'Create invoice')} onClose={close}>
      {confirmation}
      <p className="small">
        {p.report.client} · {title}
      </p>
      {!invoice ? (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault()
            const data = new FormData(e.currentTarget)
            act(async () => {
              await run({
                op: 'draft',
                publicationId: p.id,
                rateCents: cents,
                business: String(data.get('business')),
                details: String(data.get('details')),
                showHours: show,
                acceptChanges: data.has('accept'),
              })
            })
          }}
        >
          {p.changed && (
            <label className="choice warning">
              <Checkbox required name="accept" />
              The tracker has changed. Bill the saved {hours(p.billingMinutes)} hours from this version.
            </label>
          )}
          <label>
            Bill from
            <Textarea className="field" name="business" required defaultValue={owner} />
          </label>
          <label>
            Hourly rate ({client.currency})
            <Input
              className="field"
              type="number"
              min="0.01"
              step="0.01"
              required
              value={rate}
              onChange={(e) => setRate(e.target.value)}
            />
          </label>
          <label className="choice">
            <Checkbox checked={show} onChange={setShow} />
            Show hours and rate on the invoice
          </label>
          <label>
            Payment terms or notes
            <Textarea className="field" name="details" />
          </label>
          <div className="summary-box">
            <span>
              {hours(p.billingMinutes)} hours × {money(cents, client.currency)}
            </span>
            <h2>
              {money(
                invoiceTotal(p.billingMinutes, Number.isSafeInteger(cents) ? cents : 0),
                client.currency,
              )}
            </h2>
          </div>
          {error}
          <Button type="submit" className="btn primary" disabled={busy}>
            Create draft
          </Button>
        </form>
      ) : (
        <div className="stack">
          <div className="summary-box stack">
            <strong className="whitespace-pre-line">{invoice.business}</strong>
            <p>Development services · {title}</p>
            {invoice.showHours && (
              <p>
                {hours(invoice.minutes)} hours × {money(invoice.rateCents, invoice.currency)}
              </p>
            )}
            <h2>{money(invoice.amountCents, invoice.currency)}</h2>
            <p className="whitespace-pre-line">{invoice.details}</p>
          </div>
          {p.active && (
            <label className="choice">
              <Checkbox checked={include} onChange={setInclude} />
              Include the active work log link
            </label>
          )}
          {include && (
            <Input
              aria-label="Work log link"
              className="field"
              placeholder="Paste the link from this version"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          )}
          <label className="choice">
            <Checkbox checked={attach} onChange={setAttach} />
            Append this work log to the PDF
          </label>
          {error}
          <Button className="btn" disabled={busy} onClick={() => act(() => download(invoice))}>
            <Download />
            {issued ? 'Download PDF' : 'Preview draft PDF'}
          </Button>
          {!issued && (
            <div className="row between">
              <Button
                className="btn danger"
                disabled={busy}
                onClick={async () => {
                  if (
                    await ask({
                      title: 'Discard this draft?',
                      description: 'Its work entries will be available for another invoice.',
                      action: 'Discard draft',
                    })
                  )
                    act(async () => {
                      await run({ op: 'discard', id: invoice.id })
                      close()
                    })
                }}
              >
                Discard draft
              </Button>
              <Button
                className="btn primary"
                disabled={busy}
                onClick={async () => {
                  if (
                    await ask({
                      title: 'Issue this invoice?',
                      description: 'Issuing locks the invoice. WaveBook will not send an email.',
                      action: 'Issue invoice',
                    })
                  )
                    act(() => run({ op: 'issue', id: invoice.id }))
                }}
              >
                Issue invoice
              </Button>
            </div>
          )}
        </div>
      )}
    </Modal>
  )
}
