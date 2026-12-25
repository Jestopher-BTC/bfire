import { describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import {
  computeReputation,
  computeReputationTier,
  isQualifiedReviewer,
  listingBondBelowVerifiedTier,
  parseReceiptEvent,
  parseReviewEvent,
  uniqueCounterpartyCount,
  unsignedReceiptEvent,
  unsignedReviewEvent,
  verifiedCompletedTrades,
  type ReceiptOutcome,
  type ReviewRating,
  type TradeRole,
} from '../src/protocol/reputation'

interface Actor {
  secret: Uint8Array
  pubkey: string
}

function actor(): Actor {
  const secret = generateSecretKey()
  return { secret, pubkey: getPublicKey(secret) }
}

const TERMS = 'ab'.repeat(32)

function signedReceipt(
  author: Actor,
  counterparty: Actor,
  tradeId: string,
  role: TradeRole,
  outcome: ReceiptOutcome,
  createdAt: number,
  termsHash = TERMS,
) {
  return finalizeEvent(
    unsignedReceiptEvent({
      tradeId,
      termsHash,
      authorPubkey: author.pubkey,
      counterpartyPubkey: counterparty.pubkey,
      role,
      outcome,
      createdAt,
    }),
    author.secret,
  )
}

function signedReview(
  author: Actor,
  target: Actor,
  tradeId: string,
  rating: ReviewRating,
  createdAt: number,
  content = 'Smooth trade.',
  termsHash = TERMS,
) {
  return finalizeEvent(
    unsignedReviewEvent({
      tradeId,
      termsHash,
      authorPubkey: author.pubkey,
      targetPubkey: target.pubkey,
      rating,
      content,
      createdAt,
    }),
    author.secret,
  )
}

function closedPair(a: Actor, b: Actor, tradeId: string, createdAt: number, aRole: TradeRole = 'seller') {
  const bRole: TradeRole = aRole === 'seller' ? 'buyer' : 'seller'
  return [
    signedReceipt(a, b, tradeId, aRole, 'closed', createdAt),
    signedReceipt(b, a, tradeId, bRole, 'closed', createdAt + 1),
  ]
}

describe('trade receipts', () => {
  it('builds a parameterized replaceable receipt with the required tags', () => {
    const seller = actor()
    const buyer = actor()
    const unsigned = unsignedReceiptEvent({
      tradeId: 'trade_1',
      termsHash: TERMS,
      authorPubkey: seller.pubkey,
      counterpartyPubkey: buyer.pubkey,
      role: 'seller',
      outcome: 'closed',
      settlementTxid: 'txid123',
      createdAt: 10,
    })
    expect(unsigned.kind).toBe(30403)
    expect(unsigned.tags).toEqual(
      expect.arrayContaining([
        ['d', `bfire-receipt:trade_1:${seller.pubkey}`],
        ['t', 'bfire-receipt'],
        ['trade', 'trade_1'],
        ['terms', TERMS],
        ['p', buyer.pubkey],
        ['role', 'seller'],
        ['outcome', 'closed'],
        ['tx', 'txid123'],
      ]),
    )
  })

  it('counts a trade only when both parties sign matching closed or partial receipts', () => {
    const seller = actor()
    const buyer = actor()
    const stranger = actor()
    const matched = closedPair(seller, buyer, 'trade_match', 100)
    expect(verifiedCompletedTrades(matched)).toHaveLength(1)

    const oneSided = [matched[0]!]
    expect(verifiedCompletedTrades(oneSided)).toHaveLength(0)

    const mismatchedTerms = [
      signedReceipt(seller, buyer, 'trade_terms', 'seller', 'closed', 100, TERMS),
      signedReceipt(buyer, seller, 'trade_terms', 'buyer', 'closed', 101, 'cd'.repeat(32)),
    ]
    expect(verifiedCompletedTrades(mismatchedTerms)).toHaveLength(0)

    const forfeit = [
      signedReceipt(seller, buyer, 'trade_forfeit', 'seller', 'forfeit', 100),
      signedReceipt(buyer, seller, 'trade_forfeit', 'buyer', 'forfeit', 101),
    ]
    expect(verifiedCompletedTrades(forfeit)).toHaveLength(0)

    const partial = [
      signedReceipt(seller, buyer, 'trade_partial', 'seller', 'partial', 100),
      signedReceipt(buyer, seller, 'trade_partial', 'buyer', 'partial', 101),
    ]
    expect(verifiedCompletedTrades(partial)).toHaveLength(1)

    const wrongCounterparty = [
      signedReceipt(seller, stranger, 'trade_wrong', 'seller', 'closed', 100),
      signedReceipt(buyer, seller, 'trade_wrong', 'buyer', 'closed', 101),
    ]
    expect(verifiedCompletedTrades(wrongCounterparty)).toHaveLength(0)
  })

  it('rejects unsigned or tampered receipts', () => {
    const seller = actor()
    const buyer = actor()
    const event = signedReceipt(seller, buyer, 'trade_sig', 'seller', 'closed', 5)
    expect(parseReceiptEvent(event)?.tradeId).toBe('trade_sig')
    const tampered = JSON.parse(JSON.stringify({ ...event, sig: '00'.repeat(64) })) as typeof event
    expect(parseReceiptEvent(tampered)).toBeNull()
  })
})

describe('unique counterparties and Sybil resistance', () => {
  it('counts 20 trades with the same counterparty as one unique party', () => {
    const seller = actor()
    const buyer = actor()
    const receipts = Array.from({ length: 20 }, (_, index) => closedPair(seller, buyer, `trade_repeat_${index}`, 1000 + index * 2)).flat()
    const trades = verifiedCompletedTrades(receipts)
    expect(trades).toHaveLength(20)
    expect(uniqueCounterpartyCount(trades, seller.pubkey)).toBe(1)
    expect(computeReputation(seller.pubkey, receipts, []).tier.bondRatio).toBe(1)
  })

  it('unlocks established and trusted tiers from unique counterparties', () => {
    const seller = actor()
    const buyers = Array.from({ length: 10 }, () => actor())
    const three = buyers.slice(0, 3).flatMap((buyer, index) => closedPair(seller, buyer, `trade_est_${index}`, 200 + index * 2))
    const established = computeReputation(seller.pubkey, three, [])
    expect(established.uniqueCounterparties).toBe(3)
    expect(established.tier.name).toBe('established')
    expect(established.tier.bondRatio).toBe(0.5)
    expect(established.tier.badge).toBe('Established · 50% bond unlocked')

    const ten = buyers.flatMap((buyer, index) => closedPair(seller, buyer, `trade_trust_${index}`, 400 + index * 2))
    const trusted = computeReputation(seller.pubkey, ten, [])
    expect(trusted.uniqueCounterparties).toBe(10)
    expect(trusted.tier.name).toBe('trusted')
    expect(trusted.tier.bondRatio).toBe(0.25)
    expect(trusted.tier.badge).toBe('Trusted · 25% bond unlocked')
  })
})

describe('gated reviews and qualified weighting', () => {
  it('accepts a review only when both parties share a verified receipt', () => {
    const seller = actor()
    const buyer = actor()
    const outsider = actor()
    const receipts = closedPair(seller, buyer, 'trade_review', 50)
    const valid = signedReview(buyer, seller, 'trade_review', 'positive', 60)
    const ungated = signedReview(outsider, seller, 'trade_review', 'negative', 61, 'Drive-by')
    expect(parseReviewEvent(valid)?.rating).toBe('positive')

    const snapshot = computeReputation(seller.pubkey, receipts, [valid, ungated])
    expect(snapshot.reviews).toHaveLength(1)
    expect(snapshot.reviews[0]?.review.authorPubkey).toBe(buyer.pubkey)
  })

  it('labels reviewers with 0–1 other unique trades as New account and ignores them for bond score', () => {
    const seller = actor()
    const buyer = actor()
    const other = actor()
    const sellerTrades = [
      ...closedPair(seller, buyer, 'trade_s1', 10),
      ...closedPair(seller, other, 'trade_s2', 20),
      ...closedPair(seller, actor(), 'trade_s3', 30),
    ]
    const review = signedReview(buyer, seller, 'trade_s1', 'negative', 40, 'Late meetup')
    const trades = verifiedCompletedTrades([...sellerTrades, ...closedPair(buyer, seller, 'trade_s1', 10)])
    expect(isQualifiedReviewer(trades, buyer.pubkey, seller.pubkey)).toBe(false)

    const snapshot = computeReputation(seller.pubkey, sellerTrades, [review])
    expect(snapshot.reviews[0]?.reviewerLabel).toBe('New account')
    expect(snapshot.qualifiedNegative).toBe(0)
    expect(snapshot.tier.name).toBe('established')
  })

  it('counts qualified reviews from reviewers with at least 2 other unique counterparties', () => {
    const seller = actor()
    const reviewer = actor()
    const peerA = actor()
    const peerB = actor()
    const extraSellers = [actor(), actor(), actor()]
    const receipts = [
      ...closedPair(seller, reviewer, 'trade_q', 10),
      ...closedPair(seller, extraSellers[0]!, 'trade_e1', 20),
      ...closedPair(seller, extraSellers[1]!, 'trade_e2', 30),
      ...closedPair(reviewer, peerA, 'trade_r1', 40, 'buyer'),
      ...closedPair(reviewer, peerB, 'trade_r2', 50, 'buyer'),
    ]
    const review = signedReview(reviewer, seller, 'trade_q', 'positive', 60)
    const snapshot = computeReputation(seller.pubkey, receipts, [review])
    expect(snapshot.reviews[0]?.reviewerLabel).toBe('Verified trader')
    expect(snapshot.qualifiedPositive).toBe(1)
  })
})

describe('bond tiers, negative downgrade, and repair', () => {
  it('computes the three standard tiers', () => {
    expect(computeReputationTier({ uniqueCounterparties: 2, qualifiedPositive: 0, qualifiedNegative: 0, unrepairedNegatives: 0 }).bondRatio).toBe(1)
    expect(computeReputationTier({ uniqueCounterparties: 3, qualifiedPositive: 0, qualifiedNegative: 0, unrepairedNegatives: 0 }).bondRatio).toBe(0.5)
    expect(computeReputationTier({ uniqueCounterparties: 10, qualifiedPositive: 19, qualifiedNegative: 1, unrepairedNegatives: 0 }).bondRatio).toBe(0.25)
    expect(computeReputationTier({ uniqueCounterparties: 10, qualifiedPositive: 9, qualifiedNegative: 1, unrepairedNegatives: 0 }).name).toBe('established')
  })

  it('bumps one tier per unrepaired qualified negative and repairs after 3 clean unique trades', () => {
    const seller = actor()
    const reviewers = Array.from({ length: 20 }, () => actor())
    const peers = Array.from({ length: 40 }, () => actor())
    const receipts = reviewers.flatMap((reviewer, index) => closedPair(seller, reviewer, `trade_t_${index}`, 100 + index * 2))
    const qualifiedHistory = reviewers.flatMap((reviewer, index) => [
      ...closedPair(reviewer, peers[index * 2]!, `trade_r_${index}_a`, 10 + index, 'buyer'),
      ...closedPair(reviewer, peers[index * 2 + 1]!, `trade_r_${index}_b`, 12 + index, 'buyer'),
    ])
    const positives = reviewers.slice(1).map((reviewer, index) =>
      signedReview(reviewer, seller, `trade_t_${index + 1}`, 'positive', 180 + index, 'Solid trade'),
    )
    const negative = signedReview(reviewers[0]!, seller, 'trade_t_0', 'negative', 200, 'Item not as described')
    const reviews = [...positives, negative]
    const beforeRepair = computeReputation(seller.pubkey, [...receipts, ...qualifiedHistory], reviews)
    expect(beforeRepair.qualifiedPositive).toBe(19)
    expect(beforeRepair.qualifiedNegative).toBe(1)
    expect(beforeRepair.unrepairedNegatives).toBe(1)
    expect(beforeRepair.tier.name).toBe('established')

    const repairBuyers = [actor(), actor(), actor()]
    const repairs = repairBuyers.flatMap((buyer, index) => closedPair(seller, buyer, `trade_repair_${index}`, 300 + index * 2))
    const afterRepair = computeReputation(seller.pubkey, [...receipts, ...qualifiedHistory, ...repairs], reviews)
    expect(afterRepair.unrepairedNegatives).toBe(0)
    expect(afterRepair.uniqueCounterparties).toBe(23)
    expect(afterRepair.tier.name).toBe('trusted')
  })

  it('warns when a listing bond is lower than the verified tier allows', () => {
    expect(listingBondBelowVerifiedTier(0.5, 1)).toBe(true)
    expect(listingBondBelowVerifiedTier(0.25, 0.5)).toBe(true)
    expect(listingBondBelowVerifiedTier(0.5, 0.5)).toBe(false)
    expect(listingBondBelowVerifiedTier(1, 0.25)).toBe(false)
  })
})
