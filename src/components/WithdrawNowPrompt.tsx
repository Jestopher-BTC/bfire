import { Link } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { withdrawableWalletSats, WITHDRAW_NOW_BODY, WITHDRAW_NOW_TITLE } from '../lib/withdrawNow'

export function WithdrawNowPrompt({
  compact = false,
  actionHref = '/wallet',
  actionLabel = 'Withdraw now',
  onAction,
}: {
  compact?: boolean
  actionHref?: string
  actionLabel?: string
  onAction?: () => void
}) {
  const { sandbox, arkStatus, trades, session } = useAppState()
  if (sandbox || withdrawableWalletSats({ balanceSats: arkStatus?.balanceSats, trades: trades ?? [], session }) <= 0) return null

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
