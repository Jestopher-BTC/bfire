import { computePayoff, splitPayoutError } from './payoff'
import {
  SHIPPING_AMEND_NOTE_MAX_LEN,
  isAmendReleaseBody,
  sellerTopUpError,
  shippingAmendError,
  shippingExtraError,
} from './payoutAdjust'
import { FLAKE_SEC, MAX_TRADE_TIMEOUT_SEC, OFFER_EXPIRE_SEC, PROTOCOL_VERSION } from './constants'
import {
  canonicalJson,
  computeTermsHash,
  envelopeHasForbiddenClockFields,
  isHexPubkey,
  isTradeEnvelope,
  sha256Hex,
  termsFromListing,
  type TradeEnvelope,
  type TradeEventType,
} from './tradeEnvelope'
import {
  applyOfferTerms,
  offerMethodFromBody,
  offerShippingZoneBody,
  offerTermsBody,
  offerTermsFromBody,
  shippingZoneFromBody,
} from './offerTerms'
import { listingFromTradeSync, listingMetaFromListing, type TradeSyncListingMeta } from './tradeSync'
import { parseCoordinatePair, parseWhat3Words } from '../lib/what3words'
import { parseDeliveryPhotos } from '../lib/deliveryPhoto'
import { agreedHandoffMode } from '../lib/tradeGuide'
import type {
  DeliveryHistoryEntry,
  AgreedReleaseSplit,
  IgnoredProposal,
  Listing,
  OfferMethod,
  OfferTerms,
  ProposalRejection,
  Role,
  SplitRequest,
  TradeChatMessage,
  TradeStage,
  TradeState,
} from '../types'

export const TRADE_CHAT_MAX_LEN = 2000
export const TRADE_DELIVERY_MAX_LEN = 2000
export const TRADE_CANCEL_NOTE_MAX_LEN = 140
export const TRADE_DISPLAY_NAME_MAX_LEN = 80
/** How long a skipped sequence stays requested before ackSeq may advance past it. */
export const SKIPPED_SEQ_HOLD_SEC = 24 * 60 * 60

export function trimDisplayName(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value
    // Strip C0/C1 control characters from peer-supplied display names.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, '')
    .trim()
    .slice(0, TRADE_DISPLAY_NAME_MAX_LEN)
}

export interface VerifiedTradeEvent {
  rumorId: string
  authorTradePubkey: string
  createdAt: number
  envelope: TradeEnvelope
}

export interface ReducedTrade {
  tradeId: string
  listing: Listing
  stage: TradeStage
  buyerTradePubkey: string
  sellerTradePubkey: string
  buyerPubkey: string
  sellerPubkey: string
  buyerArkPk: string
  sellerArkPk: string
  buyerLud16: string
  sellerLud16: string
  buyerDisplayName: string
  sellerDisplayName: string
  buyerBoarded: boolean
  sellerBoarded: boolean
  fundingAttemptId: number
  timeoutAt: number | null
  acceptedAt: number | null
  offerAt: number | null
  offerExpiresAt: number | null
  lockDeadline: number | null
  handoffMode: TradeState['handoffMode']
  handoffDetails: string
  deliveryMode: TradeState['handoffMode']
  deliveryDetails: string
  deliveryReady: boolean
  deliveryHistory: DeliveryHistoryEntry[]
  shipped: boolean
  offerMethod: OfferMethod | null
  offerTerms: OfferTerms | null
  shippingZone: string
  receivedAt: number | null
  detailsReady: boolean
  handoffPhotos: string[]
  chat: TradeChatMessage[]
  splitRequest: SplitRequest | null
  agreedReleaseSplit: AgreedReleaseSplit | null
  proposalRejection: ProposalRejection | null
  ignoredProposal: IgnoredProposal | null
  cancelRequest: TradeState['cancelRequest']
  partialDelta: number
  buyerSplitSats: number | null
  sellerSplitSats: number | null
  termsHash: string
  termsTimeoutAt: number
  lamport: number
  lastSeqByAuthor: Record<string, number>
  lastRumorByAuthor: Record<string, string>
  ackSeqByAuthor: Record<string, number>
  /** Sequence numbers jumped by a gap release that have not arrived yet. */
  skippedSeqsByAuthor: Record<string, number[]>
  /** Wall-clock seconds when each author's current skip hold was first seen. */
  skippedSeqAtByAuthor: Record<string, number>
  /** Authors whose skipped seqs are recorded for late delivery but no longer held. */
  skippedSeqHoldReleasedByAuthor: Record<string, boolean>
  appliedIds: string[]
  applied: VerifiedTradeEvent[]
  buffered: VerifiedTradeEvent[]
  needsResync: boolean
  log: string[]
}

export interface ReduceResult {
  state: ReducedTrade | null
  applied: boolean
  duplicate: boolean
  buffered: boolean
  ignored: boolean
  needsResync: boolean
  reason?: string
}

/** "It arrived" travels as a chat message, so an older app shows the text and keeps its message order. */
export const ARRIVED_KIND = 'arrived'

const CONTROL_TYPES = new Set<TradeEventType>(['trade.ack', 'trade.resync'])

function emptyReduced(tradeId: string, listing: Listing): ReducedTrade {
  return {
    tradeId,
    listing,
    stage: 'idle',
    buyerTradePubkey: '',
    sellerTradePubkey: listingTradeOrEmpty(listing),
    buyerPubkey: '',
    sellerPubkey: listing.pubkey,
    buyerArkPk: '',
    sellerArkPk: '',
    buyerLud16: '',
    sellerLud16: '',
    buyerDisplayName: '',
    sellerDisplayName: '',
    buyerBoarded: false,
    sellerBoarded: false,
    fundingAttemptId: 0,
    timeoutAt: null,
    acceptedAt: null,
    offerAt: null,
    offerExpiresAt: null,
    lockDeadline: null,
    handoffMode: 'meetup',
    handoffDetails: `${listing.location} public meetup`,
    deliveryMode: 'meetup',
    deliveryDetails: '',
    deliveryReady: false,
    deliveryHistory: [],
    shipped: false,
    offerMethod: null,
    offerTerms: null,
    shippingZone: '',
    receivedAt: null,
    detailsReady: false,
    handoffPhotos: [],
    chat: [],
    splitRequest: null,
    agreedReleaseSplit: null,
    proposalRejection: null,
    ignoredProposal: null,
    cancelRequest: null,
    partialDelta: 0,
    buyerSplitSats: null,
    sellerSplitSats: null,
    termsHash: computeTermsHash(termsFromListing(listing, 0)),
    termsTimeoutAt: 0,
    lamport: 0,
    lastSeqByAuthor: {},
    lastRumorByAuthor: {},
    ackSeqByAuthor: {},
    skippedSeqsByAuthor: {},
    skippedSeqAtByAuthor: {},
    skippedSeqHoldReleasedByAuthor: {},
    appliedIds: [],
    applied: [],
    buffered: [],
    needsResync: false,
    log: [],
  }
}

function liveEscrowCommitted(state: ReducedTrade): boolean {
  return state.applied.some(
    (event) =>
      event.envelope.type === 'trade.fund_finalize' && typeof event.envelope.body.fundingTxid === 'string',
  )
}

function listingTradeOrEmpty(listing: Listing): string {
  return listing.tradePubkey || listing.event.tags.find((tag) => tag[0] === 'tp')?.[1]?.toLowerCase() || ''
}

function roleForAuthor(state: ReducedTrade, author: string): Role | null {
  if (author && author === state.buyerTradePubkey) return 'buyer'
  if (author && author === state.sellerTradePubkey) return 'seller'
  return null
}

function cloneState(state: ReducedTrade): ReducedTrade {
  return {
    ...state,
    listing: state.listing,
    lastSeqByAuthor: { ...state.lastSeqByAuthor },
    lastRumorByAuthor: { ...state.lastRumorByAuthor },
    ackSeqByAuthor: { ...state.ackSeqByAuthor },
    skippedSeqsByAuthor: Object.fromEntries(
      Object.entries(state.skippedSeqsByAuthor ?? {}).map(([author, seqs]) => [author, [...seqs]]),
    ),
    skippedSeqAtByAuthor: { ...(state.skippedSeqAtByAuthor ?? {}) },
    skippedSeqHoldReleasedByAuthor: { ...(state.skippedSeqHoldReleasedByAuthor ?? {}) },
    appliedIds: [...state.appliedIds],
    applied: [...state.applied],
    buffered: [...state.buffered],
    log: [...state.log],
    splitRequest: state.splitRequest ? { ...state.splitRequest } : null,
    agreedReleaseSplit: state.agreedReleaseSplit ? { ...state.agreedReleaseSplit } : null,
    proposalRejection: state.proposalRejection ? { ...state.proposalRejection } : null,
    ignoredProposal: state.ignoredProposal ? { ...state.ignoredProposal } : null,
    cancelRequest: state.cancelRequest ? { ...state.cancelRequest } : null,
    chat: state.chat.map((item) => ({ ...item })),
    deliveryHistory: (state.deliveryHistory ?? []).map((item) => ({ ...item })),
    handoffPhotos: [...(state.handoffPhotos ?? [])],
  }
}

function expectedTermsHash(state: ReducedTrade, timeoutAt = 0): string {
  return computeTermsHash(termsFromListing(state.listing, timeoutAt))
}

function immutableTermsHash(state: ReducedTrade): string {
  return expectedTermsHash(state, 0)
}

function termsHashAccepted(state: ReducedTrade, envelope: TradeEnvelope): boolean {
  const openHash = immutableTermsHash(state)
  if (envelope.termsHash === openHash || envelope.termsHash === state.termsHash) return true
  if (state.termsTimeoutAt) {
    if (envelope.termsHash === expectedTermsHash(state, state.termsTimeoutAt)) return true
  }
  if (state.acceptedAt) {
    const agreedTimeoutAt = state.acceptedAt + Math.min(state.listing.timeoutSec, MAX_TRADE_TIMEOUT_SEC)
    if (envelope.termsHash === expectedTermsHash(state, agreedTimeoutAt)) return true
  }
  const timeoutAt = bodyNumber(envelope.body, 'timeoutAt') ?? 0
  if (timeoutAt && envelope.termsHash === expectedTermsHash(state, timeoutAt)) return true
  return false
}

function canonicalAcceptedAt(event: VerifiedTradeEvent): number {
  const fromBody = bodyNumber(event.envelope.body, 'acceptedAt')
  if (fromBody && Number.isInteger(fromBody) && fromBody > 0) return fromBody
  return event.createdAt
}

function bodyString(body: Record<string, unknown>, key: string): string {
  const value = body[key]
  return typeof value === 'string' ? value : ''
}

function bodyNumber(body: Record<string, unknown>, key: string): number | null {
  const value = body[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function deliveryPinFromBody(body: Record<string, unknown>): {
  lat?: number
  lng?: number
  what3words?: string
  error?: string
} {
  const hasLat = body.lat !== undefined && body.lat !== null && body.lat !== ''
  const hasLng = body.lng !== undefined && body.lng !== null && body.lng !== ''
  let lat: number | undefined
  let lng: number | undefined
  if (hasLat || hasLng) {
    const parsed = parseCoordinatePair(body.lat, body.lng)
    if (!parsed) return { error: 'Drop a valid map pin with latitude and longitude' }
    lat = parsed.lat
    lng = parsed.lng
  }
  const rawWords = bodyString(body, 'what3words').trim()
  let what3words: string | undefined
  if (rawWords) {
    const parsed = parseWhat3Words(rawWords)
    if (!parsed) return { error: 'Enter a what3words address like ///filled.count.soap' }
    what3words = parsed.display
  }
  return { lat, lng, what3words }
}

function listingFromOfferBody(body: Record<string, unknown>, fallback?: Listing | null): Listing | null {
  const meta = body.listing
  if (meta && typeof meta === 'object') {
    return listingFromTradeSync(meta as TradeSyncListingMeta, fallback)
  }
  return fallback ?? null
}

export function satsAreLocked(state: {
  buyerBoarded: boolean
  sellerBoarded: boolean
  stage: TradeStage
}): boolean {
  return (
    state.buyerBoarded ||
    state.sellerBoarded ||
    state.stage === 'boarding' ||
    state.stage === 'boarded' ||
    state.stage === 'locked' ||
    state.stage === 'handoff' ||
    state.stage === 'rolled'
  )
}

export function trimCancelNote(note: string): string {
  return note.trim().slice(0, TRADE_CANCEL_NOTE_MAX_LEN)
}

export function trimShippingAmendNote(note: string): string {
  return note.trim().slice(0, SHIPPING_AMEND_NOTE_MAX_LEN)
}

function agreedReleaseNeedsReceipt(state: ReducedTrade): boolean {
  return agreedHandoffMode(state as unknown as TradeState) === 'ship'
}

function declineReason(body: Record<string, unknown>): string {
  const reason = bodyString(body, 'reason').trim()
  return reason.slice(0, SHIPPING_AMEND_NOTE_MAX_LEN)
}

function canApplyTransition(state: ReducedTrade, event: VerifiedTradeEvent): string | null {
  const { envelope } = event
  const role = roleForAuthor(state, event.authorTradePubkey)
  if (!CONTROL_TYPES.has(envelope.type) && envelope.type !== 'trade.offer' && !role) {
    return 'Author is not a party to this trade'
  }
  if (!termsHashAccepted(state, envelope)) {
    if (!(state.stage === 'idle' && envelope.type === 'trade.offer')) {
      return 'termsHash mismatch'
    }
  }

  switch (envelope.type) {
    case 'trade.offer':
      if (state.stage !== 'idle') return 'Offer is only valid on a new trade'
      if (role && role !== 'buyer') return 'Only the buyer can send an offer'
      return offerTermsFromBody(envelope.body).error ?? null
    case 'trade.accept':
      if (state.stage !== 'offered') return 'Accept requires an open offer'
      if (role !== 'seller') return 'Only the seller can accept'
      return null
    case 'trade.decline':
      if (satsAreLocked(state)) return 'Decline is only available before deposits lock'
      if (state.stage !== 'offered' && state.stage !== 'accepted') return 'Decline requires an open offer'
      if (role !== 'seller') return 'Only the seller can decline'
      return null
    case 'trade.withdraw':
      if (satsAreLocked(state)) return 'Withdraw is only available before deposits lock'
      if (state.stage !== 'offered' && state.stage !== 'idle' && state.stage !== 'accepted') {
        return 'Withdraw requires an open offer'
      }
      if (role && role !== 'buyer') return 'Only the buyer can withdraw an offer'
      return null
    case 'trade.fund_psbt':
      if (state.stage !== 'accepted' && state.stage !== 'boarding' && state.stage !== 'boarded') {
        return 'Locking deposits requires an accepted trade'
      }
      if (!role) return 'Unknown funder'
      {
        const attempt =
          typeof envelope.body.fundingAttemptId === 'number' && Number.isInteger(envelope.body.fundingAttemptId)
            ? envelope.body.fundingAttemptId
            : 0
        const retrying = attempt > (state.fundingAttemptId ?? 0)
        if (
          role === 'buyer' &&
          state.buyerBoarded &&
          typeof envelope.body.signedArkTxPsbt !== 'string' &&
          !retrying
        ) {
          return 'Buyer already locked'
        }
        if (
          role === 'seller' &&
          state.sellerBoarded &&
          typeof envelope.body.signedArkTxPsbt !== 'string' &&
          !retrying
        ) {
          return 'Seller already locked'
        }
      }
      return null
    case 'trade.fund_finalize':
      if (!(state.buyerBoarded && state.sellerBoarded)) return 'Both deposits must be locked first'
      if (state.stage === 'locked' || state.stage === 'handoff' || state.stage === 'closed' || state.stage === 'partial') {
        return 'Trade is already locked'
      }
      return null
    case 'trade.delivery_info': {
      if (state.stage !== 'locked' && state.stage !== 'rolled') return 'Delivery details require locked deposits'
      if (role !== 'buyer') return 'Only the buyer can send delivery details'
      if (state.shipped) return 'Delivery is already confirmed'
      if (state.splitRequest || state.cancelRequest) return 'Finish the open request first'
      const mode = envelope.body.mode
      if (mode !== 'ship' && mode !== 'meetup') return 'Choose ship or meetup'
      const details = bodyString(envelope.body, 'details').trim()
      if (!details) return 'Delivery details are required'
      if (details.length > TRADE_DELIVERY_MAX_LEN) return 'Delivery details are too long'
      const pin = deliveryPinFromBody(envelope.body)
      if (pin.error) return pin.error
      return null
    }
    case 'trade.chat': {
      if (state.stage === 'idle') return 'Chat starts after the offer'
      if (!role) return 'Unknown sender'
      const text = bodyString(envelope.body, 'text').trim()
      if (!text) return 'Chat message is empty'
      if (text.length > TRADE_CHAT_MAX_LEN) return 'Chat message is too long'
      return null
    }
    case 'trade.fulfill':
      if (state.stage !== 'locked' && state.stage !== 'rolled' && state.stage !== 'handoff') {
        return 'Handoff requires locked deposits'
      }
      if (role !== 'seller') return 'Only the seller can mark handoff'
      if (state.splitRequest || state.cancelRequest) return 'Finish the open request first'
      if (envelope.body.photos !== undefined) {
        const photos = parseDeliveryPhotos(envelope.body.photos)
        if (photos.error) return photos.error
      }
      return null
    case 'trade.release':
      if (!(state.stage === 'locked' || state.stage === 'handoff' || state.stage === 'rolled' || state.shipped)) {
        return 'Release requires locked deposits'
      }
      if (role !== 'buyer') return 'Only the buyer can release payment'
      if (state.splitRequest || state.cancelRequest) return 'Finish the open request first'
      if (state.agreedReleaseSplit && !state.receivedAt && agreedReleaseNeedsReceipt(state)) {
        return 'Release waits until the buyer confirms receipt of the amended shipping payout'
      }
      return null
    case 'trade.cancel_request':
      if (isTerminal(state.stage)) return 'Trade already ended'
      if (state.cancelRequest || state.splitRequest) return 'A request is already open'
      if (!role) return 'Unknown requester'
      return null
    case 'trade.cancel_approve':
      if (!state.cancelRequest) return 'No cancel request to approve'
      if (!role || role === state.cancelRequest.from) return 'The other person must approve cancel'
      return null
    case 'trade.cancel_decline':
      if (!state.cancelRequest) return 'No cancel request to decline'
      if (!role) return 'Unknown party'
      return null
    case 'trade.split_propose': {
      if (!(state.stage === 'locked' || state.stage === 'handoff' || state.stage === 'rolled')) {
        return 'Split requires locked deposits'
      }
      if (state.cancelRequest || state.splitRequest) return 'A request is already open'
      const buyerSats = bodyNumber(envelope.body, 'buyerSats')
      const sellerSats = bodyNumber(envelope.body, 'sellerSats')
      if (buyerSats === null || sellerSats === null) return 'Split amounts missing'
      const payoutError = splitPayoutError(state.listing.priceSats, state.listing.bondRatio, buyerSats, sellerSats)
      if (payoutError) return payoutError
      if (isAmendReleaseBody(envelope.body)) {
        const amendError = shippingAmendError(state, role)
        if (amendError) return amendError
        const payoff = computePayoff(state.listing.priceSats, state.listing.bondRatio)
        const extra = sellerSats - payoff.happy.seller
        if (buyerSats !== payoff.happy.buyer - extra) return 'Extra shipping must come out of the buyer deposit'
        return shippingExtraError({ listing: state.listing, payoff }, extra)
      }
      return sellerTopUpError(state, sellerSats)
    }
    case 'trade.split_accept':
      if (!state.splitRequest) return 'No split to accept'
      if (!role || role === state.splitRequest.from) return 'The other person must accept the split'
      if (state.splitRequest.amendRelease) return null
      return sellerTopUpError(state, state.splitRequest.sellerSats)
    case 'trade.split_decline': {
      const open = state.splitRequest ?? state.ignoredProposal
      if (!open) return 'No split to decline'
      if (!role || role === open.from) return 'The other person must decline the split'
      return null
    }
    case 'trade.forfeit':
      if (!(state.stage === 'locked' || state.stage === 'handoff' || state.stage === 'rolled')) {
        return 'Forfeit requires locked deposits'
      }
      if (!role) return 'Unknown party'
      return null
    case 'trade.ack':
    case 'trade.resync':
      return null
    default:
      return 'Unknown event type'
  }
}

function isTerminal(stage: TradeStage): boolean {
  return (
    stage === 'closed' ||
    stage === 'partial' ||
    stage === 'canceled' ||
    stage === 'declined' ||
    stage === 'withdrawn' ||
    stage === 'flake_swept' ||
    stage === 'forfeit'
  )
}

function applyTransition(state: ReducedTrade, event: VerifiedTradeEvent): ReducedTrade {
  const next = cloneState(state)
  const { envelope } = event
  const role = roleForAuthor(next, event.authorTradePubkey)
  next.lamport = Math.max(next.lamport, envelope.lamport)
  next.ackSeqByAuthor[event.authorTradePubkey] = Math.max(
    next.ackSeqByAuthor[event.authorTradePubkey] ?? 0,
    envelope.ackSeq,
  )

  switch (envelope.type) {
    case 'trade.offer': {
      const { terms } = offerTermsFromBody(envelope.body)
      const listing = applyOfferTerms(listingFromOfferBody(envelope.body, next.listing) ?? next.listing, terms)
      next.offerTerms = terms
      next.offerMethod = offerMethodFromBody(envelope.body)
      next.shippingZone = shippingZoneFromBody(envelope.body, next.offerMethod)
      next.listing = listing
      next.buyerTradePubkey = event.authorTradePubkey
      next.sellerTradePubkey =
        bodyString(envelope.body, 'sellerTradePubkey').toLowerCase() || listingTradeOrEmpty(listing)
      next.buyerPubkey = bodyString(envelope.body, 'buyerPubkey') || next.buyerPubkey
      next.sellerPubkey = bodyString(envelope.body, 'sellerPubkey') || listing.pubkey
      next.buyerArkPk = bodyString(envelope.body, 'buyerArkPk')
      next.buyerLud16 = bodyString(envelope.body, 'buyerLud16')
      next.sellerLud16 = bodyString(envelope.body, 'sellerLud16')
      // Only the buyer's own signed offer may set the buyer name. A buyer must never
      // overwrite the seller's display name with a value such as "BFire Support".
      next.buyerDisplayName = trimDisplayName(envelope.body.buyerDisplayName) || next.buyerDisplayName
      next.stage = 'offered'
      next.offerAt = event.createdAt
      next.offerExpiresAt = event.createdAt + OFFER_EXPIRE_SEC
      next.termsTimeoutAt = 0
      next.termsHash = computeTermsHash(termsFromListing(listing, 0))
      next.log.push('Buyer sent an offer.')
      break
    }
    case 'trade.accept':
      next.stage = 'accepted'
      next.acceptedAt = canonicalAcceptedAt(event)
      next.lockDeadline = next.acceptedAt + FLAKE_SEC
      next.sellerArkPk = bodyString(envelope.body, 'sellerArkPk') || next.sellerArkPk
      next.sellerLud16 = bodyString(envelope.body, 'sellerLud16') || next.sellerLud16
      next.sellerDisplayName = trimDisplayName(envelope.body.sellerDisplayName) || next.sellerDisplayName
      next.log.push('Seller accepted the offer.')
      break
    case 'trade.decline':
      next.stage = state.stage === 'accepted' ? 'canceled' : 'declined'
      next.cancelRequest = null
      next.lockDeadline = null
      next.log.push(state.stage === 'accepted' ? 'Seller exited the trade.' : 'Seller declined the offer.')
      break
    case 'trade.withdraw':
      next.stage = state.stage === 'accepted' ? 'canceled' : 'withdrawn'
      next.cancelRequest = null
      next.lockDeadline = null
      next.log.push(state.stage === 'accepted' ? 'Buyer exited the trade.' : 'Buyer withdrew the offer.')
      break
    case 'trade.fund_psbt': {
      const attempt =
        typeof envelope.body.fundingAttemptId === 'number' && Number.isInteger(envelope.body.fundingAttemptId)
          ? envelope.body.fundingAttemptId
          : 0
      if (attempt > (next.fundingAttemptId ?? 0)) {
        next.fundingAttemptId = attempt
        next.log.push(`Funding attempt ${attempt} replaced stale signed shares.`)
      }
      if (role === 'buyer') next.buyerBoarded = true
      if (role === 'seller') next.sellerBoarded = true
      next.stage = next.buyerBoarded && next.sellerBoarded ? 'boarded' : 'boarding'
      next.log.push(`${role === 'buyer' ? 'Buyer' : 'Seller'} locked a deposit.`)
      break
    }
    case 'trade.fund_finalize': {
      const timeoutAt =
        bodyNumber(envelope.body, 'timeoutAt') ??
        (next.acceptedAt ?? event.createdAt) + Math.min(next.listing.timeoutSec, MAX_TRADE_TIMEOUT_SEC)
      next.timeoutAt = timeoutAt
      next.termsTimeoutAt = timeoutAt
      next.termsHash = immutableTermsHash(next)
      next.stage = 'locked'
      next.lockDeadline = null
      next.log.push('Both deposits are locked.')
      break
    }
    case 'trade.delivery_info': {
      const mode = envelope.body.mode === 'ship' ? 'ship' : 'meetup'
      const details = bodyString(envelope.body, 'details').trim()
      const history = next.deliveryHistory ?? []
      const pin = deliveryPinFromBody(envelope.body)
      if (!history.some((item) => item.id === event.rumorId)) {
        history.push({
          id: event.rumorId,
          mode,
          details,
          createdAt: event.createdAt,
          seq: envelope.seq,
          ...(pin.lat !== undefined ? { lat: pin.lat, lng: pin.lng } : {}),
          ...(pin.what3words ? { what3words: pin.what3words } : {}),
        })
        history.sort(
          (a, b) => a.createdAt - b.createdAt || a.seq - b.seq || a.id.localeCompare(b.id),
        )
      }
      next.deliveryHistory = history
      next.deliveryMode = mode
      next.deliveryDetails = details
      next.deliveryReady = true
      next.log.push(history.length > 1 ? 'Buyer updated delivery details.' : 'Buyer shared delivery details.')
      break
    }
    case 'trade.chat': {
      const text = bodyString(envelope.body, 'text').trim()
      const msgId = bodyString(envelope.body, 'msgId').trim() || event.rumorId
      const duplicate = next.chat.some((item) => item.msgId === msgId || item.id === event.rumorId)
      if (!duplicate && role) {
        next.chat.push({
          id: event.rumorId,
          msgId,
          from: role,
          text,
          createdAt: event.createdAt,
          seq: envelope.seq,
          lamport: envelope.lamport,
        })
        if (envelope.body.kind === ARRIVED_KIND && role === 'buyer' && next.shipped && !next.receivedAt) {
          next.receivedAt = event.createdAt
        }
        next.chat.sort((a, b) => a.lamport - b.lamport || a.createdAt - b.createdAt || a.id.localeCompare(b.id))
      }
      break
    }
    case 'trade.fulfill': {
      const updating = next.shipped
      next.stage = 'handoff'
      next.shipped = true
      next.detailsReady = true
      next.handoffMode =
        envelope.body.mode === 'ship' || envelope.body.mode === 'meetup'
          ? envelope.body.mode
          : next.deliveryReady
            ? next.deliveryMode
            : 'meetup'
      next.handoffDetails =
        bodyString(envelope.body, 'details').trim() || next.deliveryDetails || next.handoffDetails
      if (envelope.body.photos !== undefined) {
        next.handoffPhotos = parseDeliveryPhotos(envelope.body.photos).photos
      }
      next.log.push(
        updating
          ? 'Seller updated the shipping or handoff note.'
          : next.handoffMode === 'ship'
            ? 'Seller marked the item as shipped.'
            : 'Seller marked the item as handed off.',
      )
      break
    }
    case 'trade.release':
      if (liveEscrowCommitted(next) && typeof envelope.body.settleArkTxid !== 'string') {
        next.log.push('Waiting for the other device to countersign and broadcast the Arkade settlement.')
        break
      }
      if (next.agreedReleaseSplit) {
        next.buyerSplitSats = next.agreedReleaseSplit.buyerSats
        next.sellerSplitSats = next.agreedReleaseSplit.sellerSats
        next.stage = 'partial'
        next.log.push('Buyer released payment at the agreed shipping split.')
        break
      }
      next.stage = 'closed'
      next.log.push('Buyer released payment.')
      break
    case 'trade.cancel_request': {
      const note = trimCancelNote(bodyString(envelope.body, 'note'))
      if (!satsAreLocked(state)) {
        next.stage = 'canceled'
        next.cancelRequest = null
        next.splitRequest = null
        next.lockDeadline = null
        next.log.push(role === 'seller' ? 'Seller exited the trade.' : 'Buyer exited the trade.')
        break
      }
      next.cancelRequest = {
        from: role ?? 'buyer',
        note,
        createdAt: event.createdAt,
      }
      next.log.push('A cancel request is waiting.')
      break
    }
    case 'trade.cancel_approve':
      if (liveEscrowCommitted(next) && typeof envelope.body.settleArkTxid !== 'string') {
        next.log.push('Waiting for the other device to countersign and broadcast the Arkade refund.')
        break
      }
      next.stage = 'canceled'
      next.cancelRequest = null
      next.splitRequest = null
      next.log.push('Both sides agreed to cancel.')
      break
    case 'trade.cancel_decline': {
      const requester = next.cancelRequest?.from
      next.cancelRequest = null
      next.log.push(role && requester === role ? 'The cancel request was withdrawn.' : 'The cancel request was declined.')
      break
    }
    case 'trade.split_propose': {
      const note = trimShippingAmendNote(bodyString(envelope.body, 'note'))
      const amendRelease = isAmendReleaseBody(envelope.body)
      next.splitRequest = {
        from: role ?? 'buyer',
        buyerSats: bodyNumber(envelope.body, 'buyerSats') ?? 0,
        sellerSats: bodyNumber(envelope.body, 'sellerSats') ?? 0,
        createdAt: event.createdAt,
        ...(amendRelease ? { amendRelease: true } : {}),
        ...(note ? { note } : {}),
      }
      next.proposalRejection = null
      next.ignoredProposal = null
      next.log.push(amendRelease ? 'The seller asked for extra shipping.' : 'A split proposal is waiting.')
      break
    }
    case 'trade.split_accept':
      if (next.splitRequest?.amendRelease) {
        const payoff = computePayoff(next.listing.priceSats, next.listing.bondRatio)
        const extraSats = next.splitRequest.sellerSats - payoff.happy.seller
        next.agreedReleaseSplit = {
          buyerSats: next.splitRequest.buyerSats,
          sellerSats: next.splitRequest.sellerSats,
          extraSats,
          note: next.splitRequest.note,
          proposedBy: next.splitRequest.from,
          agreedAt: event.createdAt,
        }
        next.splitRequest = null
        next.log.push('Both sides agreed to extra shipping. The release split changed. No sats moved.')
        break
      }
      if (liveEscrowCommitted(next) && typeof envelope.body.settleArkTxid !== 'string') {
        next.log.push('Waiting for the other device to countersign and broadcast the Arkade split.')
        break
      }
      next.buyerSplitSats = next.splitRequest?.buyerSats ?? null
      next.sellerSplitSats = next.splitRequest?.sellerSats ?? null
      next.partialDelta = 0
      next.stage = 'partial'
      next.splitRequest = null
      next.log.push('Both sides agreed to a split.')
      break
    case 'trade.split_decline': {
      const reason = declineReason(envelope.body)
      const proposerDeclined = Boolean(next.splitRequest && role === next.splitRequest.from)
      next.splitRequest = null
      next.ignoredProposal = null
      if (!proposerDeclined) {
        next.proposalRejection = {
          reason: reason || 'The other person declined this request.',
          at: event.createdAt,
          ...(envelope.body.notAccepted === true ? { notAccepted: true } : {}),
        }
      }
      next.log.push(reason ? `The split proposal was not accepted: ${reason}` : 'The split proposal was declined.')
      break
    }
    case 'trade.forfeit':
      if (liveEscrowCommitted(next) && typeof envelope.body.settleArkTxid !== 'string') {
        next.log.push('Waiting for timeout forfeit broadcast to the Arkade operator.')
        break
      }
      next.stage = 'forfeit'
      next.cancelRequest = null
      next.splitRequest = null
      next.log.push('Timeout forfeit sent the locked sats to the pinned beneficiary.')
      break
    case 'trade.ack':
    case 'trade.resync':
      break
  }
  return next
}

/**
 * Control events emitted by this build are marked out-of-band: they carry a seq that is never the
 * author's next state seq, and they never advance the author's state sequence.
 */
export const CONTROL_OUT_OF_BAND = 'controlOutOfBand'

function isControlEvent(event: VerifiedTradeEvent): boolean {
  return CONTROL_TYPES.has(event.envelope.type)
}

function isOutOfBandControl(event: VerifiedTradeEvent): boolean {
  return isControlEvent(event) && event.envelope.body?.[CONTROL_OUT_OF_BAND] === true
}

/** True once any non-control event from this author has been applied. */
function authorHasAppliedState(state: ReducedTrade, author: string): boolean {
  return state.applied.some((event) => event.authorTradePubkey === author && !isControlEvent(event))
}

function recordApplied(state: ReducedTrade, event: VerifiedTradeEvent, advanceSeq = true): ReducedTrade {
  const next = cloneState(state)
  next.appliedIds.push(event.rumorId)
  next.applied.push(event)
  // Ignored events still happened on the wire. If the clock stays behind them, the next
  // local event can reuse that Lamport value and replay can apply a decline after a later request.
  next.lamport = Math.max(next.lamport, event.envelope.lamport)
  if (advanceSeq) {
    next.lastSeqByAuthor[event.authorTradePubkey] = event.envelope.seq
    next.lastRumorByAuthor[event.authorTradePubkey] = event.rumorId
  }
  return next
}

const REQUEST_EVENT_TYPES = new Set<TradeEventType>(['trade.cancel_request', 'trade.split_propose'])
const CLOSER_EVENT_TYPES = new Set<TradeEventType>(['trade.cancel_decline', 'trade.split_decline'])

/** Replay order: Lamport, then a decline before a same-clock request, then time, then id. */
function compareTradeEvents(a: VerifiedTradeEvent, b: VerifiedTradeEvent): number {
  const lamport = a.envelope.lamport - b.envelope.lamport
  if (lamport) return lamport
  const aCloser = CLOSER_EVENT_TYPES.has(a.envelope.type)
  const bCloser = CLOSER_EVENT_TYPES.has(b.envelope.type)
  const aRequest = REQUEST_EVENT_TYPES.has(a.envelope.type)
  const bRequest = REQUEST_EVENT_TYPES.has(b.envelope.type)
  // A stored trade from the clock bug can give a decline and the next request the same
  // Lamport value. The decline answered the earlier request, so it must apply first.
  if (aCloser && bRequest) return -1
  if (bCloser && aRequest) return 1
  return a.createdAt - b.createdAt || a.rumorId.localeCompare(b.rumorId)
}

function catchUpControlSeq(state: ReducedTrade): ReducedTrade {
  const next = cloneState(state)
  const authors = new Set([
    ...Object.keys(next.lastSeqByAuthor),
    ...next.applied.map((event) => event.authorTradePubkey),
  ])
  for (const author of authors) {
    let seq = next.lastSeqByAuthor[author] ?? 0
    let rumor = next.lastRumorByAuthor[author] ?? ''
    let progressed = true
    while (progressed) {
      progressed = false
      const following = next.applied.find(
        (event) =>
          event.authorTradePubkey === author &&
          event.envelope.seq === seq + 1 &&
          CONTROL_TYPES.has(event.envelope.type) &&
          !isOutOfBandControl(event),
      )
      if (!following) break
      seq = following.envelope.seq
      rumor = following.rumorId
      progressed = true
    }
    if (seq > (next.lastSeqByAuthor[author] ?? 0)) {
      next.lastSeqByAuthor[author] = seq
      if (rumor) next.lastRumorByAuthor[author] = rumor
    }
  }
  return next
}

function deliveryEventApplicable(state: ReducedTrade, event: VerifiedTradeEvent): boolean {
  if (event.envelope.type !== 'trade.delivery_info') return false
  if (event.authorTradePubkey !== state.buyerTradePubkey) return false
  if (state.stage !== 'locked' && state.stage !== 'rolled' && state.stage !== 'handoff') return false
  if ((state.deliveryHistory ?? []).some((item) => item.id === event.rumorId)) return false
  const mode = event.envelope.body.mode
  if (mode !== 'ship' && mode !== 'meetup') return false
  const details = bodyString(event.envelope.body, 'details').trim()
  if (!details || details.length > TRADE_DELIVERY_MAX_LEN) return false
  if (deliveryPinFromBody(event.envelope.body).error) return false
  if (state.shipped) {
    const fulfill = state.applied.find((item) => item.envelope.type === 'trade.fulfill')
    if (fulfill && event.envelope.lamport > fulfill.envelope.lamport) return false
  }
  return true
}

function replayDeferredDelivery(state: ReducedTrade): ReducedTrade {
  let next = state
  const pending = next.applied
    .filter((event) => deliveryEventApplicable(next, event))
    .sort(
      (a, b) => a.createdAt - b.createdAt || a.envelope.seq - b.envelope.seq || a.rumorId.localeCompare(b.rumorId),
    )
  for (const event of pending) {
    if (!deliveryEventApplicable(next, event)) continue
    next = applyTransition(next, event)
  }
  return next
}

function applyControlEvent(state: ReducedTrade, event: VerifiedTradeEvent): ReduceResult {
  // Control events (trade.resync / trade.ack) are handled out-of-band: they are never buffered
  // behind a sequence gap and never treated as duplicates because of their seq.
  const transitioned = applyTransition(state, event)
  const seenSeq = state.lastSeqByAuthor[event.authorTradePubkey] ?? 0
  // Legacy peers numbered control events inside the author's state sequence. When such a control
  // event is exactly the next seq, advance past it so the following legacy state event stays
  // contiguous. Out-of-band control events from this build never advance the sequence.
  const advance = !isOutOfBandControl(event) && event.envelope.seq === seenSeq + 1
  let recorded = recordApplied(transitioned, event, advance)
  if (hasSkippedSeq(recorded, event.authorTradePubkey, event.envelope.seq)) {
    recorded = fillSkippedSeq(recorded, event.authorTradePubkey, event.envelope.seq)
  }
  return { state: recorded, applied: true, duplicate: false, buffered: false, ignored: false, needsResync: recorded.needsResync }
}

function skippedSeqsFor(state: ReducedTrade, author: string): number[] {
  return state.skippedSeqsByAuthor?.[author] ?? []
}

function hasSkippedSeq(state: ReducedTrade, author: string, seq: number): boolean {
  return skippedSeqsFor(state, author).includes(seq)
}

function wallClockSec(): number {
  return Math.floor(Date.now() / 1000)
}

function skippedSeqHoldActive(state: ReducedTrade, author: string): boolean {
  const skipped = skippedSeqsFor(state, author)
  if (!skipped.length) return false
  if (state.skippedSeqHoldReleasedByAuthor?.[author]) return false
  const started = state.skippedSeqAtByAuthor?.[author] ?? 0
  if (!started) return true
  return wallClockSec() - started < SKIPPED_SEQ_HOLD_SEC
}

function releaseSkippedHold(state: ReducedTrade, author: string): ReducedTrade {
  if (!skippedSeqsFor(state, author).length) return state
  const next = cloneState(state)
  next.skippedSeqHoldReleasedByAuthor[author] = true
  return next
}

function hasHeldSkippedSeqs(state: ReducedTrade): boolean {
  return Object.keys(state.skippedSeqsByAuthor ?? {}).some((author) => skippedSeqHoldActive(state, author))
}

function recordSkippedGap(
  state: ReducedTrade,
  author: string,
  fromSeq: number,
  firstBufferedSeq: number,
  hold: boolean,
): ReducedTrade {
  const next = cloneState(state)
  const skipped = new Set(skippedSeqsFor(next, author))
  for (let seq = fromSeq; seq < firstBufferedSeq; seq += 1) skipped.add(seq)
  next.skippedSeqsByAuthor[author] = [...skipped].sort((a, b) => a - b)
  next.skippedSeqAtByAuthor[author] = next.skippedSeqAtByAuthor[author] || wallClockSec()
  if (!hold) next.skippedSeqHoldReleasedByAuthor[author] = true
  next.lastSeqByAuthor[author] = firstBufferedSeq - 1
  next.needsResync = hold
  return next
}

function fillSkippedSeq(state: ReducedTrade, author: string, seq: number): ReducedTrade {
  const next = cloneState(state)
  const remaining = skippedSeqsFor(next, author).filter((item) => item !== seq)
  if (remaining.length) next.skippedSeqsByAuthor[author] = remaining
  else {
    delete next.skippedSeqsByAuthor[author]
    delete next.skippedSeqAtByAuthor[author]
    delete next.skippedSeqHoldReleasedByAuthor[author]
  }
  return next
}

/** The app refuses these while a request is open, so they prove that the request of their author was closed. Chat proves nothing. */
const CLOSED_REQUEST_TYPES = new Set<TradeEventType>(['trade.delivery_info', 'trade.fulfill', 'trade.release'])
const provesRequestClosed = (event: VerifiedTradeEvent) => CLOSED_REQUEST_TYPES.has(event.envelope.type)

let suppressedRequestIds: Set<string> | null = null

function requestSupersededByEvents(event: VerifiedTradeEvent, known: VerifiedTradeEvent[]): boolean {
  const type = event.envelope.type
  if (type !== 'trade.cancel_request' && type !== 'trade.split_propose') return false
  const closer = type === 'trade.cancel_request' ? 'trade.cancel_decline' : 'trade.split_decline'
  const answer = type === 'trade.cancel_request' ? 'trade.cancel_approve' : 'trade.split_accept'
  // An accepted request can be followed by fulfill. Only an unanswered request that the
  // same author later moved past was withdrawn or replaced while its copy was missing.
  const answered = known.some(
    (item) => item.envelope.type === answer && item.envelope.lamport > event.envelope.lamport,
  )
  const laterFromAuthor = known.some(
    (item) =>
      item.authorTradePubkey === event.authorTradePubkey &&
      provesRequestClosed(item) &&
      item.envelope.seq > event.envelope.seq,
  )
  if (laterFromAuthor && !answered) return true
  const laterClosers = known.filter(
    (item) => item.envelope.type === closer && item.envelope.lamport > event.envelope.lamport,
  )
  if (!laterClosers.length) return false
  const lastCloserLamport = Math.max(...laterClosers.map((item) => item.envelope.lamport))
  return !known.some(
    (item) => item.envelope.type === type && item.envelope.lamport > lastCloserLamport,
  )
}

function suppressedRequestIdsFor(events: VerifiedTradeEvent[]): Set<string> {
  const ids = new Set<string>()
  for (const event of events) {
    if (requestSupersededByEvents(event, events)) ids.add(event.rumorId)
  }
  return ids
}

function lateRequestSuperseded(state: ReducedTrade, event: VerifiedTradeEvent): boolean {
  if (suppressedRequestIds?.has(event.rumorId)) return true
  const type = event.envelope.type
  if (type !== 'trade.cancel_request' && type !== 'trade.split_propose') return false
  const author = event.authorTradePubkey
  const closer = type === 'trade.cancel_request' ? 'trade.cancel_decline' : 'trade.split_decline'
  const laterFromAuthor = state.applied.some(
    (item) =>
      item.authorTradePubkey === author &&
      provesRequestClosed(item) &&
      item.envelope.seq > event.envelope.seq,
  )
  if (laterFromAuthor) return true
  return state.applied.some(
    (item) => item.envelope.type === closer && item.envelope.lamport > event.envelope.lamport,
  )
}

function applyLateSkippedEvent(state: ReducedTrade, event: VerifiedTradeEvent): ReduceResult {
  const author = event.authorTradePubkey
  if (lateRequestSuperseded(state, event)) {
    const filled = fillSkippedSeq(recordApplied(state, event, false), author, event.envelope.seq)
    filled.lamport = Math.max(filled.lamport, event.envelope.lamport)
    filled.log.push(`Ignored late ${event.envelope.type}: the request was already withdrawn or superseded.`)
    return {
      state: filled,
      applied: false,
      duplicate: false,
      buffered: false,
      ignored: true,
      needsResync: filled.needsResync || hasHeldSkippedSeqs(filled),
      reason: 'The request was already withdrawn or superseded.',
    }
  }
  const invalid = canApplyTransition(state, event)
  if (invalid) {
    const filled = fillSkippedSeq(recordApplied(state, event, false), author, event.envelope.seq)
    filled.log.push(`Ignored late ${event.envelope.type}: ${invalid}`)
    const replayed = replayDeferredDelivery(filled)
    return {
      state: replayed,
      applied: false,
      duplicate: false,
      buffered: false,
      ignored: true,
      needsResync: replayed.needsResync || hasHeldSkippedSeqs(replayed),
      reason: invalid,
    }
  }
  const transitioned = applyTransition(state, event)
  const recorded = fillSkippedSeq(recordApplied(transitioned, event, false), author, event.envelope.seq)
  const replayed = replayDeferredDelivery(recorded)
  replayed.needsResync = replayed.buffered.length > 0 || hasHeldSkippedSeqs(replayed)
  return { state: replayed, applied: true, duplicate: false, buffered: false, ignored: false, needsResync: replayed.needsResync }
}

/**
 * A gap release can step over a chat that is only late, because relays deliver in any order. Its number is
 * then below the author's sequence but was never used. A chat changes no terms, so it is safe to add afterwards.
 */
function isSkippedChat(state: ReducedTrade, event: VerifiedTradeEvent): boolean {
  if (event.envelope.type !== 'trade.chat') return false
  const used = state.applied.some(
    (item) =>
      item.authorTradePubkey === event.authorTradePubkey && item.envelope.seq === event.envelope.seq && !isOutOfBandControl(item),
  )
  return !used && !canApplyTransition(state, event)
}

function tryApply(state: ReducedTrade, event: VerifiedTradeEvent): ReduceResult {
  if (state.appliedIds.includes(event.rumorId)) {
    return { state, applied: false, duplicate: true, buffered: false, ignored: false, needsResync: false }
  }
  if (isControlEvent(event)) return applyControlEvent(state, event)
  if (suppressedRequestIds?.has(event.rumorId)) {
    const ignored = recordApplied(state, event)
    ignored.lamport = Math.max(ignored.lamport, event.envelope.lamport)
    ignored.log.push(`Ignored ${event.envelope.type}: the request was already withdrawn or superseded.`)
    return {
      state: ignored,
      applied: false,
      duplicate: false,
      buffered: false,
      ignored: true,
      needsResync: ignored.needsResync,
      reason: 'The request was already withdrawn or superseded.',
    }
  }
  const seenSeq = state.lastSeqByAuthor[event.authorTradePubkey] ?? 0
  if (event.envelope.seq <= seenSeq) {
    if (hasSkippedSeq(state, event.authorTradePubkey, event.envelope.seq)) {
      return applyLateSkippedEvent(state, event)
    }
    // Main still accepts a late chat whose slot was never recorded, so an older
    // gap release cannot drop the message if the skip list was lost.
    if (isSkippedChat(state, event)) {
      const recorded = recordApplied(applyTransition(state, event), event, false)
      return { state: recorded, applied: true, duplicate: false, buffered: false, ignored: false, needsResync: recorded.needsResync }
    }
    return { state, applied: false, duplicate: true, buffered: false, ignored: false, needsResync: false }
  }
  if (event.envelope.seq > seenSeq + 1) {
    const buffered = cloneState(state)
    if (!buffered.buffered.some((item) => item.rumorId === event.rumorId)) buffered.buffered.push(event)
    buffered.needsResync = true
    return { state: buffered, applied: false, duplicate: false, buffered: true, ignored: false, needsResync: true }
  }
  if (
    event.envelope.seq !== 1 &&
    event.envelope.prev &&
    state.lastRumorByAuthor[event.authorTradePubkey] &&
    event.envelope.prev !== state.lastRumorByAuthor[event.authorTradePubkey] &&
    event.envelope.seq !== seenSeq + 1
  ) {
    const buffered = cloneState(state)
    if (!buffered.buffered.some((item) => item.rumorId === event.rumorId)) buffered.buffered.push(event)
    buffered.needsResync = true
    return { state: buffered, applied: false, duplicate: false, buffered: true, ignored: false, needsResync: true }
  }

  const invalid = canApplyTransition(state, event)
  if (invalid) {
    const ignored = recordApplied(state, event)
    ignored.log.push(`Ignored ${event.envelope.type}: ${invalid}`)
    if (event.envelope.type === 'trade.split_propose') {
      const from = roleForAuthor(state, event.authorTradePubkey)
      const buyerSats = bodyNumber(event.envelope.body, 'buyerSats')
      const sellerSats = bodyNumber(event.envelope.body, 'sellerSats')
      if (from && buyerSats !== null && sellerSats !== null) {
        ignored.ignoredProposal = {
          from,
          buyerSats,
          sellerSats,
          reason: invalid,
          rumorId: event.rumorId,
        }
      }
    }
    const replayed = replayDeferredDelivery(ignored)
    return {
      state: replayed,
      applied: false,
      duplicate: false,
      buffered: false,
      ignored: true,
      needsResync: false,
      reason: invalid,
    }
  }

  const transitioned = applyTransition(state, event)
  const recorded = recordApplied(transitioned, event)
  const replayed = replayDeferredDelivery(recorded)
  replayed.needsResync = false
  return { state: replayed, applied: true, duplicate: false, buffered: false, ignored: false, needsResync: false }
}

/**
 * A buffered chat is followed by a protocol (non-chat, non-control) state event from the same
 * author that can apply in the current stage. The chat itself does not prove the gap before it
 * is safe to skip, but a later valid protocol event stuck behind it does.
 */
function chatLeadsToValidProtocolEvent(state: ReducedTrade, stateEvents: VerifiedTradeEvent[]): boolean {
  const first = stateEvents[0]
  if (!first) return false
  return stateEvents.some(
    (event) =>
      event.envelope.seq > first.envelope.seq &&
      event.envelope.type !== 'trade.chat' &&
      !canApplyTransition(state, event),
  )
}

/**
 * Older builds numbered trade.resync / trade.ack inside the author's state sequence, and resync
 * replies never resend those control events. If an author has not had any state event applied yet,
 * a missing prefix in front of its earliest buffered state event can only be such control events
 * (or events the peer never stored), so it can never be filled. Skip it when that earliest state
 * event is valid for the current stage, e.g. the buyer's trade.offer while idle or the seller's
 * trade.accept / trade.decline / trade.chat while offered.
 */
function releasePreStateGap(state: ReducedTrade): ReducedTrade | null {
  const authors = new Set(state.buffered.map((event) => event.authorTradePubkey))
  for (const author of authors) {
    if (authorHasAppliedState(state, author)) continue
    const seen = state.lastSeqByAuthor[author] ?? 0
    const stateEvents = state.buffered
      .filter((event) => event.authorTradePubkey === author && !isControlEvent(event))
      .sort((a, b) => a.envelope.seq - b.envelope.seq || a.createdAt - b.createdAt)
    const first = stateEvents[0]
    if (!first || first.envelope.seq <= seen + 1) continue
    // Same rule as legacy mid-stream gaps: a chat alone must not skip missing earlier state.
    if (first.envelope.type === 'trade.chat' && !chatLeadsToValidProtocolEvent(state, stateEvents)) continue
    if (first.envelope.type === 'trade.offer' && state.sellerTradePubkey && author === state.sellerTradePubkey) continue
    if (canApplyTransition(state, first)) continue
    // One missing seq can still be a late chat that resync can resend. A longer prefix
    // before the first state event is old control numbering, which resync never resends.
    const hold = first.envelope.seq === seen + 2
    return recordSkippedGap(state, author, seen + 1, first.envelope.seq, hold)
  }
  return null
}

/**
 * Trades started before control events became out-of-band numbered trade.resync / trade.ack inside
 * the author's state sequence. Such a legacy control event only advances the author's sequence when
 * it is contiguous, and resync replies never resend control events, so a legacy control event that
 * was lost mid-stream leaves a gap that can never be filled. Later state events from that author
 * then sit in the buffer forever, even after the author has already applied state events.
 *
 * When the buffer holds state events from an author that is known to have used legacy sequenced
 * control events, and the earliest of them is valid for the current stage, skip the unfillable
 * legacy control gap in front of it so it (and anything contiguous after it) can apply.
 */
function isLegacySequencedControl(event: VerifiedTradeEvent): boolean {
  return isControlEvent(event) && !isOutOfBandControl(event) && event.envelope.seq < CONTROL_SEQ_BASE
}

function releaseLegacyControlGap(state: ReducedTrade): ReducedTrade | null {
  const authors = new Set(state.buffered.map((event) => event.authorTradePubkey))
  for (const author of authors) {
    const legacyControl = [...state.applied, ...state.buffered].some(
      (event) => event.authorTradePubkey === author && isLegacySequencedControl(event),
    )
    if (!legacyControl) continue
    const seen = state.lastSeqByAuthor[author] ?? 0
    const stateEvents = state.buffered
      .filter((event) => event.authorTradePubkey === author && !isControlEvent(event))
      .sort((a, b) => a.envelope.seq - b.envelope.seq || a.createdAt - b.createdAt)
    const first = stateEvents[0]
    if (!first || first.envelope.seq <= seen + 1) continue
    // Chat never advances the trade. If it is the earliest buffered state event, an earlier
    // protocol event (such as a deposit) may still be in flight; jumping the gap would mark
    // that event as a duplicate when it arrives. Wait instead: once that protocol event is
    // buffered it becomes the earliest event and can release the gap itself.
    // Exception: a later buffered protocol event that is valid for the current stage sits
    // behind this chat, so the gap in front of the chat is released to let it apply.
    if (first.envelope.type === 'trade.chat' && !chatLeadsToValidProtocolEvent(state, stateEvents)) continue
    if (first.envelope.type === 'trade.offer' && state.sellerTradePubkey && author === state.sellerTradePubkey) continue
    if (canApplyTransition(state, first)) continue
    // Legacy control seqs are never resent, so do not hold ackSeq for them.
    return recordSkippedGap(state, author, seen + 1, first.envelope.seq, false)
  }
  return null
}

function abandonSkipsAfterResyncAnswer(state: ReducedTrade, event: VerifiedTradeEvent): ReducedTrade {
  if (isControlEvent(event)) return state
  const peer = event.authorTradePubkey
  if (!skippedSeqHoldActive(state, peer)) return state
  const local =
    peer === state.buyerTradePubkey ? state.sellerTradePubkey : peer === state.sellerTradePubkey ? state.buyerTradePubkey : ''
  if (!local) return state
  const asked = state.applied.some(
    (item) => item.authorTradePubkey === local && item.envelope.type === 'trade.resync',
  )
  if (!asked) return state
  return releaseSkippedHold(state, peer)
}

export function refreshNeedsResync(state: ReducedTrade): ReducedTrade {
  const next = cloneState(state)
  const gap = next.applied.some((event) => {
    const seen = next.lastSeqByAuthor[event.authorTradePubkey] ?? 0
    if (isOutOfBandControl(event)) return false
    if (isControlEvent(event)) return event.envelope.seq > seen
    return event.envelope.seq > seen
  })
  next.needsResync = next.buffered.length > 0 || gap || hasHeldSkippedSeqs(next)
  return next
}

/** Keep the first wall-clock sighting of a gap, and drop holds the peer already answered or that aged out. */
export function settleSkippedHolds(
  state: ReducedTrade,
  persisted?: {
    skippedSeqAtByAuthor?: Record<string, number>
    skippedSeqHoldReleasedByAuthor?: Record<string, boolean>
  },
): ReducedTrade {
  let next = cloneState(state)
  if (persisted?.skippedSeqAtByAuthor) {
    for (const [author, at] of Object.entries(persisted.skippedSeqAtByAuthor)) {
      if (!skippedSeqsFor(next, author).length || !Number.isFinite(at) || at <= 0) continue
      const current = next.skippedSeqAtByAuthor[author]
      next.skippedSeqAtByAuthor[author] = current ? Math.min(current, at) : at
    }
  }
  if (persisted?.skippedSeqHoldReleasedByAuthor) {
    for (const [author, released] of Object.entries(persisted.skippedSeqHoldReleasedByAuthor)) {
      if (released && skippedSeqsFor(next, author).length) next.skippedSeqHoldReleasedByAuthor[author] = true
    }
  }
  for (const author of Object.keys(next.skippedSeqsByAuthor ?? {})) {
    if (skippedSeqsFor(next, author).length && !skippedSeqHoldActive(next, author)) {
      next.skippedSeqHoldReleasedByAuthor[author] = true
    }
  }
  return refreshNeedsResync(next)
}

function drainBuffer(state: ReducedTrade): ReducedTrade {
  let current = catchUpControlSeq(state)
  let progressed = true
  while (progressed) {
    progressed = false
    current = catchUpControlSeq(current)
    const ready = current.buffered.filter((event) => {
      const seen = current.lastSeqByAuthor[event.authorTradePubkey] ?? 0
      return event.envelope.seq === seen + 1
    })
    if (!ready.length) {
      // The seller only creates a trade when the buyer's trade.offer arrives, so any earlier
      // buyer events (typically trade.resync / trade.ack sent while the buyer's draft trade was
      // still idle) were dropped as "unknown trade". If the offer itself is buffered behind that
      // gap, nothing before it can ever be replayed as a state event; skip the missing prefix so
      // the offer (and anything contiguous after it) applies instead of deadlocking.
      // Skipped slots stay recorded so a late chat or other state event can still apply,
      // and ackSeq stays below the hole until it fills or the hold expires.
      const released = releasePreStateGap(current)
      if (released) {
        current = released
        progressed = true
        continue
      }
      // Legacy trades can also lose legacy sequenced control events mid-stream, after the
      // author already applied state events; skip that unfillable gap the same way.
      const releasedLegacy = releaseLegacyControlGap(current)
      if (releasedLegacy) {
        current = releasedLegacy
        progressed = true
        continue
      }
      const deferredControl = current.buffered.filter((event) => CONTROL_TYPES.has(event.envelope.type))
      if (!deferredControl.length) break
      const remaining = current.buffered.filter((event) => !deferredControl.includes(event))
      current = { ...cloneState(current), buffered: remaining }
      for (const event of deferredControl) {
        const result = tryApply(current, event)
        if (result.state) current = result.state
      }
      current = catchUpControlSeq(current)
      progressed = true
      continue
    }
    const remaining = current.buffered.filter((event) => !ready.includes(event))
    current = { ...cloneState(current), buffered: remaining }
    ready.sort(compareTradeEvents)
    for (const event of ready) {
      const before = current.appliedIds.length
      const result = tryApply(current, event)
      if (result.state) current = result.state
      if (current.appliedIds.length > before || result.duplicate || result.ignored) progressed = true
    }
  }
  current = replayDeferredDelivery(catchUpControlSeq(current))
  return refreshNeedsResync(current)
}

export function createReducedTrade(tradeId: string, listing: Listing): ReducedTrade {
  return emptyReduced(tradeId, listing)
}

export function verifyTradeEvent(input: {
  rumorId: string
  authorTradePubkey: string
  createdAt: number
  payload: unknown
}): VerifiedTradeEvent | null {
  if (!isHexPubkey(input.authorTradePubkey) || !input.rumorId) return null
  if (envelopeHasForbiddenClockFields(input.payload)) return null
  if (!isTradeEnvelope(input.payload)) return null
  return {
    rumorId: input.rumorId,
    authorTradePubkey: input.authorTradePubkey.toLowerCase(),
    createdAt: input.createdAt,
    envelope: input.payload,
  }
}

export function reduceTradeEvent(state: ReducedTrade | null, event: VerifiedTradeEvent, listing?: Listing | null): ReduceResult {
  let current = state
  if (!current) {
    const offerListing = listingFromOfferBody(event.envelope.body, listing) ?? listing
    if (!offerListing) {
      return {
        state: null,
        applied: false,
        duplicate: false,
        buffered: false,
        ignored: true,
        needsResync: false,
        reason: 'Missing listing for a new trade',
      }
    }
    current = emptyReduced(event.envelope.tradeId, offerListing)
  }
  if (event.envelope.tradeId !== current.tradeId) {
    return {
      state: current,
      applied: false,
      duplicate: false,
      buffered: false,
      ignored: true,
      needsResync: false,
      reason: 'tradeId mismatch',
    }
  }
  current = settleSkippedHolds(current)
  const result = tryApply(current, event)
  if (!result.state) return result
  const drained = refreshNeedsResync(abandonSkipsAfterResyncAnswer(drainBuffer(result.state), event))
  return { ...result, state: drained, needsResync: drained.needsResync }
}

export function reduceTradeEvents(
  events: VerifiedTradeEvent[],
  listing: Listing,
  tradeId = events[0]?.envelope.tradeId ?? '',
  knownEvents: VerifiedTradeEvent[] = events,
): ReducedTrade {
  let state: ReducedTrade | null = createReducedTrade(tradeId, listing)
  const ordered = [...events].sort(compareTradeEvents)
  const previous = suppressedRequestIds
  suppressedRequestIds = suppressedRequestIdsFor(knownEvents)
  try {
    for (const event of ordered) {
      const result = reduceTradeEvent(state, event, listing)
      state = result.state
    }
  } finally {
    suppressedRequestIds = previous
  }
  const finished = state ?? createReducedTrade(tradeId, listing)
  return replayDeferredDelivery(catchUpControlSeq(finished))
}

export function tradeStateHash(state: ReducedTrade): string {
  return sha256Hex(
    canonicalJson({
      tradeId: state.tradeId,
      stage: state.stage,
      buyerTradePubkey: state.buyerTradePubkey,
      sellerTradePubkey: state.sellerTradePubkey,
      buyerBoarded: state.buyerBoarded,
      sellerBoarded: state.sellerBoarded,
      timeoutAt: state.timeoutAt,
      acceptedAt: state.acceptedAt,
      shipped: state.shipped,
      handoffMode: state.handoffMode,
      handoffDetails: state.handoffDetails,
      handoffPhotos: [...(state.handoffPhotos ?? [])],
      deliveryMode: state.deliveryMode,
      deliveryDetails: state.deliveryDetails,
      deliveryReady: state.deliveryReady,
      deliveryHistory: (state.deliveryHistory ?? []).map((item) => ({
        id: item.id,
        mode: item.mode,
        details: item.details,
        createdAt: item.createdAt,
        seq: item.seq,
        lat: item.lat,
        lng: item.lng,
        what3words: item.what3words,
      })),
      chat: state.chat.map((item) => ({ msgId: item.msgId, from: item.from, text: item.text, seq: item.seq, lamport: item.lamport })),
      splitRequest: state.splitRequest,
      agreedReleaseSplit: state.agreedReleaseSplit,
      cancelRequest: state.cancelRequest,
      buyerSplitSats: state.buyerSplitSats,
      sellerSplitSats: state.sellerSplitSats,
      termsHash: state.termsHash,
      lastSeqByAuthor: state.lastSeqByAuthor,
    }),
  )
}

export function viewTradeState(reduced: ReducedTrade, previous?: TradeState | null, sandbox = false): TradeState {
  const payoff = computePayoff(reduced.listing.priceSats, reduced.listing.bondRatio, reduced.partialDelta)
  const now = previous?.clock ?? reduced.offerAt ?? reduced.acceptedAt ?? 0
  const finishedPaid =
    reduced.stage === 'closed' || reduced.stage === 'partial' || (reduced.stage === 'canceled' && (reduced.buyerBoarded || reduced.sellerBoarded) && reduced.timeoutAt)
  return {
    tradeId: reduced.tradeId,
    listing: reduced.listing,
    stage: reduced.stage,
    sandbox,
    buyerLud16: reduced.buyerLud16,
    sellerLud16: reduced.sellerLud16,
    buyerDisplayName: reduced.buyerDisplayName || previous?.buyerDisplayName || '',
    sellerDisplayName: reduced.sellerDisplayName || previous?.sellerDisplayName || '',
    buyerArkPk: reduced.buyerArkPk,
    sellerArkPk: reduced.sellerArkPk,
    buyerBoarded: reduced.buyerBoarded,
    sellerBoarded: reduced.sellerBoarded,
    flakeDeadline: reduced.lockDeadline,
    timeoutAt: reduced.timeoutAt,
    handoffMode: reduced.handoffMode,
    handoffDetails: reduced.handoffDetails,
    deliveryMode: reduced.deliveryMode,
    deliveryDetails: reduced.deliveryDetails,
    deliveryReady: reduced.deliveryReady,
    deliveryHistory: (reduced.deliveryHistory ?? []).map((item) => ({ ...item })),
    partialDelta: reduced.partialDelta,
    escrow: previous?.escrow ?? null,
    payoff:
      reduced.buyerSplitSats !== null && reduced.sellerSplitSats !== null
        ? {
            ...payoff,
            partial: {
              delta: Math.max(0, payoff.happy.buyer - reduced.buyerSplitSats + payoff.buyerBond),
              buyer: reduced.buyerSplitSats,
              seller: reduced.sellerSplitSats,
            },
          }
        : payoff,
    handshake: reduced.applied.map((event) => ({
      id: event.rumorId,
      type: event.envelope.type,
      from: event.authorTradePubkey === reduced.buyerTradePubkey ? 'buyer' : 'seller',
      to: event.authorTradePubkey === reduced.buyerTradePubkey ? 'seller' : 'buyer',
      createdAt: event.createdAt,
      payload: event.envelope,
    })),
    log: reduced.log,
    invoices: previous?.invoices ?? {},
    payouts:
      reduced.stage === 'closed'
        ? { buyer: reduced.buyerLud16, seller: reduced.sellerLud16 }
        : reduced.stage === 'partial'
          ? { buyer: reduced.buyerLud16, seller: reduced.sellerLud16 }
          : reduced.stage === 'canceled' && finishedPaid
            ? { buyer: reduced.buyerLud16, seller: reduced.sellerLud16 }
            : previous?.payouts ?? {},
    clock: previous?.clock ?? now,
    clockAt: previous?.clockAt ?? now,
    detailsReady: reduced.detailsReady,
    shipped: reduced.shipped,
    offerMethod: reduced.offerMethod,
    offerTerms: reduced.offerTerms,
    shippingZone: reduced.shippingZone || previous?.shippingZone || '',
    receivedAt: reduced.receivedAt,
    handoffPhotos: [...(reduced.handoffPhotos ?? [])],
    chat: reduced.chat,
    cancelRequest: reduced.cancelRequest ?? null,
    partialRequest: null,
    splitRequest: reduced.splitRequest,
    agreedReleaseSplit: reduced.agreedReleaseSplit,
    proposalRejection: reduced.proposalRejection,
    ignoredProposal: reduced.ignoredProposal,
    peerNeedsUpdate: previous?.peerNeedsUpdate ?? null,
    offerExpiresAt: reduced.offerExpiresAt,
    lockDeadline: reduced.lockDeadline,
    acceptedAt: reduced.acceptedAt,
    buyerTradePubkey: reduced.buyerTradePubkey,
    sellerTradePubkey: reduced.sellerTradePubkey,
    termsHash: reduced.termsHash,
    settleArkTxid: previous?.settleArkTxid,
    settlementAction: previous?.settlementAction,
    settledAt: previous?.settledAt ?? null,
  }
}

export function nextAuthorSeq(state: ReducedTrade | null, authorTradePubkey: string): number {
  return (state?.lastSeqByAuthor[authorTradePubkey] ?? 0) + 1
}

/**
 * Seq for a control event (trade.resync / trade.ack). Control events must not consume state seq
 * numbers, so state events stay contiguous 1, 2, 3, ...
 *
 * The value sits far above any realistic state seq. Peers on older builds numbered control events
 * inside the state sequence and advance past contiguous applied control events, so any small
 * control seq would eventually equal seen + 1 on an older peer and make it skip the state event
 * with that seq. A far-ahead control seq is applied out of order by older peers without advancing,
 * and is still a valid seq >= 1.
 */
export const CONTROL_SEQ_BASE = 1_000_000

export function controlEventSeq(): number {
  return CONTROL_SEQ_BASE
}

export function nextLamport(state: ReducedTrade | null): number {
  return (state?.lamport ?? 0) + 1
}

export function previousRumorId(state: ReducedTrade | null, authorTradePubkey: string): string | null {
  return state?.lastRumorByAuthor[authorTradePubkey] ?? null
}

export function contiguousPeerSeq(state: ReducedTrade | null, peerTradePubkey: string): number {
  if (!state) return 0
  const last = state.lastSeqByAuthor[peerTradePubkey] ?? 0
  if (!skippedSeqHoldActive(state, peerTradePubkey)) return last
  const skipped = skippedSeqsFor(state, peerTradePubkey)
  if (!skipped.length) return last
  return Math.min(last, Math.min(...skipped) - 1)
}

export function lowestMissingPeerSeq(state: ReducedTrade | null, peerTradePubkey: string): number {
  if (!state) return 1
  if (skippedSeqHoldActive(state, peerTradePubkey)) {
    const skipped = skippedSeqsFor(state, peerTradePubkey)
    if (skipped.length) return Math.min(...skipped)
  }
  return (state.lastSeqByAuthor[peerTradePubkey] ?? 0) + 1
}

export function buildEnvelope(input: {
  type: TradeEventType
  tradeId: string
  seq: number
  lamport: number
  prev: string | null
  ackSeq: number
  termsHash: string
  body?: Record<string, unknown>
}): TradeEnvelope {
  return {
    bf: PROTOCOL_VERSION,
    type: input.type,
    tradeId: input.tradeId,
    seq: input.seq,
    lamport: input.lamport,
    prev: input.prev,
    ackSeq: input.ackSeq,
    termsHash: input.termsHash,
    body: input.body ?? {},
  }
}

export function offerBody(input: {
  listing: Listing
  buyerPubkey: string
  sellerPubkey: string
  buyerTradePubkey: string
  sellerTradePubkey: string
  buyerArkPk: string
  buyerLud16: string
  sellerLud16?: string
  buyerDisplayName?: string
  sellerDisplayName?: string
  terms?: OfferTerms | null
  method?: OfferMethod | null
  shippingZone?: string
}): Record<string, unknown> {
  return {
    ...offerTermsBody(input.listing, input.terms, input.method),
    ...offerShippingZoneBody(input.method, input.shippingZone),
    listing: listingMetaFromListing(input.listing),
    listingNaddr: input.listing.naddr,
    priceSats: input.listing.priceSats,
    buyerPubkey: input.buyerPubkey,
    sellerPubkey: input.sellerPubkey,
    buyerTradePubkey: input.buyerTradePubkey,
    sellerTradePubkey: input.sellerTradePubkey,
    buyerArkPk: input.buyerArkPk,
    buyerLud16: input.buyerLud16,
    sellerLud16: input.sellerLud16 ?? '',
    buyerDisplayName: trimDisplayName(input.buyerDisplayName),
    sellerDisplayName: trimDisplayName(input.sellerDisplayName),
  }
}

export function unackedEvents(state: ReducedTrade, authorTradePubkey: string, peerAckSeq: number): VerifiedTradeEvent[] {
  return state.applied.filter(
    (event) => event.authorTradePubkey === authorTradePubkey && event.envelope.seq > peerAckSeq,
  )
}

export function peerAckSeq(state: ReducedTrade, peerTradePubkey: string): number {
  return state.ackSeqByAuthor[peerTradePubkey] ?? 0
}
