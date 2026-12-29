import { loadJson, saveJson, STORAGE_KEYS } from './storage'
import { isLiveTrade, tradeAwaitingEscrowLock, tradeExpired } from './tradeReservation'
import { isPendingSwapOpen, type PendingSwapRecord } from '../ark/recoveryStore'
import type { StoredTrade } from '../types'

export const AUTO_WITHDRAW_PAUSED_NOTE =
  'Auto-withdraw is paused while a trade is locking deposits.'

export function loadAutoWithdraw(): boolean {
  return loadJson<boolean>(STORAGE_KEYS.autoWithdraw, false) === true
}

export function saveAutoWithdraw(enabled: boolean): void {
  saveJson(STORAGE_KEYS.autoWithdraw, enabled)
}

/**
 * A live trade keeps auto-withdraw paused through every pre-lock stage, even after this
 * user publishes `trade.fund_psbt` (which sets `buyerBoarded`/`sellerBoarded`). That flag
 * only means a signed share was announced; the funding coin stays spendable in the wallet
 * until `trade.fund_finalize` moves the trade to `locked`.
 *
 * An unaccepted offer pauses only the buyer who made it, so the deposit stays available
 * until the seller accepts. A stranger's offer never pauses the seller.
 */
function tradeAwaitsEscrowLock(stored: StoredTrade, now?: number): boolean {
  if (tradeAwaitingEscrowLock(stored, now)) return true
  if (!isLiveTrade(stored) || tradeExpired(stored, now)) return false
  return stored.trade.stage === 'offered' && stored.userRole === 'buyer'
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
