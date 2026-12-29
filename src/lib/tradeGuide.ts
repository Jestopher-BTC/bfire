import { formatAmount } from './priceUnit'
import { isBtcListing } from './btcOffers'
import { listingFulfillment } from './listingLocation'
import type { HandoffMode, Listing, Role, TradeState } from '../types'

export const TRADE_STEPS = [
  { n: 1, label: 'Offer' },
  { n: 2, label: 'Lock deposits' },
  { n: 3, label: 'Get the item' },
  { n: 4, label: 'Check and pay' },
] as const

export type UserStep = 1 | 2 | 3 | 4

const DONE_STAGES = new Set(['closed', 'partial', 'forfeit', 'flake_swept', 'canceled', 'declined', 'withdrawn'])

export function isTradeFinished(trade: TradeState): boolean {
  return DONE_STAGES.has(trade.stage)
}

/** A finished trade that did not complete: canceled, declined, withdrawn, timed out, or ended early. */
export function isTradeFailed(trade: TradeState): boolean {
  return isTradeFinished(trade) && trade.stage !== 'closed' && trade.stage !== 'partial'
}

export function tradeHasLockedSats(trade: Pick<TradeState, 'buyerBoarded' | 'sellerBoarded' | 'stage'>): boolean {
  return (
    trade.buyerBoarded ||
    trade.sellerBoarded ||
    trade.stage === 'boarding' ||
    trade.stage === 'boarded' ||
    trade.stage === 'locked' ||
    trade.stage === 'handoff' ||
    trade.stage === 'rolled'
  )
}

export function currentUserStep(trade: TradeState): UserStep {
  if (trade.stage === 'closed' || trade.stage === 'partial' || trade.stage === 'forfeit') return 4
  if (trade.shipped || trade.stage === 'handoff') return 4
  if (trade.stage === 'locked' || trade.stage === 'rolled' || (trade.stage === 'canceled' && trade.escrow) || (trade.stage === 'canceled' && trade.timeoutAt)) {
    return 3
  }
  if (
    trade.stage === 'accepted' ||
    trade.stage === 'boarding' ||
    trade.stage === 'boarded' ||
    trade.stage === 'proposed' ||
    trade.stage === 'fund_init'
  ) {
    return 2
  }
  return 1
}

export function tradeStatusLabel(trade: TradeState): string {
  if (trade.stage === 'closed') return 'Completed'
  if (trade.stage === 'partial') return 'Completed — Split applied'
  if (trade.stage === 'forfeit') return 'Timed out'
  if (trade.stage === 'flake_swept') return 'Ended'
  if (trade.stage === 'declined') return 'Declined'
  if (trade.stage === 'withdrawn') return 'Withdrawn'
  if (trade.stage === 'canceled') {
    return trade.payouts.buyer || trade.payouts.seller ? 'Canceled — Full Refund Sent' : 'Canceled'
  }
  const step = currentUserStep(trade)
  return `Step ${step} of 4: ${TRADE_STEPS[step - 1].label}`
}

export function otherRole(role: Role): Role {
  return role === 'buyer' ? 'seller' : 'buyer'
}

export function defaultHandoffMode(listing: Pick<Listing, 'title' | 'summary' | 'description'>): HandoffMode {
  const text = `${listing.title} ${listing.summary} ${listing.description}`.toLowerCase()
  const mentionsShip = /\b(ship|ships|shipping|mail|parcel|insured ship)\b/.test(text)
  const mentionsMeetup = /\b(meetup|meet up|pickup|pick up|local pickup|in person|in-person)\b/.test(text)
  if (mentionsShip && !mentionsMeetup) return 'ship'
  return 'meetup'
}

/** How the item changes hands. A trade starts with a placeholder mode, so read it only after someone sets it. */
export function agreedHandoffMode(trade: TradeState): HandoffMode {
  if (trade.shipped && trade.handoffMode) return trade.handoffMode
  if (trade.deliveryReady && trade.deliveryMode) return trade.deliveryMode
  if (trade.offerMethod) return trade.offerMethod === 'delivery' ? 'ship' : 'meetup'
  const kind = listingFulfillment(trade.listing)
  if (kind === 'shipping') return 'ship'
  if (kind === 'meetup') return 'meetup'
  return defaultHandoffMode(trade.listing)
}

export function tradeChatStarted(trade: TradeState): boolean {
  return trade.stage !== 'idle'
}

export function roleLabel(role: Role): string {
  return role === 'buyer' ? 'Buyer' : 'Seller'
}

export function waitingOnRole(trade: TradeState, role: Role): Role | null {
  if (isTradeFinished(trade)) return null
  if (trade.cancelRequest && trade.cancelRequest.from !== role) return null
  if (trade.splitRequest && trade.splitRequest.from !== role) return null
  const step = currentUserStep(trade)
  if (step === 1) {
    if (trade.stage === 'idle' || trade.stage === 'proposed') return role === 'buyer' ? null : 'buyer'
    if (trade.stage === 'offered') return role === 'seller' ? null : 'seller'
    return null
  }
  if (step === 2) {
    if (role === 'buyer' && !trade.buyerBoarded) return null
    if (role === 'seller' && !trade.sellerBoarded) return null
    if (!trade.buyerBoarded) return 'buyer'
    if (!trade.sellerBoarded) return 'seller'
    return null
  }
  if (step === 3 && !isBtcListing(trade.listing)) {
    const digital = listingFulfillment(trade.listing) === 'digital'
    // Both people arrange a meetup, so neither one waits.
    if (!digital && agreedHandoffMode(trade) === 'meetup') return null
    const next = !digital && !trade.deliveryReady ? 'buyer' : 'seller'
    return role === next ? null : next
  }
  if (step === 3) return role === 'buyer' ? null : 'buyer'
  if (step === 4) return role === 'buyer' ? null : 'buyer'
  return null
}

/** The headline of a trade: what happens now, in one short sentence. */
export function whoseTurnLabel(trade: TradeState, role: Role): string {
  if (isTradeFinished(trade)) return 'This trade is finished'
  const them = otherRole(role)
  if (trade.cancelRequest) {
    return trade.cancelRequest.from === role ? `Waiting for the ${them} to agree to a refund` : `The ${them} asks to cancel and refund everyone`
  }
  if (trade.splitRequest?.amendRelease) {
    return trade.splitRequest.from === role
      ? `Waiting for the ${them} to answer extra shipping`
      : `The ${them} asks for extra shipping`
  }
  if (trade.splitRequest) {
    return trade.splitRequest.from === role ? `Waiting for the ${them} to answer your request` : `The ${them} proposes a new price`
  }
  const buyer = role === 'buyer'
  const step = currentUserStep(trade)
  if (step === 1) {
    if (trade.stage === 'idle') return buyer ? 'Make your offer' : 'Waiting for the buyer to send an offer'
    return buyer ? 'Your offer is with the seller' : 'You have an offer'
  }
  if (step === 2) {
    if (!(buyer ? trade.buyerBoarded : trade.sellerBoarded)) {
      return `Lock ${formatAmount(buyer ? trade.payoff.buyerLock : trade.payoff.sellerBond)} to start`
    }
    return (buyer ? trade.sellerBoarded : trade.buyerBoarded) ? 'Confirming the escrow' : `Waiting for the ${them} to lock`
  }
  if (isBtcListing(trade.listing)) {
    return buyer ? 'Finish the payment in chat, then release' : 'Finish the payment in chat'
  }
  const digital = listingFulfillment(trade.listing) === 'digital'
  const ship = !digital && agreedHandoffMode(trade) === 'ship'
  if (digital) {
    if (buyer) return trade.shipped ? 'Check the item, then pay the seller' : 'The seller is sending your item'
    return trade.shipped ? 'Waiting for the buyer to check it and pay' : 'Send the item to the buyer'
  }
  if (!trade.shipped) {
    if (ship && !trade.deliveryReady) return buyer ? 'Tell the seller where to send it' : 'Waiting for the buyer’s address'
    if (ship) return buyer ? 'The seller is getting your item ready' : 'Ship the item'
    return buyer ? 'Meet the seller and check the item' : 'Meet the buyer and hand over the item'
  }
  if (buyer) return ship && !trade.receivedAt ? 'Your item is on its way' : 'Take your time and check it'
  return ship && !trade.receivedAt ? 'The item is on its way to the buyer' : 'Waiting for the buyer to check it and pay'
}
