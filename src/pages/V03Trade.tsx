import { Navigate } from 'react-router-dom'
import { v03TradesOn } from '../lib/v03Trades'
import { V03TradeScreen } from '../components/v03/TradeScreen'

export function V03TradePage() {
  if (!v03TradesOn()) return <Navigate to="/trades" replace />
  return <V03TradeScreen />
}
