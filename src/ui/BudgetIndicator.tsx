import type { ProjectBudgetProgress } from '../lib/clients'

export function BudgetIndicator({
  progress,
  compact = false,
}: {
  progress: ProjectBudgetProgress
  compact?: boolean
}) {
  const tone = progress.over ? 'over' : progress.near ? 'near' : 'ok'
  const statusSuffix = progress.over ? ' · Over' : progress.near ? ' · Near' : ''
  const valueText = `${progress.summary}${progress.over ? ' (Over budget)' : ''}`
  if (compact) {
    return (
      <div className={'budget-compact ' + tone} title={`Project budget: ${progress.summary}`}>
        <span className="budget-track" aria-hidden="true">
          <span className="budget-fill" style={{ width: `${progress.barPercent}%` }} />
        </span>
        <span>
          {progress.usedLabel} / {progress.limitLabel}
          {statusSuffix}
        </span>
      </div>
    )
  }
  return (
    <div className={'budget-meter ' + tone}>
      <div className="row between small">
        <span>{progress.type === 'hours' ? 'Hours budget' : 'Amount budget'}</span>
        <span>
          {progress.summary}
          {progress.over ? ' · Over budget' : ''}
        </span>
      </div>
      <div
        className="budget-track"
        role="progressbar"
        aria-label={progress.type === 'hours' ? 'Hours budget used' : 'Amount budget used'}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(100, Math.max(0, progress.percent))}
        aria-valuetext={valueText}
      >
        <div className="budget-fill" style={{ width: `${progress.barPercent}%` }} />
      </div>
    </div>
  )
}
