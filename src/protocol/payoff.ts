import { ARKADE_DUST_SATS } from './constants'
import type { Payoff } from '../types'

export function bondAmounts(priceSats: number, bondRatio: number): {
  sellerBond: number
  buyerBond: number
  buyerLock: number
  totalLocked: number
} {
  const sellerBond = Math.round(priceSats * bondRatio)
  const buyerBond = sellerBond
  const buyerLock = priceSats + buyerBond
  return {
    sellerBond,
    buyerBond,
    buyerLock,
    totalLocked: sellerBond + buyerLock,
  }
}

export function isValidPartialDelta(priceSats: number, delta: number): boolean {
  return Number.isInteger(delta) && delta >= 1 && delta <= priceSats - 1
}

export interface SplitPayout {
  buyerSats: number
  sellerSats: number
}

/** Signed sats moved from the happy-path buyer payout. Positive refunds the buyer; negative pays the seller extra. */
export function splitDeltaFromHappy(priceSats: number, bondRatio: number, buyerSats: number): number {
  return buyerSats - computePayoff(priceSats, bondRatio).happy.buyer
}

export function extraToSellerFromSplit(priceSats: number, bondRatio: number, sellerSats: number): number {
  return sellerSats - computePayoff(priceSats, bondRatio).happy.seller
}

function payoutMeetsDust(sats: number, dustSats: number): boolean {
  return sats === 0 || sats >= dustSats
}

/**
 * A split may move sats either way inside the locked pot:
 * refund the buyer from the item price, or pay the seller extra from the buyer's bond.
 * buyerPayout stays >= 0 and sellerPayout stays <= price + sellerBond + buyerBond.
 */
export function isValidSplitPayout(
  priceSats: number,
  bondRatio: number,
  buyerSats: number,
  sellerSats: number,
  options?: { dustSats?: number; live?: boolean },
): boolean {
  if (!Number.isInteger(buyerSats) || !Number.isInteger(sellerSats)) return false
  if (buyerSats < 0 || sellerSats < 0) return false
  const payoff = computePayoff(priceSats, bondRatio)
  if (buyerSats + sellerSats !== payoff.totalLocked) return false
  const extraToSeller = sellerSats - payoff.happy.seller
  if (extraToSeller > payoff.buyerBond) return false
  const refundToBuyer = buyerSats - payoff.happy.buyer
  if (refundToBuyer > priceSats) return false
  if (options?.live) {
    // Keep the existing live refund cap: a full refund still uses mutual cancel.
    if (buyerSats > payoff.buyerBond + priceSats - 1) return false
    const dust = options.dustSats ?? ARKADE_DUST_SATS
    if (!payoutMeetsDust(buyerSats, dust) || !payoutMeetsDust(sellerSats, dust)) return false
  }
  return true
}

export function splitPayoutError(
  priceSats: number,
  bondRatio: number,
  buyerSats: number,
  sellerSats: number,
  options?: { dustSats?: number; live?: boolean },
): string | null {
  if (!Number.isInteger(buyerSats) || !Number.isInteger(sellerSats)) return 'Split amounts must be whole sats'
  if (buyerSats < 0 || sellerSats < 0) return 'Split amounts cannot be negative'
  const payoff = computePayoff(priceSats, bondRatio)
  if (buyerSats + sellerSats !== payoff.totalLocked) return 'Split must add up to the locked total'
  if (sellerSats - payoff.happy.seller > payoff.buyerBond) {
    return 'A shipping, fee, or tip adjustment cannot exceed the buyer deposit'
  }
  if (buyerSats - payoff.happy.buyer > priceSats) return 'A refund cannot exceed the item price'
  if (options?.live && buyerSats > payoff.buyerBond + priceSats - 1) {
    return 'A live split cannot refund the full item price. Use mutual cancel for a full refund.'
  }
  if (options?.live) {
    const dust = options.dustSats ?? ARKADE_DUST_SATS
    if (!payoutMeetsDust(buyerSats, dust) || !payoutMeetsDust(sellerSats, dust)) {
      return `Each live payout must be 0 or at least ${dust} sats`
    }
  }
  return null
}

export function partialPresetDelta(priceSats: number, percent: number): number {
  const raw = Math.round(priceSats * (percent / 100))
  return Math.max(1, Math.min(priceSats - 1, raw))
}

export function computePayoff(priceSats: number, bondRatio: number, partialDelta = 0): Payoff {
  const bonds = bondAmounts(priceSats, bondRatio)
  const happySeller = bonds.sellerBond + priceSats
  const happyBuyer = bonds.buyerBond
  const delta = Math.max(0, Math.min(partialDelta, priceSats))
  return {
    priceSats,
    bondRatio,
    ...bonds,
    happy: { seller: happySeller, buyer: happyBuyer },
    partial: {
      delta,
      // Buyer gets deposit + discount D. Seller gets deposit + (itemPrice - D).
      seller: happySeller - delta,
      buyer: happyBuyer + delta,
    },
    cancel: {
      seller: bonds.sellerBond,
      buyer: bonds.buyerLock,
    },
    forfeit: {
      donation: bonds.totalLocked,
      seller: 0,
      buyer: 0,
    },
  }
}

export function assertTimeoutInvariant(timeoutAt: number, batchExpiry: number): void {
  if (timeoutAt > batchExpiry - 48 * 60 * 60) {
    throw new Error('timeoutAt must be at least 48h before batch expiry')
  }
}
