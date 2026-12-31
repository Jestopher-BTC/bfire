import { Navigate } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { v03OpenTradesMarked } from '../lib/v03OpenTrades'
import { v03TradesEnabled } from '../lib/v03Trades'
import { V03TradeScreen } from '../components/v03/TradeScreen'

export function V03TradePage() {
  const { session } = useAppState()
  if (!v03TradesEnabled() && !v03OpenTradesMarked(session?.pubkey ?? '')) return <Navigate to="/trades" replace />
  return <V03TradeScreen />
}
