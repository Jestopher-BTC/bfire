import { tradeMilestones } from '../lib/tradeLedger'
import type { TradeState } from '../types'

export function TradeTimeline({ trade }: { trade: TradeState }) {
  return (
    <ol className="trade-milestones" aria-label="Trade timeline">
      {tradeMilestones(trade).map((item) => (
        <li key={item.id} className={`milestone ${item.status}`} data-milestone={item.id} data-status={item.status}>
          <span className="milestone-mark" aria-hidden="true">
            {item.status === 'done' ? '✓' : ''}
          </span>
          <div>
            <strong>{item.label}</strong>
            <p className="muted">{item.detail}</p>
          </div>
        </li>
      ))}
    </ol>
  )
}
