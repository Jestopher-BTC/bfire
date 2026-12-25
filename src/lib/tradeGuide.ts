import { formatSatsWithUsd } from './btcPrice'
import type { HandoffMode, Listing, Role, TradeState } from '../types'

export const TRADE_STEPS = [
  { n: 1, label: 'Offer & accept' },
  { n: 2, label: 'Lock deposits' },
  { n: 3, label: 'Ship / hand off' },
  { n: 4, label: 'Confirm & release' },
] as const

export type UserStep = 1 | 2 | 3 | 4

const DONE_STAGES = new Set(['closed', 'partial', 'forfeit', 'flake_swept', 'canceled', 'declined', 'withdrawn'])

export function isTradeFinished(trade: TradeState): boolean {
  return DONE_STAGES.has(trade.stage)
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
  return `Step ${step} of 4 · ${TRADE_STEPS[step - 1].label}`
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
  if (step === 3) {
    if (!trade.deliveryReady) return role === 'buyer' ? null : 'buyer'
    return role === 'seller' ? null : 'seller'
  }
  if (step === 4) return role === 'buyer' ? null : 'buyer'
  return null
}

export function whoseTurnLabel(trade: TradeState, role: Role): string {
  if (isTradeFinished(trade)) return 'This trade is finished'
  if (trade.cancelRequest) {
    return trade.cancelRequest.from === role ? 'Waiting on the other person' : 'Your turn: review the cancel request'
  }
  if (trade.splitRequest) {
    return trade.splitRequest.from === role ? 'Waiting on the other person' : 'Your turn: review the split'
  }
  const waiting = waitingOnRole(trade, role)
  const step = currentUserStep(trade)
  if (step === 1) {
    if (trade.stage === 'idle') return role === 'buyer' ? 'Your turn: send the offer' : 'Waiting on buyer'
    if (trade.stage === 'offered') return role === 'seller' ? 'Your turn: accept or decline' : 'Waiting on seller'
  }
  if (step === 2) {
    const mineLocked = role === 'buyer' ? trade.buyerBoarded : trade.sellerBoarded
    if (!mineLocked) {
      const amount = role === 'buyer' ? trade.payoff.buyerLock : trade.payoff.sellerBond
      return `Your turn: lock ${formatSatsWithUsd(amount)}`
    }
    return waiting === 'buyer' ? 'Waiting on buyer' : 'Waiting on seller'
  }
  if (step === 3) {
    if (!trade.deliveryReady) {
      return role === 'buyer' ? 'Your turn: share delivery details' : 'Waiting on buyer'
    }
    return role === 'seller' ? 'Your turn: confirm shipment or handoff' : 'Waiting on seller'
  }
  if (step === 4) return role === 'buyer' ? 'Your turn: release payment' : 'Waiting on buyer'
  return waiting ? `Waiting on ${waiting}` : 'Your turn'
}
