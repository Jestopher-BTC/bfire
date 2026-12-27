import { formatDeadlineDate, scheduleAdvice, scheduleLabel, type TradeSchedule } from '../lib/tradeSchedule'
import type { Role } from '../types'
import { LineIcon } from './LineIcon'

/** The date of the current step. The escrow deadline stays visible under it. */
export function StepSchedule({ schedule, role }: { schedule: TradeSchedule; role: Role }) {
  const late = schedule.status === 'late'
  return (
    <article className="step-schedule" data-step-schedule={schedule.status}>
      <LineIcon name="clock" />
      <div>
        <p className={late ? 'step-when step-late' : 'step-when'}>
          {late ? scheduleLabel(schedule) : `By ${formatDeadlineDate(schedule.dueAt)}`}
        </p>
        <p>{late ? `This step was due ${formatDeadlineDate(schedule.dueAt)}. ` : null}{scheduleAdvice(schedule, role)}</p>
        <p className="muted">
          The trade must finish by {formatDeadlineDate(schedule.finalDeadline)}. If it is still open then, you both lose
          what you locked.
        </p>
      </div>
    </article>
  )
}
