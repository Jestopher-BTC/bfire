import { Link } from 'react-router-dom'
import { WITHDRAW_NOW_BODY, WITHDRAW_NOW_TITLE } from '../lib/withdrawNow'

export function WithdrawNowPrompt({
  compact = false,
  actionHref = '/payout',
  actionLabel = 'Withdraw now',
  onAction,
}: {
  compact?: boolean
  actionHref?: string
  actionLabel?: string
  onAction?: () => void
}) {
  return (
    <article className={`panel withdraw-now-prompt${compact ? ' compact' : ''}`} data-withdraw-now="true">
      <p className="kicker">Settled funds</p>
      <h2>{WITHDRAW_NOW_TITLE}</h2>
      <p>{WITHDRAW_NOW_BODY}</p>
      {onAction ? (
        <button type="button" className="primary tap" onClick={onAction}>
          {actionLabel}
        </button>
      ) : (
        <Link className="primary tap" to={actionHref}>
          {actionLabel}
        </Link>
      )}
    </article>
  )
}
