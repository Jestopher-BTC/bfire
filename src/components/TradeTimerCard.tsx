import { downloadDeadlineIcs } from '../lib/calendar'
import type { TradeTimer } from '../lib/timers'
import { flakeWindowPhrase } from '../protocol/constants'
import { TimerAlertToggle } from './TimerAlertToggle'

export function TradeTimerCard({
  timer,
  tradeId,
  title,
  compact = false,
}: {
  timer: TradeTimer
  tradeId: string
  title: string
  compact?: boolean
}) {
  const helper =
    timer.kind === 'offer'
      ? 'The offer expires in 24 hours. If nobody accepts, this trade ends and nothing moves.'
      : timer.kind === 'boarding'
        ? `Both must lock within ${flakeWindowPhrase()} of accepting, or the trade ends and nothing moves.`
        : 'Finish the trade before this deadline.'

  return (
    <article className={`panel timer-card ${timer.urgency}${compact ? ' compact' : ''}`} role="timer" aria-live="polite">
      {compact ? null : (
        <>
          <p className="kicker">{timer.kind === 'offer' ? 'Offer window' : timer.kind === 'boarding' ? 'Locking deposits' : 'Trade deadline'}</p>
          <p className={`timer-pill ${timer.urgency}`}>{timer.label}</p>
        </>
      )}
      <p>{helper}</p>
      {timer.kind === 'locked' ? (
        <button
          type="button"
          className="ghost tap"
          onClick={() =>
            downloadDeadlineIcs({
              tradeId,
              title,
              deadline: timer.deadline,
              url: `${window.location.origin}/trades/${tradeId}`,
            })
          }
        >
          Add Deadline Reminder to Calendar
        </button>
      ) : null}
      <TimerAlertToggle compact />
    </article>
  )
}
