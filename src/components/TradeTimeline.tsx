import { useState } from 'react'
import { currentStepCaption, tradeMilestones } from '../lib/tradeLedger'
import type { TradeState } from '../types'

function MilestoneList({ trade }: { trade: TradeState }) {
  const items = tradeMilestones(trade)
  return (
    <ol className="trade-milestones" aria-label="Trade timeline">
      {items.map((item) => (
        <li key={item.id} className={`milestone ${item.status}`} data-milestone={item.id} data-status={item.status}>
          <span className="milestone-mark" aria-hidden="true">
            {item.status === 'done' ? '✓' : item.status === 'active' ? '!' : ''}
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

export function TradeTimeline({ trade, variant }: { trade: TradeState; variant: 'desktop' | 'mobile' }) {
  const [open, setOpen] = useState(false)
  const items = tradeMilestones(trade)

  if (variant === 'desktop') {
    return (
      <aside className="trade-timeline trade-timeline-desktop" data-trade-timeline="desktop">
        <p className="kicker">Trade timeline</p>
        <MilestoneList trade={trade} />
      </aside>
    )
  }

  return (
    <div className="trade-timeline trade-timeline-mobile" data-trade-timeline="mobile">
      <div className="trade-timeline-bar">
        <p>{currentStepCaption(trade)}</p>
        <ol className="trade-timeline-dots" aria-hidden="true">
          {items.map((item) => (
            <li key={item.id} className={item.status} />
          ))}
        </ol>
        <button type="button" className="quiet-link tap" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
          Timeline {open ? '▴' : '▾'}
        </button>
      </div>
      {open ? <MilestoneList trade={trade} /> : null}
    </div>
  )
}
