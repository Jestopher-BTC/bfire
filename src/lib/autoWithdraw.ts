import { loadJson, saveJson, STORAGE_KEYS } from './storage'
import { isTradeFinished } from './tradeGuide'
import { boardingExpired, offerExpired } from './timers'
import { isPendingSwapOpen, type PendingSwapRecord } from '../ark/recoveryStore'
import type { StoredTrade, TradeStage } from '../types'

export const AUTO_WITHDRAW_PAUSED_NOTE =
  'Auto-withdraw is paused while a trade is locking deposits.'

/** Stages before the escrow funding transaction is finalized (`locked`). `offered` counts only for the buyer who made the offer. */
const PRE_LOCK_STAGES = new Set<TradeStage | 'funding' | 'expired'>([
  'offered',
  'accepted',
  'funding',
  'boarding',
  'boarded',
  'proposed',
  'fund_init',
])

export function loadAutoWithdraw(): boolean {
  return loadJson<boolean>(STORAGE_KEYS.autoWithdraw, false) === true
}

export function saveAutoWithdraw(enabled: boolean): void {
  saveJson(STORAGE_KEYS.autoWithdraw, enabled)
}

function tradeExpired(stored: StoredTrade, now?: number): boolean {
  const stage = stored.trade.stage as TradeStage | 'expired'
  if (stage === 'expired') return true
  return offerExpired(stored.trade, now) || boardingExpired(stored.trade, now)
}

/**
 * A live trade keeps auto-withdraw paused through every pre-lock stage, even after this
 * user publishes `trade.fund_psbt` (which sets `buyerBoarded`/`sellerBoarded`). That flag
 * only means a signed share was announced; the funding coin stays spendable in the wallet
 * until `trade.fund_finalize` moves the trade to `locked`.
 */
function tradeAwaitsEscrowLock(stored: StoredTrade, now?: number): boolean {
  if (stored.demo || stored.trade.sandbox) return false
  if (isTradeFinished(stored.trade) || tradeExpired(stored, now)) return false
  // Anyone can send an offer, so it must not stop the seller's withdrawals before the seller accepts it.
  if (stored.trade.stage === 'offered' && stored.userRole === 'seller') return false
  return PRE_LOCK_STAGES.has(stored.trade.stage as TradeStage | 'funding' | 'expired')
}

function hasOpenIncomingSwapIn(pendingSwapIns: PendingSwapRecord[] | undefined): boolean {
  if (!pendingSwapIns?.length) return false
  return pendingSwapIns.some((item) => item.direction === 'in' && isPendingSwapOpen(item))
}

/**
 * Pause auto-withdraw while a live trade has not finished locking its escrow, or while
 * an incoming Lightning swap-in is still funding that lock. An offer that the seller has
 * not accepted pauses only the buyer who made it.
 */
export function shouldPauseAutoWithdraw(
  trades: StoredTrade[],
  pendingSwapIns?: PendingSwapRecord[],
  now?: number,
): boolean {
  if (hasOpenIncomingSwapIn(pendingSwapIns)) return true
  return trades.some((stored) => tradeAwaitsEscrowLock(stored, now))
}
