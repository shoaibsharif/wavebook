import { Link } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { ArrowLeft, Download, FileSpreadsheet } from 'lucide-react'
import {
  buildBusinessReport,
  invoiceStatuses,
  billingStatuses,
  type BusinessReport,
  type BusinessReportFilters,
  type BusinessReportKind,
} from '../lib/analytics'
import { rangePreset } from '../lib/date-ranges'
import { FilterBar } from './FilterBar'
import { saveFile, useTask } from './shared'
import { SelectField, useWorkspace } from './Workspace'

function ReportTable({ report }: { report: BusinessReport }) {
  const { columns, rows, totalsRow } = report
  if (!rows.length) return <p className="panel inset">No records match these filters.</p>
  return (
    <div className="panel report-paper" role="region" aria-label={report.title} tabIndex={0}>
      <table className="time-table report-table" aria-label={report.title}>
        <thead>
          <tr>
            {columns.map(({ label, align }) => (
              <th key={label} scope="col" data-align={align}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              {columns.map(({ label, align }, i) => (
                <td key={label} data-align={align}>
                  {row.invoiceId && label === 'Invoice #' ? (
                    <Link
                      className="text-link"
                      to="/invoices/$invoiceId"
                      params={{ invoiceId: row.invoiceId }}
                    >
                      {row.cells[i]}
                    </Link>
                  ) : (
                    row.cells[i] || '—'
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {totalsRow && (
          <tfoot>
            <tr>
              {columns.map(({ label, align }, i) => (
                <td key={label} data-align={align}>
                  {totalsRow[i]}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  )
}

type Search = Partial<BusinessReportFilters>
export function AnalyticsReport({
  kind,
  search,
  change,
}: {
  kind: BusinessReportKind
  search: Search
  change: (patch: Search) => void
}) {
  const {
    state,
    status: { today },
  } = useWorkspace()
  const { act, error, busy } = useTask()
  const time = kind === 'time-entry-details'
  const defaults = rangePreset(kind === 'accounts-aging' ? 'allTime' : 'thisYear', today)
  const useDefault = search.from === undefined && search.to === undefined
  const from = useDefault ? defaults.start : (search.from ?? '')
  const to = useDefault ? defaults.end : (search.to ?? '')
  const { clientId = '', q = '' } = search
  const report = buildBusinessReport(kind, state, today, {
    ...search,
    from,
    to,
    clientId,
    currency: search.currency ?? '',
  })
  const currencies = new Set([...report.availableCurrencies, report.currency])
  const statuses = time ? billingStatuses : kind === 'invoice-details' ? invoiceStatuses : undefined
  const status = (time ? search.billingStatus : search.status) ?? 'all'
  const filename = kind + '-' + report.currency
  async function download(format: 'pdf' | 'csv') {
    const { businessReportCsv, businessReportPdf } = await import('../lib/download')
    if (format === 'pdf') saveFile(filename + '.pdf', await businessReportPdf(report), 'application/pdf')
    else saveFile(filename + '.csv', businessReportCsv(report), 'text/csv;charset=utf-8')
  }
  return (
    <div className="report-view">
      <Link className="row text-link" to="/reports">
        <ArrowLeft size={17} />
        Back to reports
      </Link>
      <div className="page-head">
        <div>
          <h1>{report.title}</h1>
          <p className="small">
            {report.periodLabel} · {report.currency}
          </p>
        </div>
        <div className="row wrap">
          <Button className="btn" disabled={busy} onClick={() => act(() => download('csv'))}>
            <FileSpreadsheet />
            Export CSV
          </Button>
          <Button className="btn primary" disabled={busy} onClick={() => act(() => download('pdf'))}>
            <Download />
            Download PDF
          </Button>
        </div>
      </div>
      <div className="stack">
        {error}
        <div className="panel">
          <FilterBar
            today={today}
            weekStart={state.billing.weekStart}
            range={{ start: from, end: to }}
            onRange={({ start, end }) => change({ from: start, to: end })}
            query={q}
            onQuery={(q) => change({ q: q || undefined })}
            placeholder={
              time
                ? 'Search time entries'
                : kind === 'tax-summary'
                  ? 'Search taxes or clients'
                  : 'Search clients or invoices'
            }
            activeFilters={Number(!!clientId) + Number(!!statuses && status !== 'all')}
            onClear={() =>
              change({
                from: '',
                to: '',
                clientId: undefined,
                q: undefined,
                status: undefined,
                billingStatus: undefined,
              })
            }
            filters={
              <>
                <SelectField
                  label="Client"
                  value={clientId}
                  options={{
                    '': 'All clients',
                    ...(time ? { internal: 'Internal' } : {}),
                    ...Object.fromEntries(state.clients.map((c) => [c.id, c.name])),
                  }}
                  onChange={(value) => change({ clientId: value || undefined })}
                />
                {statuses && (
                  <SelectField
                    label="Status"
                    value={status}
                    options={statuses}
                    onChange={(value) => change(time ? { billingStatus: value } : { status: value })}
                  />
                )}
                {currencies.size > 1 && (
                  <SelectField
                    label="Currency"
                    value={report.currency}
                    options={Object.fromEntries(Array.from(currencies, (c) => [c, c]))}
                    onChange={(currency) => change({ currency })}
                  />
                )}
              </>
            }
          />
        </div>
        <dl className="report-metrics">
          {report.summary.map(({ label, value }) => (
            <div key={label} className="panel">
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <ReportTable report={report} />
      </div>
    </div>
  )
}
