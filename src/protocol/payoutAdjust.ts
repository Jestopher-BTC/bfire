import { agreedHandoffMode } from '../lib/tradeGuide'
import type { TradeState } from '../types'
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
