import { summarizeWalletBalances } from './walletBalance'
import type { StoredTrade } from '../types'

export const ARKADE_REFRESH_WINDOW_DAYS = 30

export const WITHDRAW_NOW_TITLE = 'Withdraw now'

export const WITHDRAW_NOW_BODY =
  'BFire is for active trades, not long-term storage. Arkade funds have a refresh window of about 30 days, so withdraw settled sats to your Lightning Address as soon as a trade finishes.'

export const WITHDRAW_NOW_SHORT =
  'Withdraw settled sats now. BFire is for active trades, not storage — Arkade funds have a refresh window.'

/** True only after the wallet has loaded a positive spendable balance. */
export function hasWithdrawableWalletBalance(balanceSats: number | null | undefined): boolean {
  return typeof balanceSats === 'number' && Number.isFinite(balanceSats) && balanceSats > 0
}

/** Available wallet sats that are not reserved for a trade still waiting to lock its escrow. */
export function withdrawableWalletSats(input: {
  balanceSats: number | null | undefined
  trades: StoredTrade[]
  session?: { pubkey?: string | null; tradePubkey?: string | null } | null
}): number {
  if (!hasWithdrawableWalletBalance(input.balanceSats)) return 0
  return summarizeWalletBalances(input.balanceSats, input.trades, input.session ?? null).readyToWithdrawSats
}

/** Prompt only when some wallet sats are free after subtracting deposits reserved for trades awaiting lock. */
export function shouldPromptWithdrawSettledBalance(input: {
  sandbox: boolean
  balanceSats: number | null | undefined
  trades: StoredTrade[]
  session?: { pubkey?: string | null; tradePubkey?: string | null } | null
}): boolean {
  if (input.sandbox) return false
  return withdrawableWalletSats(input) > 0
}
