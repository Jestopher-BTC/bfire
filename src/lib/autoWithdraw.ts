import { loadJson, saveJson, STORAGE_KEYS } from './storage'
import { isTradeFinished } from './tradeGuide'
import { boardingExpired, offerExpired } from './timers'
import { isPendingSwapOpen, type PendingSwapRecord } from '../ark/recoveryStore'
import type { StoredTrade, TradeStage } from '../types'

export const AUTO_WITHDRAW_PAUSED_NOTE =
  'Auto-withdraw is paused while a trade is waiting for your deposit.'

/** Stages where a live trade can still be waiting for this user's lock deposit. */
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

export function myLockedForTrade(stored: StoredTrade): boolean {
  return stored.userRole === 'buyer' ? stored.trade.buyerBoarded : stored.trade.sellerBoarded
}

function tradeExpired(stored: StoredTrade, now?: number): boolean {
  const stage = stored.trade.stage as TradeStage | 'expired'
  if (stage === 'expired') return true
  return offerExpired(stored.trade, now) || boardingExpired(stored.trade, now)
}

function tradeAwaitsUserDeposit(stored: StoredTrade, now?: number): boolean {
  if (stored.demo || stored.trade.sandbox) return false
  if (isTradeFinished(stored.trade) || tradeExpired(stored, now)) return false
  if (myLockedForTrade(stored)) return false
  return PRE_LOCK_STAGES.has(stored.trade.stage as TradeStage | 'funding' | 'expired')
}

function hasOpenIncomingSwapIn(pendingSwapIns: PendingSwapRecord[] | undefined): boolean {
  if (!pendingSwapIns?.length) return false
  return pendingSwapIns.some((item) => item.direction === 'in' && isPendingSwapOpen(item))
}

/**
 * Pause auto-withdraw while a live trade still needs this user's deposit, or while
 * an incoming Lightning swap-in is still funding that lock.
 */
export function shouldPauseAutoWithdraw(
  trades: StoredTrade[],
  pendingSwapIns?: PendingSwapRecord[],
  now?: number,
): boolean {
  if (hasOpenIncomingSwapIn(pendingSwapIns)) return true
  return trades.some((stored) => tradeAwaitsUserDeposit(stored, now))
}
