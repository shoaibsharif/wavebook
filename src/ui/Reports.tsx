import { Button } from '@ui-sdk/react/button'
import { useEffect, useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible'
import { useWorkspace } from './Workspace'
import { ArrowLeft, Download, EyeOff, FileSpreadsheet, Link2, FilePlus2, Lock } from 'lucide-react'
import { columnsFor, hours, monthLabel, narrow, project } from '../lib/report'
import type { Publication, Report } from '../lib/types'
import { CopyLink, useTask, saveFile, useConfirmation, Checkbox } from './shared'

function link(value: string) {
  const label = value.replace(/^https:\/\/[^/]+\/[^/]+\/([^/]+)\/pull\/(\d+)$/, '$1 #$2')
  return /^https:\/\//i.test(value) ? (
    <a className="text-link" href={value} key={value} target="_blank" rel="noreferrer">
      {label}
    </a>
  ) : (
    value
  )
}
export function ReportView({ report: r }: { report: Report }) {
  return (
    <section className="panel report">
      <div className="report-top row between">
        <div>
          <strong>{r.client} &nbsp;/&nbsp; Monthly work log</strong>
          <h2>{monthLabel(r.month)}</h2>
          <p className="small">
            {r.rows.length} work {r.rows.length === 1 ? 'item' : 'items'}
            {r.prCount !== undefined ? ' · ' + r.prCount + ' pull requests' : ''}
            {r.version ? ' · v' + r.version : ''}
          </p>
        </div>
        <img alt="" src="/sailing.svg" />
        {r.minutes !== undefined && (
          <div className="right">
            <p>Total hours</p>
            <h2>{hours(r.minutes)}</h2>
          </div>
        )}
      </div>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              {r.columns.map((c) => (
                <th key={c.id} className={c.type === 'hours' ? 'right' : ''}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {r.rows.map((row, i) => (
              <tr key={i}>
                {row.map((cell, j) => (
                  <td key={j} className={r.columns[j].type === 'hours' ? 'right' : ''}>
                    {Array.isArray(cell) ? (
                      cell.length > 1 ? (
                        <Collapsible>
                          <CollapsibleTrigger className="text-link">{cell.length} PRs</CollapsibleTrigger>
                          <CollapsiblePanel>
                            {cell.map((s) => (
                              <div key={s}>{link(s)}</div>
                            ))}
                          </CollapsiblePanel>
                        </Collapsible>
                      ) : cell.length ? (
                        link(cell[0])
                      ) : (
                        ''
                      )
                    ) : r.columns[j].type === 'url' ? (
                      link(cell)
                    ) : (
                      cell
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
function Downloads({ report }: { report: Report | null }) {
  const { act, busy, error } = useTask()
  const download = (pdf: boolean) =>
    act(async () => {
      if (!report) return
      const { csv, reportPdf } = await import('../lib/download')
      const name = 'Work-log-' + report.month + (report.version ? '-v' + report.version : '')
      if (pdf) saveFile(name + '.pdf', await reportPdf(report), 'application/pdf')
      else saveFile(name + '.csv', csv(report), 'text/csv;charset=utf-8')
    })
  return (
    <>
      {error}
      <Button className="btn" disabled={busy || !report?.rows.length} onClick={() => download(false)}>
        <FileSpreadsheet />
        Export CSV
      </Button>
      <Button className="btn primary" disabled={busy || !report?.rows.length} onClick={() => download(true)}>
        <Download />
        Download PDF
      </Button>
    </>
  )
}
export function PublicPage({ report }: { report: Report }) {
  return (
    <>
      <div className="page-head">
        <h1>Work log</h1>
        <div className="row wrap">
          <Downloads report={report} />
        </div>
      </div>
      <ReportView report={report} />
    </>
  )
}
type ShareProps = {
  clientId: string
  month: string
  publication?: Publication
}
export function Share({ clientId, month, publication: p }: ShareProps) {
  const { state, run, openInvoice, links, remember, rememberPeriod } = useWorkspace()
  useEffect(() => rememberPeriod({ clientId, month }), [clientId, month, rememberPeriod])
  const [ask, confirmation] = useConfirmation()
  const navigate = useNavigate()
  const cols = p ? p.report.columns : columnsFor(state)
  const [selection, set] = useState(p ? cols.map((c) => c.id) : ['description', 'minutes', 'date'])
  const { busy, error, act } = useTask()
  const ids = cols.filter((c) => selection.includes(c.id)).map((c) => c.id)
  const report =
    ids.length === 0 ? null : p ? narrow(p.report, ids) : project(state, clientId, month, ids, 0, '')
  const save = (op: 'saveVersion' | 'publish') =>
    act(async () => {
      const result = await run({ op, clientId, month, columnIds: ids, expectedRevision: state.revision })
      if (result.token) remember(result.id, result.token)
      await navigate({ to: '/reports/$reportId', params: { reportId: result.id }, replace: true })
    })
  const share = () => {
    if (!p) return save('publish')
    return act(async () => {
      if (
        p.active &&
        !(await ask({
          title: 'Replace this link?',
          description: 'The old link will stop working.',
          action: 'Replace link',
        }))
      )
        return
      const result = await run({ op: 'link', id: p.id })
      remember(result.id, result.token)
    })
  }
  const current = p && p.active && links[p.id]
  return (
    <>
      {confirmation}
      {p ? (
        <Link className="text-link row" to="/reports">
          <ArrowLeft size={17} />
          Back to reports
        </Link>
      ) : (
        <Link className="text-link row" to="/time-tracking" search={{ clientId, month }}>
          <ArrowLeft size={17} />
          Back to time tracking
        </Link>
      )}
      <div className="page-head">
        <h1>{p ? 'Work log · v' + p.report.version : 'Share & export'}</h1>
        <div className="row wrap">
          {!p && (
            <Button
              className="btn"
              onClick={() => save('saveVersion')}
              disabled={busy || !report?.rows.length}
            >
              <Lock />
              Save version
            </Button>
          )}
          {(!p || !current) && (
            <Button
              className="btn"
              onClick={share}
              disabled={busy || !report?.rows.length || (!!p && ids.length !== cols.length)}
            >
              <Link2 />
              {p ? (p.active ? 'Replace link' : 'New link') : 'Publish link'}
            </Button>
          )}
          <Downloads report={report} />
        </div>
      </div>
      {error}
      {p && (
        <section className="panel inset stack mb">
          <div className="row between wrap">
            <div>
              <strong>
                {p.report.client} · {monthLabel(p.report.month)}
              </strong>
              <p className="small">
                {p.active
                  ? 'Anyone with the link can view this version.'
                  : 'Private version. No active link.'}{' '}
                {p.changed ? 'The tracker has changed since you saved this version.' : ''}
              </p>
            </div>
            <div className="row wrap">
              {p.active && (
                <Button
                  className="btn danger"
                  disabled={busy}
                  onClick={async () => {
                    if (
                      await ask({
                        title: 'Stop sharing this report?',
                        description: 'The link will stop working. Your saved work log stays private.',
                        action: 'Revoke link',
                      })
                    )
                      act(async () => {
                        await run({ op: 'revoke', id: p.id })
                        remember(p.id)
                      })
                  }}
                >
                  Revoke link
                </Button>
              )}
              <Button className="btn" onClick={() => openInvoice(p)}>
                <FilePlus2 />
                {state.invoices.some((i) => i.publicationId === p.id) ? 'View invoice' : 'Create invoice'}
              </Button>
            </div>
          </div>
          {current ? (
            <>
              <CopyLink url={current} />
              <p className="small">Save this link before reloading the page. You can replace it later.</p>
            </>
          ) : (
            p.active && (
              <p className="small">
                The original link is still active. Replace it only if you need a new address.
              </p>
            )
          )}
        </section>
      )}
      <div className="split">
        <aside className="panel stack inset">
          <div className="row between">
            <h3>Columns</h3>
            <span className="small">
              {ids.length} of {cols.length}
            </span>
          </div>
          <hr />
          {cols.map((c) => (
            <label className="choice" key={c.id}>
              <Checkbox
                checked={ids.includes(c.id)}
                onChange={(selected) => set(selected ? [...ids, c.id] : ids.filter((id) => id !== c.id))}
              />
              {c.label}
            </label>
          ))}
          <hr />
          <p className="small row top">
            <EyeOff size={18} />
            {p
              ? 'These choices affect downloads only. The saved version keeps its original columns.'
              : 'Only selected columns appear in reports and downloads. Save a private version to invoice later, or publish a link.'}
          </p>
        </aside>
        <div className="stack min-w-0">
          <div className="row between">
            <h3>{p ? 'Download preview' : 'Report preview'}</h3>
            <span className="small">{report?.client}</span>
          </div>
          {!report ? (
            <p>Select a column to preview the report.</p>
          ) : report.rows.length ? (
            <ReportView report={report} />
          ) : (
            <p>No hours logged for this month.</p>
          )}
        </div>
      </div>
    </>
  )
}
