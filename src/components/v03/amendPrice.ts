import { DUST_SATS, bondParams } from '../../ark/bondEscrow1/terms'
import type { TradeSummary } from '../../state/v03/desk'
import { amendOverCapWords } from './words'

/** Remaining buyer deposit must stay at least this share of the new price. */
export const AMEND_DEPOSIT_PRICE_SHARE = 0.25
/** A price increase may move at most this share of the buyer deposit locked at the start. */
export const AMEND_MAX_ORIGINAL_SHARE = 0.5

export function originalBuyerDepositOf(summary: Pick<TradeSummary, 'record' | 'trade'>): number {
  if (summary.record.terms) return bondParams(summary.record.terms).buyerDeposit
  const offered = summary.trade.offer.params.buyerDeposit
  if (typeof offered === 'number') return offered
  const current = summary.trade.agreement
  if (!current) return 0
  // price + buyerDeposit stays the same, so the lock deposit follows from the offer price.
  return current.price + bondParams(current).buyerDeposit - summary.trade.offer.price
}

export function matchedBuyerDeposit(oldPrice: number, oldDeposit: number, newPrice: number): number {
  return oldDeposit - (newPrice - oldPrice)
}

function remainingFloor(newPrice: number): number {
  return Math.max(DUST_SATS, Math.ceil(AMEND_DEPOSIT_PRICE_SHARE * newPrice))
}

function increaseFits(input: {
  originalBuyerDeposit: number
  buyerDeposit: number
  price: number
  increase: number
}): boolean {
  const { originalBuyerDeposit, buyerDeposit, price, increase } = input
  if (increase <= 0) return true
  if (increase > Math.floor(AMEND_MAX_ORIGINAL_SHARE * originalBuyerDeposit)) return false
  const remaining = buyerDeposit - increase
  return remaining >= remainingFloor(price + increase)
}

/**
 * Largest price increase the form will propose. `newPrice` depends on the increase,
 * so the 25% floor is solved against `price + increase`.
 */
export function maxPriceIncreaseSats(input: {
  originalBuyerDeposit: number
  buyerDeposit: number
  price: number
}): number {
  const half = Math.floor(AMEND_MAX_ORIGINAL_SHARE * input.originalBuyerDeposit)
  let lo = 0
  let hi = Math.min(half, input.buyerDeposit - DUST_SATS)
  if (hi < 0) return 0
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (increaseFits({ ...input, increase: mid })) lo = mid
    else hi = mid - 1
  }
  return lo
}

export function priceIncreaseCapError(input: {
  originalBuyerDeposit: number
  buyerDeposit: number
  price: number
  newPrice: number
}): string | null {
  const increase = input.newPrice - input.price
  if (increase <= 0) return null
  const maxIncrease = maxPriceIncreaseSats(input)
  if (increase <= maxIncrease) return null
  return amendOverCapWords({ role: 'seller', maxMove: maxIncrease, canAddFunds: true })
}
