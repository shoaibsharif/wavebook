import { useState } from 'react'
import { ArrowLeft, Download, EyeOff, FileSpreadsheet, Link2, FilePlus2, Lock } from 'lucide-react'
import { columnsFor, hours, monthLabel, narrow, project } from '../lib/report'
import type { Workspace, Run, Publication, Report } from '../lib/types'
import { CopyLink, useTask, saveFile } from './shared'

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
                        <details>
                          <summary>{cell.length} PRs</summary>
                          {cell.map((s) => (
                            <div key={s}>{link(s)}</div>
                          ))}
                        </details>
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
      <button className="btn" disabled={busy || !report?.rows.length} onClick={() => download(false)}>
        <FileSpreadsheet />
        Export CSV
      </button>
      <button className="btn primary" disabled={busy || !report?.rows.length} onClick={() => download(true)}>
        <Download />
        Download PDF
      </button>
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
  state: Workspace
  run: Run
  clientId: string
  month: string
  publication?: Publication
  back: () => void
  onInvoice: (p: Publication) => void
  onSaved: (id: string) => void
  links: Record<string, string>
  remember: (id: string, token?: string) => void
}
export function Share({
  state,
  run,
  clientId,
  month,
  publication: p,
  back,
  onInvoice,
  onSaved,
  links,
  remember,
}: ShareProps) {
  const cols = p ? p.report.columns : columnsFor(state)
  const [selection, set] = useState(p ? cols.map((c) => c.id) : ['description', 'prs', 'minutes'])
  const { busy, error, act } = useTask()
  const ids = cols.filter((c) => selection.includes(c.id)).map((c) => c.id)
  const report =
    ids.length === 0 ? null : p ? narrow(p.report, ids) : project(state, clientId, month, ids, 0, '')
  const save = (op: 'saveVersion' | 'publish') =>
    act(async () => {
      const result = await run({ op, clientId, month, columnIds: ids, expectedRevision: state.revision })
      if (result.token) remember(result.id, result.token)
      onSaved(result.id)
    })
  const share = () => {
    if (!p) return save('publish')
    return act(async () => {
      if (p.active && !confirm('Replace this link? The old link will stop working.')) return
      const result = await run({ op: 'link', id: p.id })
      remember(result.id, result.token)
    })
  }
  const current = p && p.active && links[p.id]
  return (
    <>
      <button className="text-link row" onClick={back}>
        <ArrowLeft size={17} />
        Back to {p ? 'reports' : 'time tracking'}
      </button>
      <div className="page-head">
        <h1>{p ? 'Work log · v' + p.report.version : 'Share & export'}</h1>
        <div className="row wrap">
          {!p && (
            <button
              className="btn"
              onClick={() => save('saveVersion')}
              disabled={busy || !report?.rows.length}
            >
              <Lock />
              Save version
            </button>
          )}
          {(!p || !current) && (
            <button
              className="btn"
              onClick={share}
              disabled={busy || !report?.rows.length || (!!p && ids.length !== cols.length)}
            >
              <Link2 />
              {p ? (p.active ? 'Replace link' : 'New link') : 'Publish link'}
            </button>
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
                <button
                  className="btn danger"
                  disabled={busy}
                  onClick={() => {
                    if (confirm('Stop sharing this report?'))
                      act(async () => {
                        await run({ op: 'revoke', id: p.id })
                        remember(p.id)
                      })
                  }}
                >
                  Revoke link
                </button>
              )}
              <button className="btn" onClick={() => onInvoice(p)}>
                <FilePlus2 />
                {state.invoices.some((i) => i.publicationId === p.id) ? 'View invoice' : 'Create invoice'}
              </button>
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
              <input
                type="checkbox"
                checked={ids.includes(c.id)}
                onChange={(e) => set(e.target.checked ? [...ids, c.id] : ids.filter((id) => id !== c.id))}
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
