import type { CSSProperties, ReactNode } from 'react'
import { Download } from 'lucide-react'
import { Button } from '@ui-sdk/react/button'
import { computeLineCents, INVOICE_STATUS_LABELS, money, type InvoiceDisplayStatus } from '../lib/invoice'
import {
  accentInk,
  invoiceColumns,
  invoiceLayout,
  lineQuantity,
  type DocumentInvoice,
} from '../lib/documents/layout'
import { saveFile, useTask } from './shared'

type Props = { invoice: DocumentInvoice; today: string }

export function DownloadInvoice({
  invoice,
  today,
  compact,
  disabled,
  validate,
}: Props & { compact?: boolean; disabled?: boolean; validate?: () => boolean }) {
  const { act, busy, error } = useTask()
  async function download() {
    if (validate && !validate()) return
    const { invoicePdf } = await import('../lib/download')
    const bytes = await invoicePdf(invoice, today)
    saveFile(
      (invoice.number || invoice.design.customNumber || 'Draft invoice') + '.pdf',
      bytes,
      'application/pdf',
    )
  }
  return (
    <>
      <Button
        className={compact ? 'icon' : 'btn'}
        disabled={busy || disabled}
        aria-label="Download PDF"
        title="Download PDF"
        onClick={() => act(download)}
      >
        <Download size={18} />
        {!compact && (busy ? 'Preparing PDF…' : 'Download PDF')}
      </Button>
      {error}
    </>
  )
}

export function StatusBadge({ status }: { status: InvoiceDisplayStatus }) {
  return <span className={'badge invoice-status ' + status}>{INVOICE_STATUS_LABELS[status]}</span>
}

export function Paper({ invoice, children }: { invoice: DocumentInvoice; children: ReactNode }) {
  const { template, font, accent } = invoice.design
  const color = /^#[a-f0-9]{6}$/i.test(accent) ? accent : '#1e293b'
  return (
    <article
      aria-label="Invoice sheet"
      className={`panel invoice-paper ${template} ${font}`}
      style={
        {
          '--accent': color,
          '--on-accent': accentInk(color),
          '--paper-heading': accentInk(color) === '#ffffff' ? color : '#1e2631',
        } as CSSProperties
      }
    >
      {children}
    </article>
  )
}

export function PaperTotals({
  layout,
  label,
}: {
  layout: ReturnType<typeof invoiceLayout>
  label?: ReactNode
}) {
  return (
    <div className="paper-totals">
      {layout.adjustments.map(([key, value], index) => (
        <div key={index}>
          <span>{key}</span>
          <span>{value}</span>
        </div>
      ))}
      <div className="paper-total">
        {label ?? <span>{layout.totalLabel}</span>}
        <strong>{layout.total}</strong>
      </div>
      {layout.afterTotal.map(([key, value], index) => (
        <div key={'after-' + index} className="paper-after-total">
          <span>{key}</span>
          <span>{value}</span>
        </div>
      ))}
    </div>
  )
}

export function InvoiceSheet({ invoice, today }: Props) {
  const { design: d, currency, showHours } = invoice
  const layout = invoiceLayout(invoice, today)
  return (
    <Paper invoice={invoice}>
      <div className="paper-head">
        <div className="paper-brand">
          {d.headerStyle === 'name' && d.businessName}
          {d.headerStyle === 'logo' && d.logoDataUrl && <img src={d.logoDataUrl} alt="Business logo" />}
        </div>
        <div className="paper-heading">
          <div className="paper-title">{layout.title}</div>
          {d.subtitle && <div>{d.subtitle}</div>}
          <dl className="paper-meta">
            {layout.metadata.map(([key, value]) => (
              <div key={key}>
                <dt>{key}</dt>
                <dd>{value}</dd>
              </div>
            ))}
            {layout.status && (
              <div>
                <dt>Status</dt>
                <dd>
                  <StatusBadge status={layout.status} />
                </dd>
              </div>
            )}
          </dl>
        </div>
      </div>
      <div className="paper-parties">
        {layout.addresses.map(([label, value], index) => (
          <div key={index}>
            <div className="paper-label">{label}</div>
            {value}
          </div>
        ))}
        <div className="paper-amount">
          <div className="paper-label">{layout.amountLabel}</div>
          <strong>{layout.amountValue}</strong>
        </div>
      </div>
      <table className="paper-lines">
        <thead>
          <tr>
            {invoiceColumns(showHours).map((key) => (
              <th key={key}>{d.columnLabels[key]}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {d.lineItems.map((line, index) => (
            <tr key={index}>
              <td>
                <div className="paper-item-title">{line.title}</div>
                {line.description && <div className="paper-description">{line.description}</div>}
              </td>
              {showHours && (
                <>
                  <td>
                    {lineQuantity(line)}
                    {d.showUnit && line.unit && ' ' + line.unit}
                  </td>
                  <td>{money(line.rateCents, currency)}</td>
                </>
              )}
              <td>
                <strong>{money(computeLineCents(line), currency)}</strong>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <PaperTotals layout={layout} />
      {layout.payments.length > 0 && (
        <section className="paper-payments">
          <div className="paper-label">Payments</div>
          <div className="paper-payment-list">
            {layout.payments.map((payment, index) => (
              <div key={index} className="paper-payment-row">
                <span>{[payment.date, payment.method].filter(Boolean).join(' · ')}</span>
                <strong>{payment.amount}</strong>
              </div>
            ))}
          </div>
        </section>
      )}
      {layout.sections.map(([key, value], index) => (
        <section key={index}>
          <div className="paper-label">{key}</div>
          {value}
        </section>
      ))}
      {d.footer.trim() && <footer>{d.footer}</footer>}
    </Paper>
  )
}
