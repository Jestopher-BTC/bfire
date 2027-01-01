import type { ReactNode } from 'react'
import { LineIcon, type LineIconName } from '../LineIcon'
import { PriceAmount } from '../PriceAmount'
import type { Stage } from './stage'

export function TradeProgress({ stage }: { stage: Stage }) {
  if (!stage.step) return null
  return (
    <div className="trade-progress" data-v03-step={stage.step}>
      <ol aria-hidden="true">
        {[1, 2, 3, 4].map((step) => <li key={step} className={step <= stage.step! ? 'on' : ''} />)}
      </ol>
      <p className="muted">Step {stage.step} of 4: {stage.label}</p>
    </div>
  )
}

export interface TimelineItem {
  at: 'done' | 'now' | 'next'
  title: string
  note?: string
}

export function Timeline({ items }: { items: TimelineItem[] }) {
  return (
    <ol className="v03-timeline" data-v03-timeline="true">
      {items.map((item) => (
        <li key={item.title} className={item.at} aria-current={item.at === 'now' ? 'step' : undefined}>
          <span className="v03-dot" aria-hidden="true">{item.at === 'done' ? <LineIcon name="check" /> : null}</span>
          <div>
            <p>{item.title}{item.at === 'done' ? <span className="visually-hidden"> (done)</span> : null}</p>
            {item.note ? <p className="muted">{item.note}</p> : null}
          </div>
        </li>
      ))}
    </ol>
  )
}

export function Fact({ icon, tone, children }: { icon: LineIconName; tone?: 'good' | 'warn'; children: ReactNode }) {
  return (
    <div className={tone ? `v03-fact ${tone}` : 'v03-fact'}>
      <LineIcon name={icon} />
      <p>{children}</p>
    </div>
  )
}

export function MoneyRow({ label, note, sats, total = false, both = false }: { label: string; note?: ReactNode; sats: number; total?: boolean; both?: boolean }) {
  return (
    <div className={total ? 'total' : undefined}>
      <dt>{label}{note ? <span className="muted">{note}</span> : null}</dt>
      <dd><PriceAmount sats={sats} both={both} /></dd>
    </div>
  )
}

export function Strip({ id, tone, title, children }: { id: string; tone: 'dark' | 'warn'; title: string; children?: ReactNode }) {
  return (
    <div className={`v03-strip ${tone}`} role="status" data-v03-strip={id}>
      <strong>{title}</strong>
      {children ? <p>{children}</p> : null}
    </div>
  )
}
