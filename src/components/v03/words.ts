import type { Role } from '../../protocol/v03/types'
import type { Trade } from '../../protocol/v03/trade'
import type { TradeRecord } from '../../state/v03/record'
import { maySignWithoutAsking } from '../../protocol/v03/consent'
import { isReofferRefund, reofferTagPrice } from '../../protocol/v03/reoffer'
import type { Proposal } from '../../protocol/v03/trade'
import { reofferState } from './reofferView'
import { sellerSignedTopUp, topUpOf } from './topUpView'
import { deliveryOf, handOverOf, otherRole, stageOf, type Stage, type ViewerState } from './stage'

export type { ViewerState } from './stage'

/** A day and a time that a person can put in a calendar. */
export function whenWords(unix: number): string {
  return new Date(unix * 1000).toLocaleString(undefined, { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

export function leftWords(until: number, now: number): string {
  const left = until - now
  if (left <= 0) return 'The time is up.'
  const hours = Math.floor(left / 3600)
  if (hours < 1) return 'Less than 1 hour left.'
  if (hours < 48) return `${hours} ${hours === 1 ? 'hour' : 'hours'} left.`
  return `${Math.floor(hours / 24)} days left.`
}

/** A failed step in plain words. The first line never says that money moved, because only the contract can show that. */
export function errorWords(message: string): string {
  if (/fetch|network|timeout|timed out|socket|did not answer|unavailable|relay/i.test(message)) {
    return 'BFire could not finish that step. Check your connection, then try again.'
  }
  return message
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

/** A fault of the automatic part. It tries again by itself, so the user needs the meaning and not the internal text. */
export function faultWords(fault: string | undefined): string | null {
  // The page shows an unsent step by itself (see unsentSince).
  if (!fault || /message was not sent/i.test(fault)) return null
  if (/fee wallet/i.test(fault)) return 'BFire needs a little Bitcoin for fees before it can finish this step.'
  if (/more than one lock|cannot explain/i.test(fault)) return 'BFire found something that it cannot explain, so it stopped. Save a copy of this trade and ask for help.'
  if (/copy/i.test(fault)) return 'The backup of this trade is not complete. Save a copy of it now.'
  return 'The last step did not finish. BFire tries again by itself.'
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
  stage: Stage
  /** One line for the trade page and the trades list. */
  status: string
  terms: TermsLabels
}

/** Settlement signing does not read live limits, but the consent rule asks for them. */
const ANY_TIME = { now: 0, fundsExpireAt: Number.MAX_SAFE_INTEGER }

/** True when this buyer's app signs the seller's refund without a tap. The amounts come from the consent rule of the protocol. */
export function buyerAutoFullRefund(input: { trade: Trade; record: TradeRecord }, proposal: Proposal): boolean {
  const { trade, record } = input
  if (record.role !== 'buyer' || proposal.from === 'buyer' || proposal.rejected || proposal.action.kind !== 'settle') return false
  const { deadlineLimit } = record
  if (!maySignWithoutAsking({ trade, proposal, role: 'buyer', live: ANY_TIME, ...(deadlineLimit !== undefined ? { deadlineLimit } : {}) })) return false
  if (!isReofferRefund(proposal)) return true
  // A refund for a re-offer waits for a bound agreement that this buyer gave on this device.
  const price = reofferTagPrice(proposal.message.body)
  const state = reofferState(input, 0)
  return price !== null && state.agreed === price && state.bound
}

export function viewerStateOf(input: { trade: Trade; record: TradeRecord; restoring?: boolean }): ViewerState {
  const { trade, record } = input
  const open = trade.state === 'locked' ? trade.proposals.filter((item) => !item.rejected) : []
  const refunded = open.find((item) => buyerAutoFullRefund(input, item))
  const reoffer = trade.state === 'locked' ? reofferState(input, 0) : null
  const agreement = trade.agreement
  const delivery = deliveryOf(record, trade)
  return {
    state: trade.state,
    reason: trade.reason,
    lockApproved: record.lockApproved,
    conflict: trade.conflict,
    restored: record.restored,
    restoring: input.restoring,
    placeKind: record.place.kind,
    leaving: record.leaving,
    signedPayout: Boolean(record.signedPayout),
    paid: record.place.kind === 'settled' ? record.place.allocation : null,
    proposals: trade.proposals,
    refund: agreement ? trade.profile.refund(agreement) : null,
    release: agreement ? trade.profile.release(agreement) : null,
    autoRefund: refunded ? refunded.approved ? 'approved' : 'waiting' : null,
    reoffer: { asked: Boolean(reoffer?.pending), agreed: Boolean(reoffer?.agreed) },
    topUpReady: open.some((item) => topUpOf(item) > 0 && (item.approved || item.from === 'buyer') && sellerSignedTopUp(input, item)),
    handOver: handOverOf(trade),
    hasPlace: delivery.details.length > 0,
    sent: Boolean(delivery.handoff),
    arrived: Boolean(delivery.arrived),
  }
}

export function termsLabels(role: Role): TermsLabels {
  const counterpart = otherRole(role)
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

/** Role-aware copy for every v0.3 trade surface. */
export function viewerCopy(role: Role, state: ViewerState): ViewerCopy {
  const stage = stageOf(role, state)
  return { stage, status: stage.headline, terms: termsLabels(role) }
}

export function listingDepositDiffWords(role: Role, side: Role, offered: number, listed: number): string {
  const label = side === role ? 'Your deposit' : `The ${side} deposit`
  return `${label} is ${offered} sats. The listing asks ${listed} sats.`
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
