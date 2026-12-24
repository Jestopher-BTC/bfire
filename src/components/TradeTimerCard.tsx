import { downloadDeadlineIcs } from '../lib/calendar'
import type { TradeTimer } from '../lib/timers'
import { TimerAlertToggle } from './TimerAlertToggle'

export function TradeTimerCard({
  timer,
  tradeId,
  title,
}: {
  timer: TradeTimer
  tradeId: string
  title: string
}) {
  const helper =
    timer.kind === 'boarding'
      ? 'Both sides have 10 minutes to pay. If time runs out before both pay, any deposit already paid automatically returns to your Lightning Address.'
      : 'Finish the trade before this timer ends. If you need more time, extend the timer together.'

  return (
    <article className={`panel timer-card ${timer.urgency}`} role="timer" aria-live="polite">
      <p className="kicker">{timer.kind === 'boarding' ? 'Locking deposits' : 'Trade deadline'}</p>
      <p className={`timer-pill ${timer.urgency}`}>{timer.label}</p>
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
