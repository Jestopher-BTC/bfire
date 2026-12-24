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
