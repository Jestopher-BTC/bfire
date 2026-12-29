import { agreedHandoffMode } from '../lib/tradeGuide'
import type { TradeState } from '../types'
import { ARKADE_DUST_SATS } from './constants'
import { computePayoff } from './payoff'

export const SELLER_TOP_UP_RECEIPT_ERROR =
  'A seller top-up can settle only after the buyer confirms receipt'

export function isSellerTopUpSplit(priceSats: number, bondRatio: number, sellerSats: number): boolean {
  return sellerSats > computePayoff(priceSats, bondRatio).happy.seller
}

/** Seller top-ups release the whole escrow, so they wait until the buyer can confirm they have the item. */
export function sellerTopUpAllowed(
  trade: Pick<
    TradeState,
    'stage' | 'shipped' | 'receivedAt' | 'handoffMode' | 'deliveryReady' | 'deliveryMode' | 'offerMethod' | 'listing'
  >,
): boolean {
  if (!(trade.stage === 'locked' || trade.stage === 'handoff' || trade.stage === 'rolled' || trade.shipped)) {
    return false
  }
  if (agreedHandoffMode(trade as TradeState) === 'ship' && !trade.receivedAt) return false
  return true
}

export function sellerTopUpError(
  trade: Pick<
    TradeState,
    | 'stage'
    | 'shipped'
    | 'receivedAt'
    | 'handoffMode'
    | 'deliveryReady'
    | 'deliveryMode'
    | 'offerMethod'
    | 'listing'
  >,
  sellerSats: number,
): string | null {
  if (!isSellerTopUpSplit(trade.listing.priceSats, trade.listing.bondRatio, sellerSats)) return null
  return sellerTopUpAllowed(trade) ? null : SELLER_TOP_UP_RECEIPT_ERROR
}

export const SHIPPING_AMEND_NOTE_MAX_LEN = 140

export function isAmendReleaseBody(body: Record<string, unknown> | undefined): boolean {
  return body?.amendRelease === true
}

/** Seller may ask to raise shipping after deposits lock and before the item ships. */
export function shippingAmendAllowed(
  trade: Pick<
    TradeState,
    | 'stage'
    | 'shipped'
    | 'receivedAt'
    | 'handoffMode'
    | 'deliveryReady'
    | 'deliveryMode'
    | 'offerMethod'
    | 'listing'
    | 'agreedReleaseSplit'
  >,
): boolean {
  if (!(trade.stage === 'locked' || trade.stage === 'handoff' || trade.stage === 'rolled')) return false
  if (agreedHandoffMode(trade as TradeState) !== 'ship') return false
  if (trade.shipped || trade.receivedAt) return false
  if (trade.agreedReleaseSplit) return false
  return true
}

export function shippingAmendError(
  trade: Parameters<typeof shippingAmendAllowed>[0],
  role: 'buyer' | 'seller' | null,
): string | null {
  if (role !== 'seller') return 'Only the seller can request extra shipping'
  if (!shippingAmendAllowed(trade)) return 'Extra shipping can be requested after deposits lock and before shipping'
  return null
}

/**
 * Extra shipping comes out of the buyer bond. On a live trade the buyer remainder
 * must stay 0 or at least dust, so the later release can settle.
 */
export function maxShippingExtraSats(
  trade: Pick<TradeState, 'payoff'>,
  options?: { live?: boolean; dustSats?: number },
): number {
  const bond = trade.payoff.buyerBond
  if (!options?.live) return bond
  const dust = options.dustSats ?? ARKADE_DUST_SATS
  if (bond < dust) return 0
  if (bond - dust < dust) return bond
  return bond
}

export function shippingExtraError(
  trade: Pick<TradeState, 'payoff' | 'listing'>,
  extraSats: number,
  options?: { live?: boolean; dustSats?: number },
): string | null {
  if (!Number.isInteger(extraSats) || extraSats < 1) return 'Enter extra shipping of at least 1 sat'
  const max = maxShippingExtraSats(trade, options)
  if (extraSats > max) return `Extra shipping cannot exceed ${max.toLocaleString()} sats`
  const buyerSats = trade.payoff.happy.buyer - extraSats
  if (options?.live) {
    const dust = options.dustSats ?? ARKADE_DUST_SATS
    if (buyerSats !== 0 && buyerSats < dust) {
      return `The buyer remainder must be 0 or at least ${dust} sats`
    }
  }
  return null
}

export function agreedSettlementSplit(
  trade: Pick<TradeState, 'splitRequest' | 'agreedReleaseSplit'>,
): { buyerSats: number; sellerSats: number } | null {
  if (trade.splitRequest && !trade.splitRequest.amendRelease) {
    return { buyerSats: trade.splitRequest.buyerSats, sellerSats: trade.splitRequest.sellerSats }
  }
  if (trade.agreedReleaseSplit) {
    return { buyerSats: trade.agreedReleaseSplit.buyerSats, sellerSats: trade.agreedReleaseSplit.sellerSats }
  }
  return null
}

export function proposalRejectionCopy(reason: string, notAccepted = false): string {
  const trimmed = reason.trim()
  if (notAccepted) {
    return trimmed ? `Not accepted by the other app: ${trimmed}` : 'Not accepted by the other app'
  }
  return trimmed || 'The other person declined this request.'
}
