import type { CSSProperties, ReactNode } from 'react'
import { Download } from 'lucide-react'
import { Button } from '@ui-sdk/react/button'
import {
  computeLineCents,
  ESTIMATE_STATUS_LABELS,
  INVOICE_STATUS_LABELS,
  isLineTaxable,
  money,
  type EstimateDisplayStatus,
  type InvoiceDisplayStatus,
} from '../lib/invoice'
import {
  accentInk,
  estimateLayout,
  invoiceColumns,
  invoiceLayout,
  lineQuantity,
  type DocumentEstimate,
  type DocumentInvoice,
  type DocumentLayout,
  type PrintableDocument,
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

export function DownloadEstimate({
  estimate,
  today,
  compact,
  disabled,
  validate,
}: {
  estimate: DocumentEstimate
  today: string
  compact?: boolean
  disabled?: boolean
  validate?: () => boolean
}) {
  const { act, busy, error } = useTask()
  async function download() {
    if (validate && !validate()) return
    const { estimatePdf } = await import('../lib/download')
    const bytes = await estimatePdf(estimate, today)
    saveFile(
      (estimate.number || estimate.design.customNumber || 'Draft estimate') + '.pdf',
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

export function EstimateStatusBadge({ status }: { status: EstimateDisplayStatus }) {
  return <span className={'badge estimate-status ' + status}>{ESTIMATE_STATUS_LABELS[status]}</span>
}

export function Paper({
  invoice,
  ariaLabel = 'Invoice sheet',
  children,
}: {
  invoice: Pick<PrintableDocument, 'design'>
  ariaLabel?: string
  children: ReactNode
}) {
  const { template, font, accent } = invoice.design
  const color = /^#[a-f0-9]{6}$/i.test(accent) ? accent : '#1e293b'
  return (
    <article
      aria-label={ariaLabel}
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

export function PaperTotals({ layout, label }: { layout: DocumentLayout; label?: ReactNode }) {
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

function DocumentSheet({
  source,
  layout,
  ariaLabel,
  statusClassPrefix,
}: {
  source: PrintableDocument
  layout: DocumentLayout
  ariaLabel: string
  statusClassPrefix: 'invoice-status' | 'estimate-status'
}) {
  const { design: d, currency, showHours } = source
  return (
    <Paper invoice={source} ariaLabel={ariaLabel}>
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
                  <span className={`badge ${statusClassPrefix} ${layout.status.key}`}>
                    {layout.status.label}
                  </span>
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
                {d.tax.rate > 0 && !isLineTaxable(line) && (
                  <div className="paper-description">(Non-taxable)</div>
                )}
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

export function InvoiceSheet({ invoice, today }: Props) {
  return (
    <DocumentSheet
      source={invoice}
      layout={invoiceLayout(invoice, today)}
      ariaLabel="Invoice sheet"
      statusClassPrefix="invoice-status"
    />
  )
}

export function EstimateSheet({ estimate, today }: { estimate: DocumentEstimate; today: string }) {
  return (
    <DocumentSheet
      source={estimate}
      layout={estimateLayout(estimate, today)}
      ariaLabel="Estimate sheet"
      statusClassPrefix="estimate-status"
    />
  )
}
