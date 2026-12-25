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
import { allExpenseCategories } from '../lib/expense'
import { FilterBar } from './FilterBar'
import { saveFile, useTask } from './shared'
import { SelectField, useWorkspace } from './Workspace'

function ReportTable({ report }: { report: BusinessReport }) {
  const { columns, rows, totalsRow, footnote } = report
  if (!rows.length) return <p className="panel inset">No records match these filters.</p>
  return (
    <div>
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
              <tr key={row.key} className={row.emphasis ? 'report-row-' + row.emphasis : undefined}>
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
                    ) : row.emphasis === 'section' ? (
                      row.cells[i]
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
      {footnote && <p className="small report-footnote">{footnote}</p>}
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
  const pnl = kind === 'profit-and-loss'
  const exp = kind === 'expense-details'
  const defaults = rangePreset(kind === 'accounts-aging' ? 'allTime' : 'thisYear', today)
  const useDefault = search.from === undefined && search.to === undefined
  const from = useDefault ? defaults.start : (search.from ?? '')
  const to = useDefault ? defaults.end : (search.to ?? '')
  const { clientId = '', q = '', category = '', compare } = search
  const report = buildBusinessReport(kind, state, today, {
    ...search,
    from,
    to,
    clientId,
    currency: search.currency ?? '',
  })
  const currencies = new Set([...report.availableCurrencies, report.currency])
  const statuses = time || exp ? billingStatuses : kind === 'invoice-details' ? invoiceStatuses : undefined
  const status = (time || exp ? search.billingStatus : search.status) ?? 'all'
  const categories = exp ? allExpenseCategories(state.expenses) : []
  const openCompare = pnl && compare === 'prior' && (!from || !to)
  const filename = kind + '-' + report.currency
  async function download(format: 'pdf' | 'csv') {
    if (format === 'pdf') {
      const { businessReportPdf } = await import('../lib/download')
      saveFile(filename + '.pdf', await businessReportPdf(report), 'application/pdf')
    } else {
      const { businessReportCsv } = await import('../lib/csv')
      saveFile(filename + '.csv', businessReportCsv(report), 'text/csv;charset=utf-8')
    }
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
          {report.subtitleNote && <p className="small">{report.subtitleNote}</p>}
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
                : exp
                  ? 'Search vendor, category, note or receipt'
                  : pnl
                    ? 'Search categories, vendors or clients'
                    : kind === 'tax-summary'
                      ? 'Search taxes or clients'
                      : 'Search clients or invoices'
            }
            activeFilters={
              Number(!!clientId) +
              Number(!!statuses && status !== 'all') +
              Number(exp && !!category) +
              Number(pnl && compare === 'prior')
            }
            onClear={() =>
              change({
                from: '',
                to: '',
                clientId: undefined,
                q: undefined,
                status: undefined,
                billingStatus: undefined,
                category: undefined,
                compare: undefined,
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
                    ...(exp || pnl ? { overhead: 'Business overhead' } : {}),
                    ...Object.fromEntries(state.clients.map((c) => [c.id, c.name])),
                  }}
                  onChange={(value) => change({ clientId: value || undefined })}
                />
                {exp && (
                  <SelectField
                    label="Category"
                    value={category}
                    options={{ '': 'All categories', ...Object.fromEntries(categories.map((c) => [c, c])) }}
                    onChange={(value) => change({ category: value || undefined })}
                  />
                )}
                {statuses && (
                  <SelectField
                    label="Status"
                    value={status}
                    options={statuses}
                    onChange={(value) => change(time || exp ? { billingStatus: value } : { status: value })}
                  />
                )}
                {pnl && (
                  <SelectField
                    label="Compare"
                    value={compare ?? ''}
                    options={{ '': 'No comparison', prior: 'Prior period' }}
                    onChange={(value) => change({ compare: value === 'prior' ? 'prior' : undefined })}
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
          {openCompare && (
            <p className="small report-compare-note">
              Select a start and end date to compare against the prior period.
            </p>
          )}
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
