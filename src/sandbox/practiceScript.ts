import { MAX_TRADE_TIMEOUT_SEC } from '../protocol/constants'
import { applyLocalAction, offerBodyFor } from '../protocol/tradeRuntime'
import { jumpClockToRemaining, liveNow, remainingSeconds } from '../lib/timers'
import { otherRole } from '../lib/tradeGuide'
import type { Role, StoredTrade } from '../types'
import { practiceScenarioFor } from './samples'

export type PracticeScriptAction =
  | { kind: 'event'; role: Role; type: Parameters<typeof applyLocalAction>[3]; body?: Record<string, unknown> }
  | { kind: 'clock'; remaining: number }
  | { kind: 'timeout' }

const ADDRESS_ONE = '100 Market Street, San Francisco'
const ADDRESS_TWO = '200 Valencia Street, San Francisco'
export const LAST_MINUTE_REMAINING_SEC = 90

function halfSplit(stored: StoredTrade): { buyerSats: number; sellerSats: number } {
  const total = stored.trade.payoff.totalLocked
  const buyerSats = Math.floor(total / 2)
  return { buyerSats, sellerSats: total - buyerSats }
}

function needsLock(stored: StoredTrade, role: Role): boolean {
  if (stored.trade.stage !== 'accepted' && stored.trade.stage !== 'boarding' && stored.trade.stage !== 'boarded') {
    return false
  }
  return role === 'buyer' ? !stored.trade.buyerBoarded : !stored.trade.sellerBoarded
}

function lockAction(stored: StoredTrade, role: Role): PracticeScriptAction {
  return {
    kind: 'event',
    role,
    type: 'trade.fund_psbt',
    body: {
      role,
      sats: role === 'buyer' ? stored.trade.payoff.buyerLock : stored.trade.payoff.sellerBond,
    },
  }
}

function cooperativeSeller(stored: StoredTrade, actor: Role): PracticeScriptAction | null {
  const trade = stored.trade
  if (actor !== 'seller') return null
  if (trade.stage === 'offered') {
    return {
      kind: 'event',
      role: 'seller',
      type: 'trade.accept',
      body: { sellerArkPk: stored.actors.sellerArkPk, sellerLud16: trade.sellerLud16 },
    }
  }
  if (needsLock(stored, 'seller')) return lockAction(stored, 'seller')
  return null
}

function cooperativeBuyerStart(stored: StoredTrade, actor: Role): PracticeScriptAction | null {
  if (actor !== 'buyer') return null
  if (stored.trade.stage === 'idle') {
    return { kind: 'event', role: 'buyer', type: 'trade.offer', body: offerBodyFor(stored, null) }
  }
  if (needsLock(stored, 'buyer')) return lockAction(stored, 'buyer')
  return null
}

/** Gavin agrees to a refund, and to up to 10% off. He turns down a lowball, as a real person would. */
function gavinAnswer(stored: StoredTrade, actor: Role): PracticeScriptAction | null {
  const { cancelRequest, splitRequest, payoff, listing } = stored.trade
  if (cancelRequest && cancelRequest.from !== actor) return { kind: 'event', role: actor, type: 'trade.cancel_approve' }
  if (splitRequest && splitRequest.from !== actor) {
    const gavinGives = actor === 'seller' ? payoff.happy.seller - splitRequest.sellerSats : payoff.happy.buyer - splitRequest.buyerSats
    return { kind: 'event', role: actor, type: gavinGives <= listing.priceSats / 10 ? 'trade.split_accept' : 'trade.split_decline' }
  }
  return null
}

export function nextPracticeAction(stored: StoredTrade, viewedRole: Role): PracticeScriptAction | null {
  if (!stored.demo) return null
  const scenario = practiceScenarioFor(stored.trade.listing)
  if (!scenario) return null
  const actor = otherRole(viewedRole)
  const trade = stored.trade
  if (scenario.id === 'gavin') {
    const answer = gavinAnswer(stored, actor)
    if (answer) return answer
  }
  if (trade.cancelRequest || trade.splitRequest) return null

  if (trade.stage === 'boarded' && trade.buyerBoarded && trade.sellerBoarded) {
    const timeoutAt =
      (trade.acceptedAt ?? 0) + Math.min(trade.listing.timeoutSec, MAX_TRADE_TIMEOUT_SEC)
    if (!trade.acceptedAt) return null
    return { kind: 'event', role: actor, type: 'trade.fund_finalize', body: { timeoutAt } }
  }

  const start = cooperativeBuyerStart(stored, actor) ?? cooperativeSeller(stored, actor)
  if (start) return start

  if (scenario.id === 'ghost') return null

  if (scenario.id === 'reliable' || scenario.id === 'gavin') {
    if (actor === 'seller' && (trade.stage === 'locked' || trade.stage === 'rolled') && trade.deliveryReady && !trade.shipped) {
      return {
        kind: 'event',
        role: 'seller',
        type: 'trade.fulfill',
        body: { mode: trade.deliveryMode ?? 'meetup', details: trade.deliveryDetails || 'Handoff confirmed' },
      }
    }
    if (actor === 'buyer' && trade.stage === 'locked' && !trade.deliveryReady) {
      return {
        kind: 'event',
        role: 'buyer',
        type: 'trade.delivery_info',
        body: { mode: 'meetup', details: 'Mission cafe, Saturday afternoon' },
      }
    }
    if (actor === 'buyer' && (trade.stage === 'handoff' || trade.shipped)) {
      return { kind: 'event', role: 'buyer', type: 'trade.release' }
    }
    return null
  }

  if (scenario.id === 'address-changer') {
    if (actor === 'buyer' && (trade.stage === 'handoff' || trade.shipped)) {
      return { kind: 'event', role: 'buyer', type: 'trade.release' }
    }
    if (actor === 'buyer' && (trade.stage === 'locked' || trade.stage === 'rolled') && !trade.shipped) {
      const history = trade.deliveryHistory ?? []
      if (history.length === 0) {
        return {
          kind: 'event',
          role: 'buyer',
          type: 'trade.delivery_info',
          body: { mode: 'ship', details: ADDRESS_ONE },
        }
      }
      if (history.length === 1) {
        return {
          kind: 'event',
          role: 'buyer',
          type: 'trade.delivery_info',
          body: { mode: 'ship', details: ADDRESS_TWO },
        }
      }
    }
    return null
  }

  if (scenario.id === 'last-minute') {
    const remaining = remainingSeconds(trade)
    if ((trade.stage === 'locked' || trade.stage === 'rolled') && remaining !== null && remaining > LAST_MINUTE_REMAINING_SEC) {
      return { kind: 'clock', remaining: LAST_MINUTE_REMAINING_SEC }
    }
    if (
      actor === 'seller' &&
      (trade.stage === 'locked' || trade.stage === 'rolled') &&
      trade.deliveryReady &&
      !trade.shipped &&
      remaining !== null &&
      remaining <= LAST_MINUTE_REMAINING_SEC
    ) {
      return {
        kind: 'event',
        role: 'seller',
        type: 'trade.fulfill',
        body: { mode: trade.deliveryMode ?? 'ship', details: 'Packed at the last minute' },
      }
    }
    if (actor === 'buyer' && trade.stage === 'locked' && !trade.deliveryReady) {
      return {
        kind: 'event',
        role: 'buyer',
        type: 'trade.delivery_info',
        body: { mode: 'ship', details: 'Rua Augusta 12, Lisbon' },
      }
    }
    if (actor === 'buyer' && (trade.stage === 'handoff' || trade.shipped)) {
      return { kind: 'event', role: 'buyer', type: 'trade.release' }
    }
    return null
  }

  if (scenario.id === 'refund-50') {
    if (
      actor === 'seller' &&
      (trade.stage === 'locked' || trade.stage === 'handoff' || trade.stage === 'rolled') &&
      !trade.splitRequest
    ) {
      const split = halfSplit(stored)
      return {
        kind: 'event',
        role: 'seller',
        type: 'trade.split_propose',
        body: split,
      }
    }
    if (actor === 'buyer' && trade.stage === 'locked' && !trade.deliveryReady) {
      return {
        kind: 'event',
        role: 'buyer',
        type: 'trade.delivery_info',
        body: { mode: 'meetup', details: 'Mitte plaza, Sunday noon' },
      }
    }
    return null
  }

  return null
}

export function applyPracticeAction(stored: StoredTrade, action: PracticeScriptAction): StoredTrade {
  if (action.kind === 'clock') {
    return {
      ...stored,
      trade: jumpClockToRemaining(stored.trade, action.remaining),
    }
  }
  if (action.kind === 'timeout') {
    if (stored.trade.timeoutAt && liveNow(stored.trade) < stored.trade.timeoutAt) return stored
    return {
      ...stored,
      trade: {
        ...stored.trade,
        stage: 'forfeit',
        payouts: { donation: stored.trade.listing.forfeit },
        log: [...stored.trade.log, 'Timeout elapsed. Locked sats follow the forfeit beneficiary.'],
      },
    }
  }
  let next = applyLocalAction(stored, null, action.role, action.type, action.body ?? {}).stored
  if (next.trade.buyerBoarded && next.trade.sellerBoarded && next.trade.stage === 'boarded') {
    const timeoutAt =
      (next.trade.acceptedAt ?? 0) + Math.min(next.trade.listing.timeoutSec, MAX_TRADE_TIMEOUT_SEC)
    if (next.trade.acceptedAt) {
      next = applyLocalAction(next, null, action.role, 'trade.fund_finalize', { timeoutAt }).stored
    }
  }
  return next
}

export function runPracticeScript(stored: StoredTrade, viewedRole: Role, limit = 8): StoredTrade {
  let next = stored
  for (let i = 0; i < limit; i += 1) {
    const action = nextPracticeAction(next, viewedRole)
    if (!action) break
    next = applyPracticeAction(next, action)
  }
  return next
}

export const PRACTICE_ADDRESS_ONE = ADDRESS_ONE
export const PRACTICE_ADDRESS_TWO = ADDRESS_TWO
