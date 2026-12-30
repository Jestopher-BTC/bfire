import { verifyEvent, type Event as NostrEvent, type EventTemplate } from 'nostr-tools/pure'
import { closedSetError, isHex32, isObject } from './canonical'
import { canonicalError, fail, partyError, tradeRefError, type Checked } from './ext'
import type { TradeMessage } from './types'

/**
 * Draft addressable kinds. Checked 2026-12-30 against:
 * - NIP-01 kind ranges and the NIPs README (github.com/nostr-protocol/nips)
 * - NIP-99, which assigns 30402 and 30403
 * - Gamma Markets spec, which assigns 30405 and 30406
 * - registry-of-kinds schema.yaml and https://nostr-protocol.github.io/registry-of-kinds/
 * - Nostr Compass kind registry and the d-central kinds reference
 * None of those lists assign 30485 or 30486. Register them before release.
 * Do not use 30403, 30404, 30405 or 30406.
 */
export const REPUTATION_RECEIPT_KIND = 30485
export const REPUTATION_REVIEW_KIND = 30486
export const REPUTATION_RECEIPT_TAG = 'bfire-receipt-1'
export const REPUTATION_REVIEW_TAG = 'bfire-review-1'
export const REPUTATION_IDENTITY_TYPE = 'reputation/1/identity'
export const REVIEW_TEXT_MAX = 280

export type TradeRole = 'buyer' | 'seller'
export type ReceiptOutcome = 'settled' | 'expired'
export type ReviewRating = 'positive' | 'negative'

export interface ReputationReceipt {
  event: NostrEvent
  author: string
  tradeId: string
  terms: string
  counterparty: string
  role: TradeRole
  outcome: ReceiptOutcome
  listing: string
  txid?: string
  createdAt: number
}

export interface ReputationReview {
  event: NostrEvent
  author: string
  tradeId: string
  terms: string
  target: string
  rating: ReviewRating
  content: string
  createdAt: number
}

export interface VerifiedTrade {
  tradeId: string
  terms: string
  buyer: string
  seller: string
  completedAt: number
}

const LISTING_ADDRESS = /^30402:[0-9a-f]{64}:.+$/s
const RECEIPT_TAGS = ['d', 't', 'trade', 'terms', 'p', 'role', 'outcome', 'listing', 'alt'] as const
const REVIEW_TAGS = ['d', 't', 'trade', 'terms', 'p', 'rating', 'alt'] as const

export function receiptDTag(tradeId: string, author: string): string {
  return `bfire-receipt-1:${tradeId}:${author}`
}

export function reviewDTag(tradeId: string, author: string): string {
  return `bfire-review-1:${tradeId}:${author}`
}

export function sellerIdentityFromListing(address: string): string | null {
  if (!LISTING_ADDRESS.test(address)) return null
  return address.slice('30402:'.length, '30402:'.length + 64)
}

function firstTag(event: Pick<NostrEvent, 'tags'>, name: string): string {
  return event.tags.find((tag) => tag[0] === name && typeof tag[1] === 'string')?.[1] ?? ''
}

function tagSetError(event: Pick<NostrEvent, 'tags'>, required: readonly string[], optional: readonly string[] = []): string | null {
  const names = event.tags.map((tag) => tag[0] ?? '')
  for (const name of required) {
    if (names.filter((item) => item === name).length !== 1) return `Missing or repeated tag: ${name}`
  }
  for (const name of names) {
    if (!required.includes(name) && !optional.includes(name)) return `Unknown tag: ${name}`
  }
  for (const tag of event.tags) {
    if (tag.length < 2 || tag.some((part) => typeof part !== 'string')) return 'A tag is not valid'
  }
  return null
}

function asRole(value: string): TradeRole | null {
  return value === 'buyer' || value === 'seller' ? value : null
}

function asOutcome(value: string): ReceiptOutcome | null {
  return value === 'settled' || value === 'expired' ? value : null
}

function asRating(value: string): ReviewRating | null {
  return value === 'positive' || value === 'negative' ? value : null
}

export function reputationListingOn(tags: string[][] | undefined): boolean {
  const value = tags?.find((tag) => tag[0] === 'reputation')?.[1]
  return value !== 'off'
}

export function reputationExtError(value: unknown, listingAddress?: string): string | null {
  if (!isObject(value)) return 'Reputation terms are not valid'
  const shape = closedSetError(value, ['buyer', 'seller']) ?? canonicalError(value)
  if (shape) return shape
  if (!isHex32(value.buyer) || !isHex32(value.seller)) return 'A reputation identity key is not valid'
  if (value.buyer === value.seller) return 'Buyer and seller identity keys must differ'
  if (listingAddress) {
    const seller = sellerIdentityFromListing(listingAddress)
    if (!seller || value.seller !== seller) return 'The seller identity key is not the listing key'
  }
  return null
}

export function identityError(body: unknown): string | null {
  if (!isObject(body)) return 'The identity message is not valid'
  const shape = closedSetError(body, ['key']) ?? canonicalError(body)
  if (shape) return shape
  return isHex32(body.key) ? null : 'The identity key is not valid'
}

export function parseIdentity(
  message: TradeMessage,
  parties: { buyer: string; seller: string; tradeId: string; sellerIdentity: string },
): Checked<{ role: TradeRole; key: string }> {
  if (message.type !== REPUTATION_IDENTITY_TYPE) return fail('This is not an identity message')
  const error =
    tradeRefError(message, parties.tradeId) ??
    partyError(message, parties.buyer, parties.seller) ??
    identityError(message.body)
  if (error) return fail(error)
  const role: TradeRole = message.author === parties.buyer ? 'buyer' : 'seller'
  const key = message.body.key as string
  if (role === 'seller' && key !== parties.sellerIdentity) return fail('The seller identity key is not the listing key')
  if (key === message.author) return fail('The identity key must differ from the trade key')
  return { ok: true, value: { role, key } }
}

export function unsignedReceiptEvent(input: {
  tradeId: string
  terms: string
  author: string
  counterparty: string
  role: TradeRole
  outcome: ReceiptOutcome
  listing: string
  txid?: string
  createdAt: number
}): EventTemplate {
  const tags: string[][] = [
    ['d', receiptDTag(input.tradeId, input.author)],
    ['t', REPUTATION_RECEIPT_TAG],
    ['trade', input.tradeId],
    ['terms', input.terms],
    ['p', input.counterparty],
    ['role', input.role],
    ['outcome', input.outcome],
    ['listing', input.listing],
  ]
  if (input.txid) tags.push(['tx', input.txid])
  tags.push(['alt', `BFire trade receipt ${input.tradeId}`])
  return { kind: REPUTATION_RECEIPT_KIND, created_at: input.createdAt, tags, content: '' }
}

export function unsignedReviewEvent(input: {
  tradeId: string
  terms: string
  author: string
  target: string
  rating: ReviewRating
  content: string
  createdAt: number
}): EventTemplate {
  return {
    kind: REPUTATION_REVIEW_KIND,
    created_at: input.createdAt,
    tags: [
      ['d', reviewDTag(input.tradeId, input.author)],
      ['t', REPUTATION_REVIEW_TAG],
      ['trade', input.tradeId],
      ['terms', input.terms],
      ['p', input.target],
      ['rating', input.rating],
      ['alt', `BFire counterparty review ${input.tradeId}`],
    ],
    content: input.content.trim(),
  }
}

const STREET = /\b\d{1,5}\s+\w+\s+(street|st|avenue|ave|road|rd|boulevard|blvd)\b/i

export function looksLikeStreetAddress(text: string): boolean {
  return STREET.test(text)
}

/** A warning for the writer. Read and validation paths do not use this, because a listing name can match it. */
export function streetAddressWarning(text: string): string | null {
  return looksLikeStreetAddress(text) ? 'This text looks like a street address. Do not publish it.' : null
}

function publicPhotoError(event: NostrEvent): string | null {
  const blob = `${event.content}\n${event.tags.map((tag) => tag.join('\n')).join('\n')}`.toLowerCase()
  return blob.includes('data:image/') ? 'A public reputation event must not contain a photo' : null
}

export function parseReceiptEvent(event: NostrEvent): Checked<ReputationReceipt> {
  if (!event || event.kind !== REPUTATION_RECEIPT_KIND) return fail('This is not a reputation receipt')
  if (!verifyEvent(event)) return fail('The receipt signature is not valid')
  if (event.content !== '') return fail('A receipt must have empty content')
  const tags = tagSetError(event, RECEIPT_TAGS, ['tx'])
  if (tags) return fail(tags)
  const tradeId = firstTag(event, 'trade')
  const terms = firstTag(event, 'terms')
  const counterparty = firstTag(event, 'p')
  const role = asRole(firstTag(event, 'role'))
  const outcome = asOutcome(firstTag(event, 'outcome'))
  const listing = firstTag(event, 'listing')
  const txid = firstTag(event, 'tx')
  if (!isHex32(tradeId) || !isHex32(terms) || !isHex32(counterparty) || !role || !outcome) return fail('A receipt field is not valid')
  if (!LISTING_ADDRESS.test(listing)) return fail('The listing address is not valid')
  if (firstTag(event, 'd') !== receiptDTag(tradeId, event.pubkey)) return fail('The receipt name is not valid')
  if (firstTag(event, 't') !== REPUTATION_RECEIPT_TAG) return fail('The receipt label is not valid')
  if (counterparty === event.pubkey) return fail('A receipt cannot name its own author as the other party')
  if (txid && !isHex32(txid)) return fail('The transaction id is not valid')
  const seller = sellerIdentityFromListing(listing)
  if (!seller) return fail('The listing address is not valid')
  if (role === 'seller' && event.pubkey !== seller) return fail('The seller receipt is not signed by the listing key')
  if (role === 'buyer' && counterparty !== seller) return fail('The buyer receipt does not name the listing key')
  const privacy = publicPhotoError(event)
  if (privacy) return fail(privacy)
  return {
    ok: true,
    value: {
      event,
      author: event.pubkey,
      tradeId,
      terms,
      counterparty,
      role,
      outcome,
      listing,
      ...(txid ? { txid } : {}),
      createdAt: event.created_at,
    },
  }
}

export function parseReviewEvent(event: NostrEvent): Checked<ReputationReview> {
  if (!event || event.kind !== REPUTATION_REVIEW_KIND) return fail('This is not a reputation review')
  if (!verifyEvent(event)) return fail('The review signature is not valid')
  const tags = tagSetError(event, REVIEW_TAGS)
  if (tags) return fail(tags)
  const tradeId = firstTag(event, 'trade')
  const terms = firstTag(event, 'terms')
  const target = firstTag(event, 'p')
  const rating = asRating(firstTag(event, 'rating'))
  if (!isHex32(tradeId) || !isHex32(terms) || !isHex32(target) || !rating) return fail('A review field is not valid')
  if (firstTag(event, 'd') !== reviewDTag(tradeId, event.pubkey)) return fail('The review name is not valid')
  if (firstTag(event, 't') !== REPUTATION_REVIEW_TAG) return fail('The review label is not valid')
  if (target === event.pubkey) return fail('A person cannot review their own key')
  if ((event.content ?? '').length > REVIEW_TEXT_MAX) return fail('The review is too long')
  const privacy = publicPhotoError(event)
  if (privacy) return fail(privacy)
  return {
    ok: true,
    value: {
      event,
      author: event.pubkey,
      tradeId,
      terms,
      target,
      rating,
      content: event.content ?? '',
      createdAt: event.created_at,
    },
  }
}

function newer(a: { createdAt: number; id: string }, b: { createdAt: number; id: string }): boolean {
  return a.createdAt > b.createdAt || (a.createdAt === b.createdAt && a.id > b.id)
}

/** Keep the newest event only after the signature and the author have already been checked. */
function latestValid<T extends { event: NostrEvent; createdAt: number }>(items: T[]): T[] {
  const best = new Map<string, T>()
  for (const item of items) {
    const d = firstTag(item.event, 'd')
    if (!d) continue
    const key = `${item.event.kind}:${item.event.pubkey}:${d}`
    const prev = best.get(key)
    if (!prev || newer({ createdAt: item.createdAt, id: item.event.id }, { createdAt: prev.createdAt, id: prev.event.id })) {
      best.set(key, item)
    }
  }
  return [...best.values()]
}

export function latestReplaceableEvents(events: NostrEvent[]): NostrEvent[] {
  const best = new Map<string, NostrEvent>()
  for (const event of events) {
    if (!verifyEvent(event)) continue
    const d = firstTag(event, 'd')
    if (!d) continue
    const key = `${event.kind}:${event.pubkey}:${d}`
    const prev = best.get(key)
    if (!prev || newer({ createdAt: event.created_at, id: event.id }, { createdAt: prev.created_at, id: prev.id })) {
      best.set(key, event)
    }
  }
  return [...best.values()]
}

function receiptsMatch(a: ReputationReceipt, b: ReputationReceipt): boolean {
  if (a.tradeId !== b.tradeId || a.terms !== b.terms) return false
  if (a.author !== b.counterparty || b.author !== a.counterparty) return false
  if (a.role === b.role) return false
  return a.outcome === 'settled' && b.outcome === 'settled'
}

export function verifiedCompletedTrades(events: NostrEvent[]): VerifiedTrade[] {
  const receipts = latestValid(
    events
      .map(parseReceiptEvent)
      .filter((item): item is { ok: true; value: ReputationReceipt } => item.ok)
      .map((item) => item.value),
  )
  const byTrade = new Map<string, ReputationReceipt[]>()
  for (const receipt of receipts) {
    const list = byTrade.get(receipt.tradeId) ?? []
    list.push(receipt)
    byTrade.set(receipt.tradeId, list)
  }
  const verified: VerifiedTrade[] = []
  const seen = new Set<string>()
  for (const group of byTrade.values()) {
    for (let i = 0; i < group.length; i += 1) {
      for (let j = i + 1; j < group.length; j += 1) {
        const a = group[i]!
        const b = group[j]!
        if (!receiptsMatch(a, b)) continue
        const buyer = a.role === 'buyer' ? a : b
        const seller = a.role === 'seller' ? a : b
        const key = `${a.tradeId}:${a.terms}:${buyer.author}:${seller.author}`
        if (seen.has(key)) continue
        seen.add(key)
        verified.push({
          tradeId: a.tradeId,
          terms: a.terms,
          buyer: buyer.author,
          seller: seller.author,
          completedAt: Math.max(a.createdAt, b.createdAt),
        })
      }
    }
  }
  return verified.sort((a, b) => a.completedAt - b.completedAt || a.tradeId.localeCompare(b.tradeId))
}

export function reviewCounts(review: ReputationReview, trades: VerifiedTrade[]): boolean {
  return trades.some((trade) => {
    if (trade.tradeId !== review.tradeId || trade.terms !== review.terms) return false
    const parties = new Set([trade.buyer, trade.seller])
    return parties.has(review.author) && parties.has(review.target)
  })
}

export function parseReviews(events: NostrEvent[]): ReputationReview[] {
  return latestValid(
    events
      .map(parseReviewEvent)
      .filter((item): item is { ok: true; value: ReputationReview } => item.ok)
      .map((item) => item.value),
  )
}
