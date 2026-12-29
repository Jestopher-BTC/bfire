import { bondAmounts, computePayoff, splitPayoutError } from '../protocol/payoff'
import { isBtcListing } from '../lib/btcOffers'
import { TIER_TRUSTED } from '../protocol/reputation'
import { ARKADE_DUST_SATS, MAX_TRADE_TIMEOUT_SEC } from '../protocol/constants'
import type { Listing } from '../types'

/** Shortest escrow window this client will fund. A near deadline lets the other side run out the clock. */
export const MIN_LIVE_TIMEOUT_SEC = 24 * 60 * 60
const CLOCK_SKEW_SEC = 10 * 60

/**
 * Refuse live terms that cannot settle, or that hand one side an advantage, before sats lock.
 * Listing fields come from public relays, so every number is untrusted.
 */
export function assertSafeLiveTerms(
  listing: Pick<Listing, 'priceSats' | 'bondRatio' | 'timeoutSec' | 'market' | 'category' | 'event'>,
): void {
  const { priceSats, bondRatio, timeoutSec } = listing
  if (isBtcListing(listing)) {
    // The escrow roles are reversed for BTC ads: the person buying Bitcoin locks it, and release pays the BTC seller.
    throw new Error('Live Bitcoin offers are paused. Use Practice mode, or trade a physical item.')
  }
  if (!Number.isSafeInteger(priceSats) || priceSats <= 0) throw new Error('This listing has no valid price in sats.')
  const minBond = TIER_TRUSTED.bondRatio
  if (!Number.isFinite(bondRatio) || bondRatio < minBond || bondRatio > 1) {
    throw new Error(`Live trades need a deposit between ${Math.round(minBond * 100)}% and 100% of the price.`)
  }
  const { sellerBond } = bondAmounts(priceSats, bondRatio)
  if (sellerBond < ARKADE_DUST_SATS) {
    throw new Error(
      `The ${sellerBond} sat deposit is below the ${ARKADE_DUST_SATS} sat network minimum, so the escrow could not pay it back. Raise the price or the deposit.`,
    )
  }
  if (!Number.isFinite(timeoutSec) || timeoutSec < MIN_LIVE_TIMEOUT_SEC) {
    throw new Error('This listing gives less than 24 hours before the deposits are forfeited.')
  }
}

/** Check the agreed deadline against this device's clock. The accept time comes from the other person. */
export function assertSafeDeadline(timeoutAt: number | null, now = Math.floor(Date.now() / 1000)): void {
  const remaining = (timeoutAt ?? 0) - now
  if (remaining < MIN_LIVE_TIMEOUT_SEC - CLOCK_SKEW_SEC || remaining > MAX_TRADE_TIMEOUT_SEC + CLOCK_SKEW_SEC) {
    throw new Error('The escrow deadline is not safe. Check the clock on both devices, then start a new trade.')
  }
}

/**
 * A live split can refund part of the item price or pay the seller extra from the buyer deposit.
 * Both amounts must stay inside the locked pot, and a full refund still uses mutual cancel.
 */
export function assertSettleableSplit(listing: Pick<Listing, 'priceSats' | 'bondRatio'>, buyerSats: number): void {
  const payoff = computePayoff(listing.priceSats, listing.bondRatio)
  const sellerSats = payoff.totalLocked - buyerSats
  const error = splitPayoutError(listing.priceSats, listing.bondRatio, buyerSats, sellerSats, { live: true })
  if (error) {
    const min = 0
    const max = payoff.buyerBond + listing.priceSats - 1
    throw new Error(
      `${error} A live split must give the buyer between ${min.toLocaleString()} and ${max.toLocaleString()} sats. Use mutual cancel for a full refund.`,
    )
  }
}
