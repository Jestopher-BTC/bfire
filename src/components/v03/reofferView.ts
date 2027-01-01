import type { Event as NostrEvent } from 'nostr-tools/pure'
import { BOND_ESCROW_1, bondParams } from '../../ark/bondEscrow1/terms'
import { readV03Listing } from '../../protocol/v03/listing'
import {
  REOFFER_WAIT_SEC,
  acceptedReofferPrice,
  agreedReofferAsk,
  askIsBound,
  declinedReofferAsk,
  pendingReofferAsk,
  type ReofferLive,
} from '../../protocol/v03/reoffer'
import { messageOf } from '../../state/v03/outbox'
import type { TradeSummary } from '../../state/v03/desk'
import { readListingBond } from './offerTerms'

type Seen = Pick<TradeSummary, 'record' | 'trade'>

function messagesOf(summary: Seen) {
  return [...summary.record.sent.map(messageOf), ...summary.record.received]
}

function partiesOf(summary: Seen) {
  return summary.record.role === 'buyer'
    ? { buyer: summary.trade.offer.buyer.key, seller: summary.record.peer }
    : { buyer: summary.record.peer, seller: summary.trade.agreement?.seller.key ?? '' }
}

function liveOf(summary: Seen, now: number): ReofferLive {
  return { now, agreementHash: summary.trade.hash, live: summary.trade.state === 'locked' }
}

export function listingAddressOf(summary: TradeSummary): string | null {
  const event = summary.record.listing as NostrEvent | undefined
  const d = event?.tags?.find((tag) => tag[0] === 'd')?.[1]
  return event?.pubkey && d ? `30402:${event.pubkey}:${d}` : summary.trade.offer.listing.address
}

export function reofferState(summary: Seen, now: number) {
  const parties = partiesOf(summary)
  const messages = messagesOf(summary)
  const live = liveOf(summary, now)
  const pending = pendingReofferAsk(messages, summary.record.id, parties.buyer, parties.seller, live)
  const declined = declinedReofferAsk(messages, summary.record.id, parties.buyer, parties.seller)
  const agreedAsk = agreedReofferAsk(messages, summary.record.id, parties.buyer, parties.seller, live)
  const agreed = agreedAsk ? acceptedReofferPrice(messages, summary.record.id, parties.buyer, parties.seller, live) : null
  const bound = Boolean(agreedAsk && askIsBound(agreedAsk, summary.trade.hash))
  const timedOut = Boolean(pending && now >= pending.createdAt + REOFFER_WAIT_SEC)
  return { pending, declined, agreed, bound, timedOut }
}

/** Buyer: a settled trade on this listing whose refund-and-reoffer handshake agreed a price. */
export function buyerReofferPrefill(trades: TradeSummary[], listing: { pubkey: string; d: string }) {
  const address = `30402:${listing.pubkey}:${listing.d}`
  for (const summary of trades) {
    if (summary.record.role !== 'buyer' || summary.trade.state !== 'settled') continue
    if (listingAddressOf(summary) !== address) continue
    const price = acceptedReofferPrice(
      messagesOf(summary), summary.record.id, summary.trade.offer.buyer.key, summary.record.peer,
      { now: 0, agreementHash: summary.trade.hash, live: false },
    )
    if (price) return { price, fromTrade: summary.record.id }
  }
  return null
}

function listingWindowOf(summary: TradeSummary): number | null {
  const event = summary.record.listing as NostrEvent | undefined
  const listing = event?.tags ? readV03Listing(event, 0) : null
  const contract = listing?.contracts.find((item) => item.id === BOND_ESCROW_1)
  return contract ? readListingBond(contract.params)?.window ?? null : null
}

/** Seller: this open offer matches a settled re-offer on listing, buyer key, price, deposits and deadline. */
export function sellerAgreedReoffer(trades: TradeSummary[], offer: TradeSummary, now = 0): number | null {
  if (offer.record.role !== 'seller' || offer.trade.state !== 'offered') return null
  const address = listingAddressOf(offer)
  const offerParams = bondParams(offer.trade.offer)
  const window = listingWindowOf(offer)
  for (const summary of trades) {
    if (summary.record.id === offer.record.id || summary.record.role !== 'seller' || summary.trade.state !== 'settled') continue
    if (listingAddressOf(summary) !== address) continue
    if (summary.record.peer !== offer.trade.offer.buyer.key) continue
    const seller = summary.trade.agreement?.seller.key
    const prior = summary.trade.agreement
    if (!seller || !prior) continue
    const price = acceptedReofferPrice(
      messagesOf(summary), summary.record.id, summary.record.peer, seller,
      { now: 0, agreementHash: summary.trade.hash, live: false },
    )
    if (price !== offer.trade.offer.price) continue
    const priorParams = bondParams(prior)
    if (priorParams.buyerDeposit !== offerParams.buyerDeposit) continue
    if (priorParams.sellerDeposit !== offerParams.sellerDeposit) continue
    if (offerParams.deadline < priorParams.deadline) continue
    if (offerParams.deadline === priorParams.deadline) return price
    if (window !== null && now > 0 && offerParams.deadline <= now + window && offerParams.deadline > now) return price
  }
  return null
}
