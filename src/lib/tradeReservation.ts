import { isTradeFinished } from './tradeGuide'
import { boardingExpired, offerExpired } from './timers'
import type { StoredTrade, TradeStage } from '../types'

/**
 * Stages after an offer is accepted and before the joint escrow funding transaction
 * is finalized. Unaccepted `offered` trades are excluded: those sats are still free
 * to withdraw, and a stranger's offer must not pause the seller's auto-withdraw.
 */
export const PRE_LOCK_STAGES = new Set<TradeStage | 'funding' | 'expired'>([
  'accepted',
  'funding',
  'boarding',
  'boarded',
  'proposed',
  'fund_init',
])

export function isLiveTrade(stored: StoredTrade): boolean {
  return !stored.demo && !stored.trade.sandbox
}

export function tradeExpired(stored: StoredTrade, now?: number): boolean {
  if ((stored.trade.stage as string) === 'expired') return true
  return offerExpired(stored.trade, now) || boardingExpired(stored.trade, now)
}

/**
 * A live trade is waiting for its escrow to lock while it sits in a pre-lock step
 * (accepted, boarding, boarded, proposed, fund_init). Publishing `trade.fund_psbt`
 * sets buyerBoarded/sellerBoarded, but that only announces a signed share: the
 * funding coin stays spendable in the wallet until `trade.fund_finalize` moves
 * the trade to `locked`.
 */
export function tradeAwaitingEscrowLock(stored: StoredTrade, now?: number): boolean {
  if (!isLiveTrade(stored)) return false
  if (isTradeFinished(stored.trade) || tradeExpired(stored, now)) return false
  return PRE_LOCK_STAGES.has(stored.trade.stage as TradeStage | 'funding' | 'expired')
}
