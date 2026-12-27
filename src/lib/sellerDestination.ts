import { isBtcListing } from './btcOffers'
import { listingFulfillment } from './listingLocation'
import { agreedHandoffMode } from './tradeGuide'
import type { TradeState } from '../types'

export type SellerDestinationLabel = 'Deliver to' | 'Ship to' | 'Meet at'

export function sellerDestinationDetails(trade: TradeState): string {
  return (trade.deliveryDetails || trade.deliveryHistory?.at(-1)?.details || '').trim()
}

/** Physical goods trades can show a private drop-off, shipping, or meetup place. */
export function tradeUsesSellerDestination(trade: TradeState): boolean {
  if (isBtcListing(trade.listing)) return false
  return listingFulfillment(trade.listing) !== 'digital'
}

export function sellerDestinationLabel(trade: TradeState): SellerDestinationLabel {
  const mode = trade.deliveryReady && trade.deliveryMode ? trade.deliveryMode : agreedHandoffMode(trade)
  if (mode === 'meetup') return 'Meet at'
  if (trade.offerMethod === 'delivery' || listingFulfillment(trade.listing) === 'shipping') return 'Deliver to'
  return 'Ship to'
}

export function sellerDestinationVisible(trade: TradeState, role: 'buyer' | 'seller'): boolean {
  return role === 'seller' && tradeUsesSellerDestination(trade) && Boolean(sellerDestinationDetails(trade))
}
