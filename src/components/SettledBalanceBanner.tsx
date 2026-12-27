import { useEffect } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { isTradeFinished } from '../lib/tradeGuide'
import { shouldPromptWithdrawSettledBalance, withdrawableWalletSats, WITHDRAW_NOW_SHORT } from '../lib/withdrawNow'
import { formatSats } from '../lib/format'

function tradeBalanceEpoch(trades: { id: string; trade: { stage: string; buyerBoarded: boolean; sellerBoarded: boolean; settleArkTxid?: string } }[]): string {
  return trades
    .map((item) => `${item.id}:${item.trade.stage}:${Number(item.trade.buyerBoarded)}${Number(item.trade.sellerBoarded)}:${item.trade.settleArkTxid ?? ''}`)
    .join('|')
}

export function SettledBalanceBanner() {
  const { sandbox, arkStatus, trades, session, refreshArkWallet } = useAppState()
  const location = useLocation()
  const balanceSats = arkStatus?.balanceSats
  const readySats = withdrawableWalletSats({ balanceSats, trades, session })
  const balanceEpoch = tradeBalanceEpoch(trades)
  useEffect(() => {
    if (sandbox || typeof refreshArkWallet !== 'function') return
    void refreshArkWallet()
  }, [balanceEpoch, sandbox, refreshArkWallet])
  if (
    !shouldPromptWithdrawSettledBalance({
      sandbox,
      balanceSats,
      trades,
      session,
    })
  ) {
    return null
  }
  if (location.pathname === '/wallet' || location.pathname === '/payout') return null
  if (location.pathname.startsWith('/trades/')) {
    const tradeId = decodeURIComponent(location.pathname.slice('/trades/'.length))
    const open = trades.find((item) => item.id === tradeId)
    if (open && isTradeFinished(open.trade)) return null
  }

  return (
    <div className="settled-balance-banner" role="status" data-settled-balance-banner="true">
      <p>
        <strong>{formatSats(readySats)} settled.</strong> {WITHDRAW_NOW_SHORT}
      </p>
      <Link className="primary tap" to="/wallet">
        Withdraw now
      </Link>
    </div>
  )
}
