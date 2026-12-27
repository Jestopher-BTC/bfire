import type { TradeTimer } from '../lib/timers'

export function LowTimerBanner({
  timer,
  busy,
  onExtend,
}: {
  timer: TradeTimer
  busy: boolean
  onExtend?: () => void
}) {
  if (!timer.runningLow || timer.remaining <= 0) return null

  if (timer.kind === 'offer') {
    return (
      <article className="panel low-timer-banner warn" role="status">
        <p className="kicker">Offer ending soon</p>
        <h2>This offer expires in under an hour</h2>
        <p>If nobody accepts, the trade ends and nothing moves.</p>
      </article>
    )
  }

  if (timer.kind === 'boarding') {
    return (
      <article className="panel low-timer-banner warn" role="status">
        <p className="kicker">Time is almost up</p>
        <h2>Less than 2 minutes left to lock deposits</h2>
        <p>Less than 2 minutes left to lock deposits—pay now or this trade will auto-refund.</p>
      </article>
    )
  }

  return (
    <article className={`panel low-timer-banner ${timer.urgency}`} role="status">
      <p className="kicker">{timer.urgency === 'urgent' ? 'Urgent' : 'Timer running low'}</p>
      <h2>Timer running low ({timer.label})</h2>
      <p>Timer running low ({timer.label})—finish the trade or agree on a refund before then. After it, both people lose what they locked.</p>
      {onExtend ? (
        <button type="button" className="primary tap" disabled={busy} onClick={onExtend}>
          Extend Timer
        </button>
      ) : null}
    </article>
  )
}
