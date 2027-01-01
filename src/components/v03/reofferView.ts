import type { Event as NostrEvent } from 'nostr-tools/pure'
import {
  REOFFER_WAIT_SEC,
  acceptedReofferPrice,
  declinedReofferAsk,
  pendingReofferAsk,
} from '../../protocol/v03/reoffer'
import { messageOf } from '../../state/v03/outbox'
import type { TradeSummary } from '../../state/v03/desk'

type Seen = Pick<TradeSummary, 'record' | 'trade'>

function messagesOf(summary: Seen) {
  return [...summary.record.sent.map(messageOf), ...summary.record.received]
}

function partiesOf(summary: Seen) {
  return summary.record.role === 'buyer'
    ? { buyer: summary.trade.offer.buyer.key, seller: summary.record.peer }
    : { buyer: summary.record.peer, seller: summary.trade.agreement?.seller.key ?? '' }
}

export function listingAddressOf(summary: TradeSummary): string | null {
  const event = summary.record.listing as NostrEvent | undefined
  const d = event?.tags?.find((tag) => tag[0] === 'd')?.[1]
  return event?.pubkey && d ? `30402:${event.pubkey}:${d}` : summary.trade.offer.listing.address
}

export function reofferState(summary: Seen, now: number) {
  const parties = partiesOf(summary)
  const messages = messagesOf(summary)
  const pending = pendingReofferAsk(messages, summary.record.id, parties.buyer, parties.seller)
  const declined = declinedReofferAsk(messages, summary.record.id, parties.buyer, parties.seller)
  const agreed = acceptedReofferPrice(messages, summary.record.id, parties.buyer, parties.seller)
  const timedOut = Boolean(pending && now >= pending.createdAt + REOFFER_WAIT_SEC)
  return { pending, declined, agreed, timedOut }
}

/** Buyer: a settled trade on this listing whose refund-and-reoffer handshake agreed a price. */
export function buyerReofferPrefill(trades: TradeSummary[], listing: { pubkey: string; d: string }) {
  const address = `30402:${listing.pubkey}:${listing.d}`
  for (const summary of trades) {
    if (summary.record.role !== 'buyer' || summary.trade.state !== 'settled') continue
    if (listingAddressOf(summary) !== address) continue
    const price = acceptedReofferPrice(messagesOf(summary), summary.record.id, summary.trade.offer.buyer.key, summary.record.peer)
    if (price) return { price, fromTrade: summary.record.id }
  }
  return null
}

/** Seller: this open offer matches a settled re-offer on the same listing, buyer trade key and price. */
export function sellerAgreedReoffer(trades: TradeSummary[], offer: TradeSummary): number | null {
  if (offer.record.role !== 'seller' || offer.trade.state !== 'offered') return null
  const address = listingAddressOf(offer)
  for (const summary of trades) {
    if (summary.record.id === offer.record.id || summary.record.role !== 'seller' || summary.trade.state !== 'settled') continue
    if (listingAddressOf(summary) !== address) continue
    if (summary.record.peer !== offer.trade.offer.buyer.key) continue
    const seller = summary.trade.agreement?.seller.key
    if (!seller) continue
    const price = acceptedReofferPrice(messagesOf(summary), summary.record.id, summary.record.peer, seller)
    if (price === offer.trade.offer.price) return price
  }
  return null
}
