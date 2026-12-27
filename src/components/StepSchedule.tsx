import { formatDeadlineDate, scheduleAdvice, scheduleLabel, type TradeSchedule } from '../lib/tradeSchedule'
import type { Role } from '../types'

const TONE = { 'on-track': 'ok', soon: 'warn', late: 'urgent' } as const

/** The current step and its target date. The escrow deadline stays visible under it. */
export function StepSchedule({ schedule, role }: { schedule: TradeSchedule; role: Role }) {
  return (
    <article className={`panel step-schedule ${schedule.status}`} data-step-schedule={schedule.status}>
      <h2>{schedule.title}</h2>
      <p className="step-schedule-due">
        <span className={`timer-pill ${TONE[schedule.status]}`}>{scheduleLabel(schedule)} {schedule.status === 'late' ? null : 'for this step'}</span>
        <span>by {formatDeadlineDate(schedule.dueAt)}</span>
      </p>
      <p>{scheduleAdvice(schedule, role)}</p>
      <p className="muted">
        Final deadline: {formatDeadlineDate(schedule.finalDeadline)}. If the trade is still open then, both people lose what
        they locked.
      </p>
    </article>
  )
}
