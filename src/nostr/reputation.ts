import type { Event as NostrEvent, Filter } from 'nostr-tools'
import { DEFAULT_RELAYS } from '../protocol/constants'
import {
  RECEIPT_KIND,
  RECEIPT_TAG,
  REVIEW_KIND,
  REVIEW_TAG,
  computeReputation,
  parseReceiptEvent,
  parseReviewEvent,
  unsignedReceiptEvent,
  unsignedReviewEvent,
  type ReceiptOutcome,
  type ReputationSnapshot,
  type ReviewRating,
  type TradeRole,
} from '../protocol/reputation'
import { signEventWithSession } from './auth'
import { activeRelays } from './relayList'
import { publishEvent, queryEvents, type RelayClient } from './relays'
import type { Session } from '../types'

function uniqueEvents(events: NostrEvent[]): NostrEvent[] {
  const byId = new Map<string, NostrEvent>()
  for (const event of events) {
    if (event?.id) byId.set(event.id, event)
  }
  return [...byId.values()]
}

async function query(
  filter: Filter,
  relays: string[],
  client?: RelayClient,
  timeoutMs = 5000,
): Promise<NostrEvent[]> {
  const targets = activeRelays(relays)
  return client ? queryEvents(filter, timeoutMs, targets, client) : queryEvents(filter, timeoutMs, targets)
}

export async function fetchReceiptsForPubkeys(
  pubkeys: string[],
  relays: string[] = DEFAULT_RELAYS,
  client?: RelayClient,
): Promise<NostrEvent[]> {
  const authors = [...new Set(pubkeys.map((item) => item.toLowerCase()).filter(Boolean))]
  if (!authors.length) return []
  const [byAuthor, byCounterparty] = await Promise.all([
    query({ kinds: [RECEIPT_KIND], authors, '#t': [RECEIPT_TAG], limit: 200 }, relays, client),
    query({ kinds: [RECEIPT_KIND], '#p': authors, '#t': [RECEIPT_TAG], limit: 200 }, relays, client),
  ])
  return uniqueEvents([...byAuthor, ...byCounterparty]).filter((event) => Boolean(parseReceiptEvent(event)))
}

export async function fetchReviewsForPubkey(
  pubkey: string,
  relays: string[] = DEFAULT_RELAYS,
  client?: RelayClient,
): Promise<NostrEvent[]> {
  const key = pubkey.toLowerCase()
  if (!key) return []
  const events = await query({ kinds: [REVIEW_KIND], '#p': [key], '#t': [REVIEW_TAG], limit: 80 }, relays, client)
  return events.filter((event) => Boolean(parseReviewEvent(event)))
}

export async function fetchReputationSnapshot(
  pubkey: string,
  relays: string[] = DEFAULT_RELAYS,
  client?: RelayClient,
): Promise<ReputationSnapshot> {
  const key = pubkey.toLowerCase()
  const [ownReceipts, reviews] = await Promise.all([
    fetchReceiptsForPubkeys([key], relays, client),
    fetchReviewsForPubkey(key, relays, client),
  ])
  const reviewers = [...new Set(reviews.map((event) => event.pubkey.toLowerCase()))]
  const reviewerReceipts = reviewers.length ? await fetchReceiptsForPubkeys(reviewers, relays, client) : []
  return computeReputation(key, uniqueEvents([...ownReceipts, ...reviewerReceipts]), reviews)
}

export async function publishReceipt(input: {
  session: Session
  tradeId: string
  termsHash: string
  counterpartyPubkey: string
  role: TradeRole
  outcome: ReceiptOutcome
  settlementTxid?: string
  relays?: string[]
  onStatus?: (message: string) => void
}): Promise<NostrEvent> {
  const unsigned = unsignedReceiptEvent({
    tradeId: input.tradeId,
    termsHash: input.termsHash,
    authorPubkey: input.session.pubkey,
    counterpartyPubkey: input.counterpartyPubkey,
    role: input.role,
    outcome: input.outcome,
    settlementTxid: input.settlementTxid,
  })
  const signed = await signEventWithSession(input.session, unsigned, input.onStatus)
  if (!parseReceiptEvent(signed)) throw new Error('Could not sign that trade receipt. Try again.')
  const published = await publishEvent(signed, activeRelays(input.relays ?? DEFAULT_RELAYS))
  if (!published.ok.length) throw new Error('Could not publish that trade receipt. Try again.')
  return signed
}

export async function publishReview(input: {
  session: Session
  tradeId: string
  termsHash: string
  targetPubkey: string
  rating: ReviewRating
  content: string
  relays?: string[]
  onStatus?: (message: string) => void
}): Promise<NostrEvent> {
  const unsigned = unsignedReviewEvent({
    tradeId: input.tradeId,
    termsHash: input.termsHash,
    authorPubkey: input.session.pubkey,
    targetPubkey: input.targetPubkey,
    rating: input.rating,
    content: input.content,
  })
  const signed = await signEventWithSession(input.session, unsigned, input.onStatus)
  if (!parseReviewEvent(signed)) throw new Error('Could not sign that review. Try again.')
  await publishEvent(signed, activeRelays(input.relays ?? DEFAULT_RELAYS))
  return signed
}
