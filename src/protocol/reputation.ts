import { verifyEvent, type Event as NostrEvent, type EventTemplate } from 'nostr-tools/pure'

export const RECEIPT_KIND = 30403
export const REVIEW_KIND = 30404
export const RECEIPT_TAG = 'bfire-receipt'
export const REVIEW_TAG = 'bfire-review'
export const REVIEW_MAX_CHARS = 280
export const QUALIFIED_REVIEWER_MIN_OTHERS = 2
export const ESTABLISHED_UNIQUE_MIN = 3
export const TRUSTED_UNIQUE_MIN = 10
export const TRUSTED_POSITIVE_RATIO = 0.95
export const REPAIR_CLEAN_TRADES = 3

export type TradeRole = 'buyer' | 'seller'
export type ReceiptOutcome = 'closed' | 'partial' | 'forfeit'
export type ReviewRating = 'positive' | 'negative'
export type ReputationTierName = 'new' | 'established' | 'trusted'

const HEX64 = /^[0-9a-f]{64}$/i
const COMPLETED_OUTCOMES = new Set<ReceiptOutcome>(['closed', 'partial'])

export interface TradeReceipt {
  event: NostrEvent
  authorPubkey: string
  tradeId: string
  termsHash: string
  counterpartyPubkey: string
  role: TradeRole
  outcome: ReceiptOutcome
  settlementTxid?: string
  createdAt: number
}

export interface CounterpartyReview {
  event: NostrEvent
  authorPubkey: string
  tradeId: string
  termsHash: string
  targetPubkey: string
  rating: ReviewRating
  content: string
  createdAt: number
}

export interface VerifiedTrade {
  tradeId: string
  termsHash: string
  outcome: 'closed' | 'partial'
  buyerPubkey: string
  sellerPubkey: string
  completedAt: number
}

export interface DisplayReview {
  review: CounterpartyReview
  qualified: boolean
  reviewerLabel: 'Verified trader' | 'New account'
}

export interface ReputationTier {
  name: ReputationTierName
  label: string
  bondRatio: number
  badge: string
}

export interface ReputationSnapshot {
  pubkey: string
  uniqueCounterparties: number
  verifiedTrades: VerifiedTrade[]
  qualifiedPositive: number
  qualifiedNegative: number
  unrepairedNegatives: number
  reviews: DisplayReview[]
  tier: ReputationTier
}

export const TIER_NEW: ReputationTier = {
  name: 'new',
  label: 'New / Anonymous',
  bondRatio: 1,
  badge: 'New / Anonymous · 100% bond',
}

export const TIER_ESTABLISHED: ReputationTier = {
  name: 'established',
  label: 'Established',
  bondRatio: 0.5,
  badge: 'Established · 50% bond unlocked',
}

export const TIER_TRUSTED: ReputationTier = {
  name: 'trusted',
  label: 'Trusted',
  bondRatio: 0.25,
  badge: 'Trusted · 25% bond unlocked',
}

export function receiptDTag(tradeId: string, authorPubkey: string): string {
  return `bfire-receipt:${tradeId}:${authorPubkey.toLowerCase()}`
}

export function reviewDTag(tradeId: string, authorPubkey: string): string {
  return `bfire-review:${tradeId}:${authorPubkey.toLowerCase()}`
}

function firstTag(event: Pick<NostrEvent, 'tags'>, name: string): string {
  return event.tags.find((tag) => tag[0] === name && typeof tag[1] === 'string')?.[1] ?? ''
}

function isHex64(value: string): boolean {
  return HEX64.test(value)
}

function asRole(value: string): TradeRole | null {
  return value === 'buyer' || value === 'seller' ? value : null
}

function asOutcome(value: string): ReceiptOutcome | null {
  return value === 'closed' || value === 'partial' || value === 'forfeit' ? value : null
}

function asRating(value: string): ReviewRating | null {
  return value === 'positive' || value === 'negative' ? value : null
}

export function unsignedReceiptEvent(input: {
  tradeId: string
  termsHash: string
  authorPubkey: string
  counterpartyPubkey: string
  role: TradeRole
  outcome: ReceiptOutcome
  settlementTxid?: string
  createdAt?: number
}): EventTemplate {
  const author = input.authorPubkey.toLowerCase()
  const tags: string[][] = [
    ['d', receiptDTag(input.tradeId, author)],
    ['t', RECEIPT_TAG],
    ['trade', input.tradeId],
    ['terms', input.termsHash.toLowerCase()],
    ['p', input.counterpartyPubkey.toLowerCase()],
    ['role', input.role],
    ['outcome', input.outcome],
  ]
  if (input.settlementTxid?.trim()) tags.push(['tx', input.settlementTxid.trim()])
  tags.push(['alt', `BFire trade receipt ${input.tradeId}`])
  return {
    kind: RECEIPT_KIND,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
    tags,
    content: '',
  }
}

export function unsignedReviewEvent(input: {
  tradeId: string
  termsHash: string
  authorPubkey: string
  targetPubkey: string
  rating: ReviewRating
  content: string
  createdAt?: number
}): EventTemplate {
  const author = input.authorPubkey.toLowerCase()
  const content = trimReviewContent(input.content)
  return {
    kind: REVIEW_KIND,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
    tags: [
      ['d', reviewDTag(input.tradeId, author)],
      ['t', REVIEW_TAG],
      ['trade', input.tradeId],
      ['terms', input.termsHash.toLowerCase()],
      ['p', input.targetPubkey.toLowerCase()],
      ['rating', input.rating],
      ['alt', `BFire counterparty review ${input.tradeId}`],
    ],
    content,
  }
}

export function trimReviewContent(content: string): string {
  return content.trim().slice(0, REVIEW_MAX_CHARS)
}

export function parseReceiptEvent(event: NostrEvent): TradeReceipt | null {
  if (!event || event.kind !== RECEIPT_KIND) return null
  if (!verifyEvent(event)) return null
  const tradeId = firstTag(event, 'trade').trim()
  const termsHash = firstTag(event, 'terms').trim().toLowerCase()
  const counterpartyPubkey = firstTag(event, 'p').trim().toLowerCase()
  const role = asRole(firstTag(event, 'role'))
  const outcome = asOutcome(firstTag(event, 'outcome'))
  const d = firstTag(event, 'd')
  if (!tradeId || !isHex64(termsHash) || !isHex64(counterpartyPubkey) || !role || !outcome) return null
  if (d !== receiptDTag(tradeId, event.pubkey)) return null
  if (firstTag(event, 't') !== RECEIPT_TAG && !event.tags.some((tag) => tag[0] === 't' && tag[1] === RECEIPT_TAG)) {
    return null
  }
  if (counterpartyPubkey === event.pubkey.toLowerCase()) return null
  const tx = firstTag(event, 'tx').trim()
  return {
    event,
    authorPubkey: event.pubkey.toLowerCase(),
    tradeId,
    termsHash,
    counterpartyPubkey,
    role,
    outcome,
    settlementTxid: tx || undefined,
    createdAt: event.created_at,
  }
}

export function parseReviewEvent(event: NostrEvent): CounterpartyReview | null {
  if (!event || event.kind !== REVIEW_KIND) return null
  if (!verifyEvent(event)) return null
  const tradeId = firstTag(event, 'trade').trim()
  const termsHash = firstTag(event, 'terms').trim().toLowerCase()
  const targetPubkey = firstTag(event, 'p').trim().toLowerCase()
  const rating = asRating(firstTag(event, 'rating'))
  const d = firstTag(event, 'd')
  if (!tradeId || !isHex64(termsHash) || !isHex64(targetPubkey) || !rating) return null
  if (d !== reviewDTag(tradeId, event.pubkey)) return null
  if (!event.tags.some((tag) => tag[0] === 't' && tag[1] === REVIEW_TAG)) return null
  if (targetPubkey === event.pubkey.toLowerCase()) return null
  if ((event.content ?? '').length > REVIEW_MAX_CHARS) return null
  return {
    event,
    authorPubkey: event.pubkey.toLowerCase(),
    tradeId,
    termsHash,
    targetPubkey,
    rating,
    content: event.content ?? '',
    createdAt: event.created_at,
  }
}

export function latestReplaceableEvents(events: NostrEvent[]): NostrEvent[] {
  const best = new Map<string, NostrEvent>()
  for (const event of events) {
    const d = firstTag(event, 'd')
    if (!d) continue
    const key = `${event.kind}:${event.pubkey.toLowerCase()}:${d}`
    const prev = best.get(key)
    if (!prev || event.created_at > prev.created_at || (event.created_at === prev.created_at && event.id > prev.id)) {
      best.set(key, event)
    }
  }
  return [...best.values()]
}

export function parseReceipts(events: NostrEvent[]): TradeReceipt[] {
  return latestReplaceableEvents(events)
    .map(parseReceiptEvent)
    .filter((item): item is TradeReceipt => Boolean(item))
}

export function parseReviews(events: NostrEvent[]): CounterpartyReview[] {
  return latestReplaceableEvents(events)
    .map(parseReviewEvent)
    .filter((item): item is CounterpartyReview => Boolean(item))
}

function receiptsMatch(a: TradeReceipt, b: TradeReceipt): boolean {
  if (a.tradeId !== b.tradeId || a.termsHash !== b.termsHash) return false
  if (a.authorPubkey !== b.counterpartyPubkey || b.authorPubkey !== a.counterpartyPubkey) return false
  if (a.role === b.role) return false
  if (!COMPLETED_OUTCOMES.has(a.outcome) || !COMPLETED_OUTCOMES.has(b.outcome)) return false
  return a.outcome === b.outcome
}

export function verifiedCompletedTrades(receiptEvents: NostrEvent[]): VerifiedTrade[] {
  const receipts = parseReceipts(receiptEvents)
  const byTrade = new Map<string, TradeReceipt[]>()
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
        const key = `${a.tradeId}:${a.termsHash}:${buyer.authorPubkey}:${seller.authorPubkey}`
        if (seen.has(key)) continue
        seen.add(key)
        verified.push({
          tradeId: a.tradeId,
          termsHash: a.termsHash,
          outcome: a.outcome as 'closed' | 'partial',
          buyerPubkey: buyer.authorPubkey,
          sellerPubkey: seller.authorPubkey,
          completedAt: Math.max(a.createdAt, b.createdAt),
        })
      }
    }
  }
  return verified.sort((a, b) => a.completedAt - b.completedAt || a.tradeId.localeCompare(b.tradeId))
}

export function tradesForPubkey(trades: VerifiedTrade[], pubkey: string): VerifiedTrade[] {
  const key = pubkey.toLowerCase()
  return trades.filter((trade) => trade.buyerPubkey === key || trade.sellerPubkey === key)
}

export function counterpartyOf(trade: VerifiedTrade, pubkey: string): string | null {
  const key = pubkey.toLowerCase()
  if (trade.buyerPubkey === key) return trade.sellerPubkey
  if (trade.sellerPubkey === key) return trade.buyerPubkey
  return null
}

export function uniqueCounterparties(
  trades: VerifiedTrade[],
  pubkey: string,
  excludePubkey?: string,
): string[] {
  const exclude = excludePubkey?.toLowerCase()
  const unique = new Set<string>()
  for (const trade of tradesForPubkey(trades, pubkey)) {
    const other = counterpartyOf(trade, pubkey)
    if (!other) continue
    if (exclude && other === exclude) continue
    unique.add(other)
  }
  return [...unique].sort()
}

export function uniqueCounterpartyCount(trades: VerifiedTrade[], pubkey: string, excludePubkey?: string): number {
  return uniqueCounterparties(trades, pubkey, excludePubkey).length
}

export function shareVerifiedReceipt(
  trades: VerifiedTrade[],
  authorPubkey: string,
  targetPubkey: string,
  tradeId: string,
  termsHash: string,
): boolean {
  const author = authorPubkey.toLowerCase()
  const target = targetPubkey.toLowerCase()
  const hash = termsHash.toLowerCase()
  return trades.some((trade) => {
    if (trade.tradeId !== tradeId || trade.termsHash !== hash) return false
    const parties = new Set([trade.buyerPubkey, trade.sellerPubkey])
    return parties.has(author) && parties.has(target)
  })
}

export function isQualifiedReviewer(
  trades: VerifiedTrade[],
  reviewerPubkey: string,
  targetPubkey: string,
): boolean {
  return uniqueCounterpartyCount(trades, reviewerPubkey, targetPubkey) >= QUALIFIED_REVIEWER_MIN_OTHERS
}

export function isGatedReviewValid(review: CounterpartyReview, trades: VerifiedTrade[]): boolean {
  return shareVerifiedReceipt(trades, review.authorPubkey, review.targetPubkey, review.tradeId, review.termsHash)
}

function bumpTier(name: ReputationTierName): ReputationTierName {
  if (name === 'trusted') return 'established'
  return 'new'
}

export function tierByName(name: ReputationTierName): ReputationTier {
  if (name === 'trusted') return TIER_TRUSTED
  if (name === 'established') return TIER_ESTABLISHED
  return TIER_NEW
}

export function baseReputationTier(uniqueCount: number, qualifiedPositive: number, qualifiedNegative: number): ReputationTier {
  const total = qualifiedPositive + qualifiedNegative
  const positiveRatio = total === 0 ? 1 : qualifiedPositive / total
  if (uniqueCount >= TRUSTED_UNIQUE_MIN && positiveRatio >= TRUSTED_POSITIVE_RATIO) return TIER_TRUSTED
  if (uniqueCount >= ESTABLISHED_UNIQUE_MIN) return TIER_ESTABLISHED
  return TIER_NEW
}

function tradeIsCleanFor(
  trade: VerifiedTrade,
  pubkey: string,
  qualifiedNegatives: CounterpartyReview[],
): boolean {
  return !qualifiedNegatives.some(
    (review) =>
      review.targetPubkey === pubkey &&
      review.tradeId === trade.tradeId &&
      review.termsHash === trade.termsHash &&
      review.rating === 'negative',
  )
}

export function unrepairedNegativeCount(
  pubkey: string,
  trades: VerifiedTrade[],
  qualifiedNegatives: CounterpartyReview[],
): number {
  const key = pubkey.toLowerCase()
  const mine = tradesForPubkey(trades, key)
  let unrepaired = 0
  for (const review of qualifiedNegatives) {
    if (review.targetPubkey !== key || review.rating !== 'negative') continue
    const after = mine.filter(
      (trade) => trade.completedAt > review.createdAt && tradeIsCleanFor(trade, key, qualifiedNegatives),
    )
    const uniqueAfter = uniqueCounterpartyCount(after, key)
    if (uniqueAfter < REPAIR_CLEAN_TRADES) unrepaired += 1
  }
  return unrepaired
}

export function computeReputationTier(input: {
  uniqueCounterparties: number
  qualifiedPositive: number
  qualifiedNegative: number
  unrepairedNegatives: number
}): ReputationTier {
  let name = baseReputationTier(input.uniqueCounterparties, input.qualifiedPositive, input.qualifiedNegative).name
  for (let i = 0; i < input.unrepairedNegatives; i += 1) {
    name = bumpTier(name)
  }
  return tierByName(name)
}

export function computeReputation(
  pubkey: string,
  receiptEvents: NostrEvent[],
  reviewEvents: NostrEvent[],
): ReputationSnapshot {
  const key = pubkey.toLowerCase()
  const trades = verifiedCompletedTrades(receiptEvents)
  const uniqueCount = uniqueCounterpartyCount(trades, key)
  const parsedReviews = parseReviews(reviewEvents)
    .filter((review) => review.targetPubkey === key)
    .filter((review) => isGatedReviewValid(review, trades))
    .sort((a, b) => b.createdAt - a.createdAt || b.event.id.localeCompare(a.event.id))

  const display: DisplayReview[] = parsedReviews.map((review) => {
    const qualified = isQualifiedReviewer(trades, review.authorPubkey, key)
    return {
      review,
      qualified,
      reviewerLabel: qualified ? 'Verified trader' : 'New account',
    }
  })

  const qualified = display.filter((item) => item.qualified)
  const qualifiedPositive = qualified.filter((item) => item.review.rating === 'positive').length
  const qualifiedNegativeReviews = qualified
    .filter((item) => item.review.rating === 'negative')
    .map((item) => item.review)
  const qualifiedNegative = qualifiedNegativeReviews.length
  const unrepairedNegatives = unrepairedNegativeCount(key, trades, qualifiedNegativeReviews)
  const tier = computeReputationTier({
    uniqueCounterparties: uniqueCount,
    qualifiedPositive,
    qualifiedNegative,
    unrepairedNegatives,
  })

  return {
    pubkey: key,
    uniqueCounterparties: uniqueCount,
    verifiedTrades: tradesForPubkey(trades, key),
    qualifiedPositive,
    qualifiedNegative,
    unrepairedNegatives,
    reviews: display,
    tier,
  }
}

export function anonymousReputation(pubkey = ''): ReputationSnapshot {
  return {
    pubkey: pubkey.toLowerCase(),
    uniqueCounterparties: 0,
    verifiedTrades: [],
    qualifiedPositive: 0,
    qualifiedNegative: 0,
    unrepairedNegatives: 0,
    reviews: [],
    tier: TIER_NEW,
  }
}

export function listingBondBelowVerifiedTier(listingBondRatio: number, verifiedBondRatio: number): boolean {
  return listingBondRatio + 1e-9 < verifiedBondRatio
}

export function bondUnlockExplanation(tier: ReputationTier, uniqueCounterparties: number): string {
  if (tier.name === 'trusted') {
    return 'Your verified history unlocks a 25% bond.'
  }
  if (tier.name === 'established') {
    const remaining = Math.max(0, TRUSTED_UNIQUE_MIN - uniqueCounterparties)
    return remaining > 0
      ? `Complete ${remaining} more unique verified trade${remaining === 1 ? '' : 's'} with at least 95% positive reviews to unlock a 25% bond.`
      : 'Keep at least 95% positive qualified reviews to unlock a 25% bond.'
  }
  const remaining = Math.max(0, ESTABLISHED_UNIQUE_MIN - uniqueCounterparties)
  return remaining > 0
    ? `Complete ${remaining} more unique verified trade${remaining === 1 ? '' : 's'} to unlock a 50% bond.`
    : 'Complete 3 unique verified trades to unlock a 50% bond.'
}

export function allowedBondRatios(tier: ReputationTier): number[] {
  if (tier.name === 'trusted') return [1, 0.5, 0.25]
  if (tier.name === 'established') return [1, 0.5]
  return [1]
}

export function clampBondRatio(requested: number, tier: ReputationTier): number {
  const allowed = allowedBondRatios(tier)
  if (allowed.includes(requested)) return requested
  return tier.bondRatio
}

export function listingReputationAttached(tags: string[][] | undefined): boolean {
  const value = tags?.find((tag) => tag[0] === 'reputation')?.[1]
  if (value === 'off' || value === 'anonymous') return false
  return true
}
