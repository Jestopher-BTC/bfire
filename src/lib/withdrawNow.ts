import { currentUserStep, isTradeFinished } from './tradeGuide'
import type { StoredTrade } from '../types'

export const ARKADE_REFRESH_WINDOW_DAYS = 30

export const WITHDRAW_NOW_TITLE = 'Withdraw now'

export const WITHDRAW_NOW_BODY =
  'BFire is for active trades, not long-term storage. Arkade funds have a refresh window of about 30 days, so withdraw settled sats to your Lightning Address as soon as a trade finishes.'

export const WITHDRAW_NOW_SHORT =
  'Withdraw settled sats now. BFire is for active trades, not storage — Arkade funds have a refresh window.'

export function tradeNeedsUnlockedFunding(stored: StoredTrade): boolean {
  if (stored.demo || stored.trade.sandbox) return false
  if (isTradeFinished(stored.trade)) return false
  return currentUserStep(stored.trade) === 2
}

/** True only after the wallet has loaded a positive spendable balance. */
export function hasWithdrawableWalletBalance(balanceSats: number | null | undefined): boolean {
  return typeof balanceSats === 'number' && Number.isFinite(balanceSats) && balanceSats > 0
}

/** Available wallet sats that are not waiting to lock into an active trade. */
export function shouldPromptWithdrawSettledBalance(input: {
  sandbox: boolean
  balanceSats: number | null | undefined
  trades: StoredTrade[]
}): boolean {
  if (input.sandbox) return false
  if (!hasWithdrawableWalletBalance(input.balanceSats)) return false
  return !input.trades.some(tradeNeedsUnlockedFunding)
}
