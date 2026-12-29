import type { TradeEnvelope, TradeEventType } from './tradeEnvelope'
import type { VerifiedTradeEvent } from './tradeReducer'
import type { StoredTrade } from '../types'

export const TRADE_RESEND_COOLDOWN_MS = 15_000
export const TRADE_RESEND_MAX_ATTEMPTS = 3
export const TRADE_ACK_DEBOUNCE_MS = 300
export const TRADE_RESYNC_COOLDOWN_MS = 15_000

const CONTROL_TYPES = new Set<TradeEventType>(['trade.ack', 'trade.resync'])

export function isTradeControlType(type: TradeEventType | string): boolean {
  return CONTROL_TYPES.has(type as TradeEventType)
}

export function tradeHasFundFinalize(stored: StoredTrade): boolean {
  return (stored.events ?? []).some((event) => event.envelope.type === 'trade.fund_finalize')
}

function liveEscrowCoinsPresent(stored: StoredTrade): boolean {
  return (stored.events ?? []).some(
    (event) => event.envelope.type === 'trade.fund_psbt' && Array.isArray(event.envelope.body.coins) && event.envelope.body.coins.length > 0,
  )
}

export function shouldSynthesizeFundFinalize(stored: StoredTrade): boolean {
  return (
    !stored.demo &&
    !stored.trade.sandbox &&
    stored.trade.buyerBoarded &&
    stored.trade.sellerBoarded &&
    stored.trade.stage === 'boarded' &&
    !tradeHasFundFinalize(stored) &&
    !liveEscrowCoinsPresent(stored)
  )
}

interface PublishRecord {
  firstSentAt: number
  lastSentAt: number
  resendCount: number
}

export interface IncomingTradeSyncDecision {
  incoming: boolean
  duplicate: boolean
  ack: boolean
  resync: boolean
  respondToResync: boolean
}

export interface TradeSyncPolicy {
  now: () => number
  markPublished: (rumorId: string) => void
  /** Claim a rumor for publishing. False when it is already being published or should not be sent. */
  beginSend: (rumorId: string, delivered?: boolean) => boolean
  /** Release a claim taken with beginSend (call after the publish settles, success or failure). */
  endSend: (rumorId: string) => void
  /** Whether a resync reply may re-wrap this local event now (not in flight, and not sent within the resend cooldown). */
  shouldReplay: (rumorId: string) => boolean
  /** Claim a rumor for a resync reply re-wrap. False when in flight or replayed/sent within the cooldown. */
  beginReplay: (rumorId: string) => boolean
  /** Unacked state events keep retrying until the peer acks. Cooldown only, no attempt cap. */
  shouldRepublishUnacked: (rumorId: string) => boolean
  beginRepublish: (rumorId: string) => boolean
  wasPublished: (rumorId: string) => boolean
  canResend: (rumorId: string) => boolean
  shouldSend: (rumorId: string) => boolean
  needsRelayDelivery: (rumorId: string, delivered: boolean) => boolean
  selectSends: (events: VerifiedTradeEvent[]) => VerifiedTradeEvent[]
  noteAckNeeded: (tradeId: string, peerSeq: number) => void
  takeAckSeq: (tradeId: string) => number | null
  pendingAckTradeIds: () => string[]
  shouldEmitResync: (tradeId: string) => boolean
  markResync: (tradeId: string) => void
  shouldRespondToResync: (tradeId: string) => boolean
  markResyncResponse: (tradeId: string) => void
}

export function resendCooldownMs(resendCount: number): number {
  return TRADE_RESEND_COOLDOWN_MS * 2 ** Math.max(0, resendCount)
}

export function createTradeSyncPolicy(now: () => number = () => Date.now()): TradeSyncPolicy {
  const publishes = new Map<string, PublishRecord>()
  const pendingAcks = new Map<string, number>()
  const lastResyncAt = new Map<string, number>()
  const lastResyncResponseAt = new Map<string, number>()
  // Publishes are slow (seconds) while relays answer. Without an in-flight claim, every
  // concurrent upsert / resync reply passed shouldSend before the first publish was recorded,
  // and re-wrapped the same rumor over and over (relay rate limits, sequence gaps, resync loops).
  const inFlight = new Set<string>()

  function recordFor(rumorId: string): PublishRecord | undefined {
    return publishes.get(rumorId)
  }

  return {
    now,
    markPublished(rumorId: string) {
      const at = now()
      const existing = publishes.get(rumorId)
      if (!existing) {
        publishes.set(rumorId, { firstSentAt: at, lastSentAt: at, resendCount: 0 })
        return
      }
      publishes.set(rumorId, {
        ...existing,
        lastSentAt: at,
        resendCount: existing.resendCount + 1,
      })
    },
    wasPublished(rumorId: string) {
      return publishes.has(rumorId)
    },
    canResend(rumorId: string) {
      const record = recordFor(rumorId)
      if (!record) return false
      if (record.resendCount >= TRADE_RESEND_MAX_ATTEMPTS) return false
      return now() - record.lastSentAt >= resendCooldownMs(record.resendCount)
    },
    shouldSend(rumorId: string) {
      if (inFlight.has(rumorId)) return false
      return !publishes.has(rumorId) || this.canResend(rumorId)
    },
    /** A publish that reached no relay must stay eligible, even after earlier attempts. */
    needsRelayDelivery(rumorId: string, delivered: boolean) {
      if (inFlight.has(rumorId)) return false
      if (!delivered) return true
      return this.shouldSend(rumorId)
    },
    beginSend(rumorId: string, delivered = true) {
      if (inFlight.has(rumorId)) return false
      if (delivered ? !this.shouldSend(rumorId) : false) return false
      inFlight.add(rumorId)
      return true
    },
    endSend(rumorId: string) {
      inFlight.delete(rumorId)
    },
    beginReplay(rumorId: string) {
      if (!this.shouldReplay(rumorId)) return false
      inFlight.add(rumorId)
      return true
    },
    shouldReplay(rumorId: string) {
      if (inFlight.has(rumorId)) return false
      const record = recordFor(rumorId)
      if (!record) return true
      return now() - record.lastSentAt >= TRADE_RESEND_COOLDOWN_MS
    },
    shouldRepublishUnacked(rumorId: string) {
      // Timing is owned by the unacked backoff. Reconnect and trade open may retry immediately.
      return !inFlight.has(rumorId)
    },
    beginRepublish(rumorId: string) {
      if (!this.shouldRepublishUnacked(rumorId)) return false
      inFlight.add(rumorId)
      return true
    },
    selectSends(events: VerifiedTradeEvent[]) {
      return events.filter((event) => !isTradeControlType(event.envelope.type) && this.shouldSend(event.rumorId))
    },
    noteAckNeeded(tradeId: string, peerSeq: number) {
      pendingAcks.set(tradeId, Math.max(pendingAcks.get(tradeId) ?? 0, peerSeq))
    },
    takeAckSeq(tradeId: string) {
      const seq = pendingAcks.get(tradeId)
      if (seq == null) return null
      pendingAcks.delete(tradeId)
      return seq
    },
    pendingAckTradeIds() {
      return [...pendingAcks.keys()]
    },
    shouldEmitResync(tradeId: string) {
      const last = lastResyncAt.get(tradeId)
      return last == null || now() - last >= TRADE_RESYNC_COOLDOWN_MS
    },
    markResync(tradeId: string) {
      lastResyncAt.set(tradeId, now())
    },
    shouldRespondToResync(tradeId: string) {
      const last = lastResyncResponseAt.get(tradeId)
      return last == null || now() - last >= TRADE_RESYNC_COOLDOWN_MS
    },
    markResyncResponse(tradeId: string) {
      lastResyncResponseAt.set(tradeId, now())
    },
  }
}

export function decideIncomingTradeSync(options: {
  stored: StoredTrade
  selfTradePubkey: string
  envelope: TradeEnvelope
  authorTradePubkey: string
  applied: boolean
  duplicate: boolean
  needsResync: boolean
  policy: TradeSyncPolicy
}): IncomingTradeSyncDecision {
  const incoming = options.authorTradePubkey !== options.selfTradePubkey
  if (!incoming) {
    return { incoming, duplicate: options.duplicate, ack: false, resync: false, respondToResync: false }
  }
  if (options.duplicate) {
    // A republished state rumor the peer already applied still needs an ack, or the
    // sender keeps retrying seqs the receiver already has. Control duplicates stay quiet.
    const ack = options.envelope.type !== 'trade.ack' && options.envelope.type !== 'trade.resync'
    return { incoming, duplicate: true, ack, resync: false, respondToResync: false }
  }
  if (options.envelope.type === 'trade.resync') {
    // A resync request must still replay this device's missing events, even if this
    // device also has a sequence gap. Otherwise both sides only ping-pong resyncs
    // and post-lock events such as trade.fulfill never get re-wrapped.
    return {
      incoming,
      duplicate: false,
      ack: false,
      resync: options.needsResync && options.policy.shouldEmitResync(options.stored.id),
      respondToResync: options.policy.shouldRespondToResync(options.stored.id),
    }
  }
  if (options.needsResync) {
    // Ack the highest contiguous seq already applied, and ask for the gap.
    // A receipt is ack-only: answering it with another receipt loops forever
    // when both sides still have an old control-message gap.
    const ack = options.envelope.type !== 'trade.ack'
    return {
      incoming,
      duplicate: false,
      ack,
      resync: options.policy.shouldEmitResync(options.stored.id),
      respondToResync: false,
    }
  }
  if (options.envelope.type === 'trade.ack' || !options.applied) {
    return { incoming, duplicate: false, ack: false, resync: false, respondToResync: false }
  }
  return { incoming, duplicate: false, ack: true, resync: false, respondToResync: false }
}
