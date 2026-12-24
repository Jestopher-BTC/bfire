import { Link } from 'react-router-dom'
import { useAppState } from '../state/AppState'

export function TradeToast() {
  const { tradeToast, dismissTradeToast } = useAppState()
  if (!tradeToast) return null

  return (
    <div className="trade-toast" role="status" aria-live="polite">
      <div>
        <strong>{tradeToast.title}</strong>
        <p>{tradeToast.body}</p>
      </div>
      <div className="trade-toast-actions">
        <Link className="primary tap" to={`/trades/${tradeToast.tradeId}`} onClick={dismissTradeToast}>
          Open trade
        </Link>
        <button type="button" className="ghost tap" onClick={dismissTradeToast}>
          Dismiss
        </button>
      </div>
    </div>
  )
}
