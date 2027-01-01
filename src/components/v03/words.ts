import { formatWhen } from '../../lib/format'
import { AMEND_LOCKED_FUNDS } from '../../ark/bondEscrow1/terms'
import { TOP_UP_UPDATE_REQUIRED } from '../../protocol/v03/caps'
import { maySignWithoutAsking } from '../../protocol/v03/consent'
import { acceptedReofferPrice, isReofferRefund, reofferTagPrice } from '../../protocol/v03/reoffer'
import type { Allocation, Role, TradeMessage } from '../../protocol/v03/types'
import type { Proposal, Trade } from '../../protocol/v03/trade'
import { messageOf } from '../../state/v03/outbox'
import type { Place, Sent } from '../../state/v03/record'

export { AMEND_LOCKED_FUNDS }

/** Settlement signing does not read live limits. The consent predicate still requires them. */
const UI_LIVE = { now: 0, fundsExpireAt: Number.MAX_SAFE_INTEGER }

export function whenWords(unix: number): string {
  return formatWhen(unix)
}

export function lastSafeLockWords(lastLockTime: number, now: number): string {
  if (now >= lastLockTime) return 'It is too late to lock this trade safely.'
  return `The last safe time to lock is ${whenWords(lastLockTime)}. After that, this trade ends if the funds are not locked.`
}

export function deadlineWords(deadline: number, now: number): string {
  if (now >= deadline) {
    return `The deadline was ${whenWords(deadline)}. If the traders do not settle, all locked funds go to the fallback and neither trader gets them.`
  }
  return `Settle before ${whenWords(deadline)}. After that, all locked funds go to the fallback and neither trader gets them.`
}

export function faultWords(fault: string | undefined): string | null {
  if (!fault) return null
  return `This trade has a problem: ${fault}`
}

export function otherRole(role: Role): Role {
  return role === 'buyer' ? 'seller' : 'buyer'
}

/** Snapshot the copy helper reads. Screens pass trade + record facts; they do not invent strings. */
export interface ViewerState {
  state: string
  reason: string | null
  lockApproved?: boolean
  conflict?: boolean
  placeKind?: Place['kind']
  leaving?: { operatorGone: boolean }
  operatorAway?: boolean
  signedPayout?: boolean
  proposals?: readonly Pick<Proposal, 'from' | 'approved' | 'rejected' | 'action'>[]
  refund?: Allocation | null
  release?: Allocation | null
  /** Full trade, so copy can reuse `maySignWithoutAsking` on the same proposal objects. */
  trade?: Trade
  deadlineLimit?: number
  /** Agreed re-offer price from this device's handshake, if any. */
  reofferAgreedPrice?: number | null
  /** Seller signature for an approved top-up is on this device. */
  topUpSellerSigned?: boolean
}

export interface TermsLabels {
  youLock: string
  price: string
  buyerDeposit: string
  sellerDeposit: string
  completeYou: string
  completeThem: string
  cancelYou: string
  cancelThem: string
  advance: string
}

export interface ViewerCopy {
  status: string
  list: string
  lockWait: string | null
  lateLock: string | null
  notification: { title: string; body: string }
  terms: TermsLabels
}

export function viewerStateOf(input: {
  trade: Trade
  record: {
    id?: string
    role?: Role
    peer?: string
    lockApproved: boolean
    place: Place
    leaving?: { operatorGone: boolean }
    operatorAway?: number
    signedPayout?: { output: string; buyer: number; seller: number }
    deadlineLimit?: number
    sent?: Sent[]
    received?: TradeMessage[]
  }
}): ViewerState {
  const agreement = input.trade.agreement
  return {
    state: input.trade.state,
    reason: input.trade.reason,
    lockApproved: input.record.lockApproved,
    conflict: input.trade.conflict,
    placeKind: input.record.place.kind,
    leaving: input.record.leaving,
    operatorAway: input.record.operatorAway !== undefined,
    signedPayout: Boolean(input.record.signedPayout),
    proposals: input.trade.proposals,
    refund: agreement ? input.trade.profile.refund(agreement) : null,
    release: agreement ? input.trade.profile.release(agreement) : null,
    trade: input.trade,
    deadlineLimit: input.record.deadlineLimit,
    reofferAgreedPrice: agreedReofferPrice(input),
    topUpSellerSigned: topUpSellerSigned(input),
  }
}

function tradeMessages(record: { sent?: Sent[]; received?: TradeMessage[] }): TradeMessage[] {
  return [...(record.received ?? []), ...(record.sent ?? []).map(messageOf)]
}

function topUpSellerSigned(input: {
  trade: Trade
  record: { sent?: Sent[]; received?: TradeMessage[] }
}): boolean {
  const proposal = input.trade.proposals.find((item) => !item.rejected && item.action.kind === 'amend' && item.action.topUp)
  if (!proposal) return false
  return tradeMessages(input.record).some((message) => {
    const contract = message.body.contract as { tx?: unknown; step?: unknown; proposal?: unknown } | undefined
    if (!contract || typeof contract.tx !== 'string') return false
    if (message.type === 'approve' && message.re === proposal.id) return true
    return message.type === 'lock' && contract.step === 'topup-sign' && contract.proposal === proposal.id
  })
}

export function pendingTopUp(trade: Pick<Trade, 'proposals'>): Proposal | undefined {
  return trade.proposals.find((item) => !item.rejected && item.action.kind === 'amend' && Boolean(item.action.topUp))
}

export const PENDING_TOP_UP = 'Finish or cancel the pending top-up first'

function agreedReofferPrice(input: {
  trade: Trade
  record: { id?: string; role?: Role; peer?: string; sent?: Sent[]; received?: TradeMessage[] }
}): number | null {
  const { record, trade } = input
  if (!record.id || !record.peer || !record.sent || !record.received) return null
  const buyer = trade.offer.buyer.key
  const seller = record.role === 'buyer' ? record.peer : (trade.agreement?.seller.key ?? '')
  if (!seller) return null
  return acceptedReofferPrice([...record.sent.map(messageOf), ...record.received], record.id, buyer, seller)
}

function proposalOnTrade(state: ViewerState, proposal: Pick<Proposal, 'from' | 'approved' | 'rejected' | 'action'>): Proposal | null {
  const trade = state.trade
  if (!trade) return null
  return trade.proposals.find((item) => item === proposal) ?? null
}

/**
 * True when this buyer device will co-sign the incoming settlement without a tap.
 * Amount checks stay in `maySignWithoutAsking`.
 */
export function buyerAutoFullRefund(
  role: Role,
  state: ViewerState,
  proposal: Pick<Proposal, 'from' | 'approved' | 'rejected' | 'action'>,
): boolean {
  if (role !== 'buyer' || proposal.from === role || proposal.rejected) return false
  if (proposal.action.kind !== 'settle') return false
  const trade = state.trade
  const full = proposalOnTrade(state, proposal)
  if (!trade || !full) return false
  if (!maySignWithoutAsking({
    trade,
    proposal: full,
    role,
    live: UI_LIVE,
    ...(state.deadlineLimit !== undefined ? { deadlineLimit: state.deadlineLimit } : {}),
  })) return false
  // A refund tagged as a re-offer is a full refund, so the consent predicate is true.
  // The desk still waits for this buyer's recorded agreement before it co-signs.
  if (isReofferRefund(full)) {
    const price = reofferTagPrice(full.message.body)
    return price !== null && state.reofferAgreedPrice === price
  }
  return true
}

function sameAllocation(a: Allocation | null | undefined, b: Allocation | null | undefined): boolean {
  return Boolean(a && b && a.buyer === b.buyer && a.seller === b.seller)
}

function them(role: Role): string {
  return otherRole(role)
}

function proposalStatus(role: Role, state: ViewerState): string | null {
  const open = (state.proposals ?? []).filter((item) => !item.rejected)
  if (open.length === 0) return null
  const incoming = open.find((item) => item.from !== role && !item.approved)
  if (incoming) {
    if (buyerAutoFullRefund(role, state, incoming)) {
      return 'The seller refunded you in full. No action needed.'
    }
    if (incoming.action.kind === 'settle') {
      const refund = sameAllocation(incoming.action.allocation, state.refund)
      return refund
        ? `The ${incoming.from} asked for a refund. Review and approve or reject.`
        : `The ${incoming.from} proposed a payout. Review and approve or reject.`
    }
    return `The ${incoming.from} proposed a change. Review and approve or reject.`
  }
  const mine = open.find((item) => item.from === role && !item.approved)
  if (mine) {
    if (mine.action.kind === 'settle' && sameAllocation(mine.action.allocation, state.refund)) {
      return `Waiting for the ${them(role)} to answer your refund request.`
    }
    return `Waiting for the ${them(role)} to answer your proposal.`
  }
  if (open.some((item) => item.approved && buyerAutoFullRefund(role, state, item))) {
    return 'Full refund on its way. No action needed.'
  }
  const approvedTopUp = open.find((item) => item.approved && item.action.kind === 'amend' && item.action.topUp)
  if (approvedTopUp && approvedTopUp.action.kind === 'amend' && approvedTopUp.action.topUp) {
    if (role === 'buyer') {
      return state.topUpSellerSigned
        ? `Tap Complete the top-up to add ${approvedTopUp.action.topUp} sats`
        : 'Waiting for the seller to sign the top-up.'
    }
    return 'Waiting for the buyer to complete the top-up'
  }
  if (open.some((item) => item.approved)) return 'The proposal is approved. Waiting for the contract.'
  return null
}

function lockWaitWords(role: Role, state: ViewerState): string | null {
  if (state.state === 'offered') {
    return role === 'seller'
      ? 'The funds stay unlocked until you accept.'
      : 'The funds stay unlocked until the seller accepts.'
  }
  if (state.state !== 'accepted') return null
  if (state.conflict) {
    return role === 'seller'
      ? 'You sent two different agreements. Start a new trade.'
      : 'The seller sent two different agreements. Start a new trade.'
  }
  if (state.lockApproved === false) {
    return role === 'buyer'
      ? 'Waiting for your approval before the lock.'
      : 'Waiting for the buyer to confirm the terms before the lock.'
  }
  return 'The funds lock after both sides are ready. Keep this app open.'
}

function statusWords(role: Role, state: ViewerState): string {
  if (state.state === 'offered') {
    return role === 'seller'
      ? 'The buyer sent an offer. Accept or reject it.'
      : 'Waiting for the seller to answer your offer.'
  }
  if (state.state === 'accepted') {
    if (state.lockApproved === false) {
      return role === 'buyer'
        ? 'Check the terms again before the funds lock.'
        : 'You accepted. Waiting for the buyer to confirm the terms before the funds lock.'
    }
    return role === 'seller'
      ? 'You accepted the terms. The funds are not locked yet.'
      : 'The seller accepted the terms. The funds are not locked yet.'
  }
  if (state.state === 'locked') {
    const proposal = proposalStatus(role, state)
    if (proposal) return proposal
    if (state.leaving?.operatorGone) return 'The operator is gone. This trade is publishing on Bitcoin.'
    if (state.leaving) return 'This trade is publishing on Bitcoin.'
    if (state.placeKind === 'published' || state.placeKind === 'swept') {
      return state.signedPayout
        ? 'You signed the payout. The funds are on Bitcoin.'
        : 'The funds are on Bitcoin.'
    }
    if (state.operatorAway) return 'The operator is not answering. The funds are still locked.'
    return 'The funds are locked.'
  }
  if (state.state === 'settled') return 'The funds are paid out. This trade is finished.'
  if (state.state === 'expired') return 'The deadline passed. The fallback took the funds.'
  if (state.state === 'ended' && state.reason === 'rejected') {
    return role === 'seller'
      ? 'This trade ended because you declined the offer, or the buyer withdrew it.'
      : 'This trade ended because the seller declined the offer, or you withdrew it.'
  }
  if (state.state === 'ended' && state.reason === 'lapsed') return 'This trade ended because time ran out before the funds locked.'
  if (state.state === 'ended') return 'This trade has ended.'
  return 'This trade is open.'
}

function notificationWords(role: Role, state: ViewerState, status: string): { title: string; body: string } {
  if (state.state === 'offered' && role === 'seller') {
    return { title: 'New offer', body: 'A buyer sent an offer. Review and accept or reject.' }
  }
  if (state.state === 'offered' && role === 'buyer') {
    return { title: 'Offer sent', body: 'Waiting for the seller to answer your offer.' }
  }
  if (state.state === 'locked') {
    const incoming = (state.proposals ?? []).find((item) => !item.rejected && item.from !== role && !item.approved)
    if (incoming) {
      return { title: 'Trade update', body: status }
    }
  }
  return { title: 'Trade update', body: status }
}

export function termsLabels(role: Role): TermsLabels {
  const counterpart = them(role)
  return {
    youLock: 'You lock',
    price: 'Price',
    buyerDeposit: role === 'buyer' ? 'Your deposit' : 'Buyer deposit',
    sellerDeposit: role === 'seller' ? 'Your deposit' : 'Seller deposit',
    completeYou: 'If the trade completes, you get',
    completeThem: `If the trade completes, ${counterpart} gets`,
    cancelYou: 'If the trade is canceled, you get',
    cancelThem: `If the trade is canceled, ${counterpart} gets`,
    advance: role === 'seller' ? 'Already paid to you' : 'Already paid to the seller',
  }
}

/** Role-aware copy for every v0.3 trade surface: status, list, lock wait, terms, notifications. */
export function viewerCopy(role: Role, state: ViewerState): ViewerCopy {
  const status = statusWords(role, state)
  return {
    status,
    list: status,
    lockWait: lockWaitWords(role, state),
    lateLock: role === 'buyer' && state.state === 'accepted' && state.lockApproved === false
      ? 'The seller answered after the offer expired. Check the terms again before the funds lock.'
      : null,
    notification: notificationWords(role, state, status),
    terms: termsLabels(role),
  }
}

/** Status line for a viewer. Kept so list rows and the trade screen share one helper. */
export function stateWords(role: Role, state: ViewerState): string {
  return viewerCopy(role, state).status
}

export function allocationWords(role: Role, allocation: Allocation): string {
  const mine = role === 'buyer' ? allocation.buyer : allocation.seller
  const theirs = role === 'buyer' ? allocation.seller : allocation.buyer
  return `You get ${mine} sats. The ${them(role)} gets ${theirs} sats.`
}

export function releasePreviewWords(role: Role, allocation: Allocation): string {
  return `New release: ${allocationWords(role, allocation)}`
}

export function listingDepositDiffWords(role: Role, side: Role, offered: number, listed: number): string {
  const label = side === role ? 'Your deposit' : `The ${side} deposit`
  return `${label} is ${offered} sats. The listing asks ${listed} sats.`
}

export function arrivedWords(role: Role): string {
  return role === 'buyer' ? 'You marked the item as received.' : 'The buyer marked the item as received.'
}

export function earlyPayoutHelpWords(role: Role, dust: number): string {
  const deposit = role === 'seller' ? 'your deposit' : 'the seller deposit'
  const paid = role === 'seller' ? 'already paid to you' : 'already paid to the seller'
  return `The trade continues. An early payout must be at least ${dust} sats and less than ${deposit}. Enter the new total ${paid}.`
}

export function amendPriceHelpWords(role: Role): string {
  return role === 'buyer'
    ? 'To add shipping, raise the price. Your deposit falls by the same amount. To lower the price, your deposit rises.'
    : 'To add shipping, raise the price. The buyer deposit falls by the same amount. To lower the price, the buyer deposit rises.'
}

export function amendPreviewWords(role: Role, price: number, buyerDeposit: number): string {
  return role === 'buyer'
    ? `Price ${price} · your remaining deposit ${buyerDeposit}`
    : `Price ${price} · buyer deposit ${buyerDeposit}`
}

export { TOP_UP_UPDATE_REQUIRED }

/** Over-cap copy. When both apps support a top-up, the screen offers Add funds. */
export function amendOverCapWords(input: { role: Role; maxMove: number; canAddFunds: boolean }): string {
  if (!input.canAddFunds) return TOP_UP_UPDATE_REQUIRED
  const deposit = input.role === 'buyer' ? 'your deposit' : 'the buyer deposit'
  return `That's more than the deposit can cover. Add funds to raise the price. The most you can move from ${deposit} without adding funds is ${input.maxMove} sats.`
}

export function amendLockedFundsWords(): string {
  return AMEND_LOCKED_FUNDS
}

export function addFundsHelpWords(role: Role): string {
  return role === 'buyer'
    ? 'You add sats to this trade. The price rises by that amount. The trade continues. The operator fee is 0 sats.'
    : 'Ask for more funds on this trade. The price rises by that amount. The trade continues. The operator fee is 0 sats.'
}

export function topUpPreviewWords(input: {
  role: Role
  topUp: number
  newPrice: number
  newTotal: number
  fee: number
  change: number | null
}): string {
  const change = input.change === null
    ? 'Change is known after the coins are listed.'
    : `Change: ${input.change} sats.`
  const who = input.role === 'buyer' ? 'You add' : 'The buyer adds'
  return `${who} ${input.topUp} sats. New price: ${input.newPrice} sats. New total locked: ${input.newTotal} sats. Fee: ${input.fee} sats. ${change}`
}

export function amendChangeWords(input: {
  role: Role
  priceFrom?: number
  priceTo?: number
  depositFrom?: number
  depositTo?: number
  paidNow: number
  deadlineMoved: boolean
}): string[] {
  const depositLabel = input.role === 'buyer' ? 'Your deposit' : 'Buyer deposit'
  return [
    input.priceFrom !== undefined && input.priceTo !== undefined && input.priceFrom !== input.priceTo
      ? `Price ${input.priceFrom} → ${input.priceTo} sats.`
      : '',
    input.depositFrom !== undefined && input.depositTo !== undefined && input.depositFrom !== input.depositTo
      ? `${depositLabel} ${input.depositFrom} → ${input.depositTo} sats.`
      : '',
    input.paidNow ? `Early payout now: ${input.paidNow} sats. A later refund does not return that payout.` : '',
    input.deadlineMoved ? 'Deadline moves later.' : '',
  ].filter(Boolean)
}

/** True when a string talks about the viewer's own role as if they were someone else. */
export function addressesOwnRoleInThirdPerson(role: Role, text: string): boolean {
  const own = role
  const patterns = [
    new RegExp(`\\bthe ${own}\\b`, 'i'),
    new RegExp(`\\b${own} gets\\b`, 'i'),
    new RegExp(`Waiting for the ${own}\\b`, 'i'),
    new RegExp(`until the ${own}\\b`, 'i'),
    new RegExp(`paid to the ${own}\\b`, 'i'),
    new RegExp(`\\b${own} deposit\\b`, 'i'),
  ]
  return patterns.some((pattern) => pattern.test(text))
}
