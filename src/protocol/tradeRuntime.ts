import { getEventHash } from 'nostr-tools/pure'
import { LEGACY_MAX_TIMEOUT_SEC, MAX_TRADE_TIMEOUT_SEC, RUMOR_KIND } from './constants'
import {
  computeTermsHash,
  termsFromListing,
  type TradeEnvelope,
  type TradeEventType,
} from './tradeEnvelope'
import {
  buildEnvelope,
  contiguousPeerSeq,
  lowestMissingPeerSeq,
  createReducedTrade,
  controlEventSeq,
  nextAuthorSeq,
  CONTROL_OUT_OF_BAND,
  nextLamport,
  offerBody,
  previousRumorId,
  reduceTradeEvent,
  reduceTradeEvents,
  settleSkippedHolds,
  tradeStateHash,
  trimDisplayName,
  verifyTradeEvent,
  viewTradeState,
  type ReducedTrade,
  type VerifiedTradeEvent,
} from './tradeReducer'
import { isTradeFinished } from '../lib/tradeGuide'
import { listingPublisherRole } from '../lib/btcOffers'
import { roleForStoredTrade } from './tradeSync'
import { isTradeControlType } from './tradeSyncPolicy'
import type { Listing, OfferMethod, OfferTerms, Role, Session, StoredTrade } from '../types'

export function localRumorId(authorTradePubkey: string, envelope: TradeEnvelope, createdAt: number): string {
  return getEventHash({
    kind: RUMOR_KIND,
    created_at: createdAt,
    tags: [
      ['t', 'bfire'],
      ['trade', envelope.tradeId],
    ],
    content: JSON.stringify(envelope),
    pubkey: authorTradePubkey,
  })
}

export function reducedFromStored(stored: StoredTrade): ReducedTrade {
  const events = (stored.events ?? [])
    .map((item) =>
      verifyTradeEvent({
        rumorId: item.rumorId,
        authorTradePubkey: item.authorTradePubkey,
        createdAt: item.createdAt,
        payload: item.envelope,
      }),
    )
    .filter((item): item is VerifiedTradeEvent => Boolean(item))
  const buffered = [...(stored.bufferedEvents ?? [])].sort(
    (a, b) =>
      a.envelope.seq - b.envelope.seq ||
      a.envelope.lamport - b.envelope.lamport ||
      a.createdAt - b.createdAt ||
      a.rumorId.localeCompare(b.rumorId),
  )
  const known = [
    ...events,
    ...buffered
      .map((item) =>
        verifyTradeEvent({
          rumorId: item.rumorId,
          authorTradePubkey: item.authorTradePubkey,
          createdAt: item.createdAt,
          payload: item.envelope,
        }),
      )
      .filter((item): item is VerifiedTradeEvent => Boolean(item)),
  ]
  let reduced = events.length
    ? reduceTradeEvents(events, stored.trade.listing, stored.id, known)
    : createReducedTrade(stored.id, stored.trade.listing)
  // Buffered events are persisted in arrival/storage order, which can be newest-first.
  // Replay them in author sequence order so a later event (e.g. trade.chat) cannot be
  // applied ahead of an earlier buffered state event and make it look like a duplicate.
  for (const item of buffered) {
    const verified = verifyTradeEvent({
      rumorId: item.rumorId,
      authorTradePubkey: item.authorTradePubkey,
      createdAt: item.createdAt,
      payload: item.envelope,
    })
    if (!verified) continue
    const result = reduceTradeEvent(reduced, verified, stored.trade.listing)
    if (result.state) reduced = result.state
  }
  return settleSkippedHolds(reduced, stored)
}

function eventRecord(event: VerifiedTradeEvent) {
  return {
    rumorId: event.rumorId,
    authorTradePubkey: event.authorTradePubkey,
    createdAt: event.createdAt,
    envelope: event.envelope,
  }
}

export function storedFromReduced(
  stored: StoredTrade,
  reduced: ReducedTrade,
  session?: Session | null,
): StoredTrade {
  let trade = viewTradeState(reduced, stored.trade, stored.demo || stored.trade.sandbox)
  if (isTradeFinished(stored.trade) && !isTradeFinished(trade)) {
    trade = {
      ...trade,
      stage: stored.trade.stage,
      log: stored.trade.log.length ? stored.trade.log : trade.log,
      payouts: stored.trade.payouts,
    }
  }
  const local =
    session?.tradePubkey ||
    (stored.userRole === 'seller'
      ? reduced.sellerTradePubkey || stored.sellerTradePubkey || stored.actors.sellerTradePubkey || ''
      : reduced.buyerTradePubkey || stored.buyerTradePubkey || stored.actors.buyerTradePubkey || '')
  const peer =
    local && local === (reduced.buyerTradePubkey || stored.buyerTradePubkey)
      ? reduced.sellerTradePubkey || stored.sellerTradePubkey || ''
      : reduced.buyerTradePubkey || stored.buyerTradePubkey || ''
  const next: StoredTrade = {
    ...stored,
    trade,
    events: reduced.applied.map(eventRecord),
    bufferedEvents: reduced.buffered.map(eventRecord),
    buyerTradePubkey: reduced.buyerTradePubkey,
    sellerTradePubkey: reduced.sellerTradePubkey,
    lamport: reduced.lamport,
    skippedSeqAtByAuthor: { ...(reduced.skippedSeqAtByAuthor ?? {}) },
    skippedSeqHoldReleasedByAuthor: { ...(reduced.skippedSeqHoldReleasedByAuthor ?? {}) },
    lastSentSeq: local ? (reduced.lastSeqByAuthor[local] ?? stored.lastSentSeq ?? 0) : stored.lastSentSeq,
    lastAckSeq: local ? (reduced.ackSeqByAuthor[local] ?? stored.lastAckSeq ?? 0) : stored.lastAckSeq,
    peerAckSeq: peer ? (reduced.ackSeqByAuthor[peer] ?? 0) : (stored.peerAckSeq ?? 0),
    actors: {
      ...stored.actors,
      buyerTradePubkey: reduced.buyerTradePubkey || distinctBuyerTradeKey(stored),
      sellerTradePubkey: reduced.sellerTradePubkey || stored.actors.sellerTradePubkey,
      buyerPubkey: reduced.buyerPubkey || stored.actors.buyerPubkey,
      sellerPubkey: reduced.sellerPubkey || stored.actors.sellerPubkey,
      buyerArkPk: reduced.buyerArkPk || stored.actors.buyerArkPk,
      sellerArkPk: reduced.sellerArkPk || stored.actors.sellerArkPk,
    },
  }
  next.userRole = stored.demo ? stored.userRole : roleForStoredTrade(next, session ?? null)
  return next
}

export function authorTradeKey(stored: StoredTrade, session: Session | null, role: Role): string {
  if (!stored.demo && session?.tradePubkey) return session.tradePubkey
  if (role === 'buyer') return stored.actors.buyerTradePubkey || stored.buyerTradePubkey || stored.trade.buyerTradePubkey || ''
  return stored.actors.sellerTradePubkey || stored.sellerTradePubkey || stored.trade.sellerTradePubkey || ''
}

type StoredTradeEvent = NonNullable<StoredTrade['events']>[number]

function storedTradeEvents(stored: StoredTrade): StoredTradeEvent[] {
  return [...(stored.events ?? []), ...(stored.bufferedEvents ?? [])]
}

/** Seller trade key, which is always known (the listing publisher's trade key on sell listings). */
export function sellerTradeKey(stored: StoredTrade): string {
  return (
    stored.sellerTradePubkey ||
    stored.actors.sellerTradePubkey ||
    stored.trade.sellerTradePubkey ||
    (stored.trade.listing && listingPublisherRole(stored.trade.listing) === 'seller'
      ? stored.trade.listing.tradePubkey
      : '') ||
    ''
  )
}

/**
 * Buyer trade key. Before the buyer's trade.offer is applied the reduced trade does not know it,
 * and older builds filled actors.buyerTradePubkey with the seller's own trade key. Never return
 * the seller's key: fall back to the buffered/stored offer (its author or body) or any event
 * authored by someone other than the seller.
 */
export function buyerTradeKey(stored: StoredTrade): string {
  const seller = sellerTradeKey(stored)
  const candidates = [stored.buyerTradePubkey, stored.actors.buyerTradePubkey, stored.trade.buyerTradePubkey]
  for (const candidate of candidates) {
    if (candidate && candidate !== seller) return candidate
  }
  const events = storedTradeEvents(stored)
  const offer = events.find((event) => event.envelope.type === 'trade.offer')
  if (offer) {
    const bodyKey = offer.envelope.body?.buyerTradePubkey
    if (typeof bodyKey === 'string' && bodyKey && bodyKey.toLowerCase() !== seller) return bodyKey.toLowerCase()
    if (offer.authorTradePubkey && offer.authorTradePubkey !== seller) return offer.authorTradePubkey
  }
  const other = events.find((event) => event.authorTradePubkey && event.authorTradePubkey !== seller)
  return other?.authorTradePubkey ?? ''
}

function distinctBuyerTradeKey(stored: StoredTrade): string {
  const seller = sellerTradeKey(stored)
  const candidate = stored.actors.buyerTradePubkey || ''
  return candidate && candidate !== seller ? candidate : ''
}

export function peerTradeKey(stored: StoredTrade, role: Role): string {
  if (role === 'buyer') {
    const seller = sellerTradeKey(stored)
    const buyer = buyerTradeKey(stored)
    return seller && seller !== buyer ? seller : ''
  }
  return buyerTradeKey(stored)
}

export function currentTermsHash(stored: StoredTrade): string {
  return stored.trade.termsHash || computeTermsHash(termsFromListing(stored.trade.listing, 0))
}

export function canonicalAcceptedAt(stored: StoredTrade): number | null {
  if (typeof stored.trade.acceptedAt === 'number' && stored.trade.acceptedAt > 0) return stored.trade.acceptedAt
  const accept = (stored.events ?? []).find((event) => event.envelope.type === 'trade.accept')
  const fromBody = accept?.envelope.body.acceptedAt
  if (typeof fromBody === 'number' && Number.isInteger(fromBody) && fromBody > 0) return fromBody
  return accept?.createdAt ?? null
}

export function agreedTradeTimeoutAt(stored: StoredTrade): number | null {
  const acceptedAt = canonicalAcceptedAt(stored)
  if (!acceptedAt) return null
  const { timeoutSec } = stored.trade.listing
  const legacy = acceptedAt + LEGACY_MAX_TIMEOUT_SEC
  // An escrow that is already locked keeps the deadline in its address.
  if (timeoutSec > LEGACY_MAX_TIMEOUT_SEC && stored.trade.timeoutAt === legacy) return legacy
  return acceptedAt + Math.min(timeoutSec, MAX_TRADE_TIMEOUT_SEC)
}

export function makeLocalEvent(
  stored: StoredTrade,
  session: Session | null,
  role: Role,
  type: TradeEventType,
  body: Record<string, unknown> = {},
  createdAt = Math.floor(Date.now() / 1000),
): VerifiedTradeEvent {
  const reduced = reducedFromStored(stored)
  const author = authorTradeKey(stored, session, role)
  const peer = peerTradeKey(stored, role)
  const control = isTradeControlType(type)
  const payload =
    type === 'trade.accept' && (typeof body.acceptedAt !== 'number' || !Number.isInteger(body.acceptedAt) || body.acceptedAt <= 0)
      ? { ...body, acceptedAt: createdAt }
      : control
        ? { ...body, [CONTROL_OUT_OF_BAND]: true }
        : body
  const envelope = buildEnvelope({
    type,
    tradeId: stored.id,
    // Control events do not consume state seq numbers, so a dropped resync/ack can never leave
    // an unfillable gap in front of the author's later state events.
    seq: control ? controlEventSeq() : nextAuthorSeq(reduced, author),
    lamport: nextLamport(reduced),
    prev: previousRumorId(reduced, author),
    ackSeq: contiguousPeerSeq(reduced, peer),
    termsHash: currentTermsHash(stored) || computeTermsHash(termsFromListing(stored.trade.listing, 0)),
    body: payload,
  })
  return {
    rumorId: localRumorId(author, envelope, createdAt),
    authorTradePubkey: author,
    createdAt,
    envelope,
  }
}

export function applyVerifiedEvent(stored: StoredTrade, event: VerifiedTradeEvent, session?: Session | null): {
  stored: StoredTrade
  applied: boolean
  duplicate: boolean
  buffered: boolean
  ignored: boolean
  needsResync: boolean
  reason?: string
} {
  const reduced = reducedFromStored(stored)
  const result = reduceTradeEvent(
    reduced.applied.length || reduced.buffered.length ? reduced : null,
    event,
    stored.trade.listing,
  )
  if (!result.state) {
    return {
      stored,
      applied: false,
      duplicate: result.duplicate,
      buffered: result.buffered,
      ignored: result.ignored,
      needsResync: result.needsResync,
      reason: result.reason,
    }
  }
  return {
    stored: storedFromReduced(stored, result.state, session),
    applied: result.applied,
    duplicate: result.duplicate,
    buffered: result.buffered,
    ignored: result.ignored,
    needsResync: result.needsResync,
    reason: result.reason,
  }
}

export function applyLocalAction(
  stored: StoredTrade,
  session: Session | null,
  role: Role,
  type: TradeEventType,
  body: Record<string, unknown> = {},
): { stored: StoredTrade; event: VerifiedTradeEvent; applied: boolean; reason?: string } {
  const event = makeLocalEvent(stored, session, role, type, body)
  const applied = applyVerifiedEvent(stored, event, session)
  return { stored: applied.stored, event, applied: applied.applied, reason: applied.reason }
}

export function createOfferTrade(options: {
  listing: Listing
  tradeId: string
  session: Session | null
  demo: boolean
  userRole: Role
  actors: StoredTrade['actors']
  buyerLud16: string
  sellerLud16: string
  buyerDisplayName?: string
  sellerDisplayName?: string
}): StoredTrade {
  const now = Math.floor(Date.now() / 1000)
  // Only the buyer may fall back to the local session trade key; a seller bootstrapping a trade
  // from an incoming offer must leave the buyer key unknown rather than alias its own key.
  const buyerTrade =
    options.actors.buyerTradePubkey || (options.userRole === 'buyer' ? options.session?.tradePubkey || '' : '')
  const sellerTrade = options.actors.sellerTradePubkey || options.listing.tradePubkey || ''
  const stored: StoredTrade = {
    id: options.tradeId,
    demo: options.demo,
    userRole: options.userRole,
    updatedAt: now,
    events: [],
    buyerTradePubkey: buyerTrade,
    sellerTradePubkey: sellerTrade,
    actors: {
      ...options.actors,
      buyerTradePubkey: buyerTrade,
      sellerTradePubkey: sellerTrade,
    },
    trade: {
      tradeId: options.tradeId,
      listing: options.listing,
      stage: 'idle',
      sandbox: options.demo,
      buyerLud16: options.buyerLud16,
      sellerLud16: options.sellerLud16,
      buyerDisplayName: trimDisplayName(options.buyerDisplayName),
      sellerDisplayName: trimDisplayName(options.sellerDisplayName),
      buyerArkPk: options.actors.buyerArkPk,
      sellerArkPk: options.actors.sellerArkPk,
      buyerBoarded: false,
      sellerBoarded: false,
      flakeDeadline: null,
      timeoutAt: null,
      handoffMode: 'meetup',
      handoffDetails: `${options.listing.location} public meetup`,
      deliveryMode: 'meetup',
      deliveryDetails: '',
      deliveryReady: false,
      deliveryHistory: [],
      partialDelta: 0,
      escrow: null,
      payoff: viewTradeState(createReducedTrade(options.tradeId, options.listing), null, options.demo).payoff,
      handshake: [],
      log: [],
      invoices: {},
      payouts: {},
      clock: now,
      clockAt: now,
      detailsReady: false,
      shipped: false,
      chat: [],
      cancelRequest: null,
      partialRequest: null,
      splitRequest: null,
      buyerTradePubkey: buyerTrade,
      sellerTradePubkey: sellerTrade,
      termsHash: computeTermsHash(termsFromListing(options.listing, 0)),
    },
  }
  return stored
}

export function offerBodyFor(
  stored: StoredTrade,
  session: Session | null,
  offer: {
    terms?: OfferTerms | null
    method?: OfferMethod | null
    shippingZone?: string
    buyerDisplayName?: string
    sellerDisplayName?: string
  } = {},
): Record<string, unknown> {
  return offerBody({
    ...offer,
    listing: stored.trade.listing,
    buyerPubkey: stored.actors.buyerPubkey || session?.pubkey || '',
    sellerPubkey: stored.actors.sellerPubkey || stored.trade.listing.pubkey,
    buyerTradePubkey: stored.buyerTradePubkey || stored.actors.buyerTradePubkey || session?.tradePubkey || '',
    sellerTradePubkey: stored.sellerTradePubkey || stored.actors.sellerTradePubkey || stored.trade.listing.tradePubkey || '',
    buyerArkPk: stored.actors.buyerArkPk || session?.arkPubkey || '',
    buyerLud16: stored.trade.buyerLud16,
    sellerLud16: stored.trade.sellerLud16,
    buyerDisplayName: offer.buyerDisplayName ?? stored.trade.buyerDisplayName,
    sellerDisplayName: offer.sellerDisplayName ?? stored.trade.sellerDisplayName,
  })
}

export function peerAckedSeq(stored: StoredTrade, authorTradePubkey: string): number {
  const reduced = reducedFromStored(stored)
  const peer = authorTradePubkey === reduced.buyerTradePubkey ? reduced.sellerTradePubkey : reduced.buyerTradePubkey
  return reduced.ackSeqByAuthor[peer] ?? 0
}

/** Local state events from the reduced log, plus any stored envelopes the reducer did not keep. */
export function localOutgoingEvents(stored: StoredTrade, authorTradePubkey: string): VerifiedTradeEvent[] {
  const reduced = reducedFromStored(stored)
  const byId = new Map<string, VerifiedTradeEvent>()
  for (const event of reduced.applied) {
    if (event.authorTradePubkey !== authorTradePubkey) continue
    if (isTradeControlType(event.envelope.type)) continue
    byId.set(event.rumorId, event)
  }
  for (const item of stored.events ?? []) {
    if (item.authorTradePubkey !== authorTradePubkey) continue
    if (isTradeControlType(item.envelope.type)) continue
    if (byId.has(item.rumorId)) continue
    const verified = verifyTradeEvent({
      rumorId: item.rumorId,
      authorTradePubkey: item.authorTradePubkey,
      createdAt: item.createdAt,
      payload: item.envelope,
    })
    if (verified) byId.set(verified.rumorId, verified)
  }
  return [...byId.values()].sort(
    (a, b) => a.envelope.seq - b.envelope.seq || a.createdAt - b.createdAt || a.rumorId.localeCompare(b.rumorId),
  )
}

export function pendingResend(stored: StoredTrade, authorTradePubkey: string): VerifiedTradeEvent[] {
  const ack = peerAckedSeq(stored, authorTradePubkey)
  return localOutgoingEvents(stored, authorTradePubkey).filter((event) => event.envelope.seq > ack)
}

export function stampPeerAck(stored: StoredTrade, localTradePubkey?: string): StoredTrade {
  if (stored.demo || stored.trade?.sandbox) return stored
  try {
    const reduced = reducedFromStored(stored)
    const local =
      localTradePubkey ||
      (stored.userRole === 'seller'
        ? reduced.sellerTradePubkey || stored.sellerTradePubkey || stored.actors.sellerTradePubkey || ''
        : reduced.buyerTradePubkey || stored.buyerTradePubkey || stored.actors.buyerTradePubkey || '')
    if (!local) return stored
    const peer =
      local === (reduced.buyerTradePubkey || stored.buyerTradePubkey)
        ? reduced.sellerTradePubkey || stored.sellerTradePubkey || ''
        : reduced.buyerTradePubkey || stored.buyerTradePubkey || ''
    return {
      ...stored,
      lastSentSeq: reduced.lastSeqByAuthor[local] ?? stored.lastSentSeq ?? 0,
      lastAckSeq: reduced.ackSeqByAuthor[local] ?? stored.lastAckSeq ?? 0,
      peerAckSeq: peer ? (reduced.ackSeqByAuthor[peer] ?? 0) : (stored.peerAckSeq ?? 0),
    }
  } catch {
    return stored
  }
}

export function latestUnackedOutgoing(
  stored: StoredTrade,
  authorTradePubkey: string,
): VerifiedTradeEvent | null {
  const pending = pendingResend(stored, authorTradePubkey)
  return pending.at(-1) ?? null
}

export function resyncMissingFrom(stored: StoredTrade, peerTradePubkey: string): number {
  const reduced = reducedFromStored(stored)
  return lowestMissingPeerSeq(reduced, peerTradePubkey)
}

export function eventsForResync(
  stored: StoredTrade,
  authorTradePubkey: string,
  missingFrom = 1,
): VerifiedTradeEvent[] {
  const reduced = reducedFromStored(stored)
  const from = Number.isInteger(missingFrom) && missingFrom > 0 ? missingFrom : 1
  return reduced.applied
    .filter((event) => event.authorTradePubkey === authorTradePubkey && event.envelope.seq >= from)
    .sort((a, b) => a.envelope.seq - b.envelope.seq || a.createdAt - b.createdAt || a.rumorId.localeCompare(b.rumorId))
}

export function missingFromResyncBody(body: Record<string, unknown> | undefined): number {
  const value = body?.missingFrom
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 1
}

export function hashStoredTrade(stored: StoredTrade): string {
  return tradeStateHash(reducedFromStored(stored))
}

/**
 * Re-reduce a stored trade on load so trades stuck behind a sequence gap left by legacy
 * control events (trade.resync / trade.ack), such as a pre-offer gap or a seller's
 * trade.accept buffered behind its earlier resyncs, or carrying a self-aliased buyer
 * trade key, heal without waiting for new events.
 */
export function healStoredTrade(stored: StoredTrade): StoredTrade {
  if (stored.demo || stored.trade?.sandbox) return stored
  // Only touch trades that are actually stuck behind buffered events or carry a self-aliased buyer key.
  const seller = sellerTradeKey(stored)
  const aliased = Boolean(seller) && [stored.buyerTradePubkey, stored.actors?.buyerTradePubkey, stored.trade?.buyerTradePubkey].some((key) => key === seller)
  if (!(stored.bufferedEvents?.length ?? 0) && !aliased) return stored
  try {
    const reduced = reducedFromStored(stored)
    const next = storedFromReduced(stored, reduced)
    const seller = sellerTradeKey(next)
    if (next.actors.buyerTradePubkey && next.actors.buyerTradePubkey === seller && !reduced.buyerTradePubkey) {
      next.actors = { ...next.actors, buyerTradePubkey: buyerTradeKey(next) }
    }
    return next
  } catch {
    return stored
  }
}
