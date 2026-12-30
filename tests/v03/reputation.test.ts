import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { describe, expect, it } from 'vitest'
import {
  REPUTATION_IDENTITY_TYPE,
  REPUTATION_RECEIPT_KIND,
  REPUTATION_REVIEW_KIND,
  parseIdentity,
  parseReceiptEvent,
  parseReviewEvent,
  parseReviews,
  reputationExtError,
  reputationListingOn,
  reviewCounts,
  unsignedReceiptEvent,
  unsignedReviewEvent,
  verifiedCompletedTrades,
} from '../../src/protocol/v03/reputation'
import { RECEIPT_KIND, REVIEW_KIND } from '../../src/protocol/reputation'
import { createTradeRumor, openTradeWrap, wrapTradeRumor } from '../../src/protocol/v03/transport'
import type { TradeMessage } from '../../src/protocol/v03/types'
import { NOW } from './world'

interface Actor { secret: Uint8Array; pubkey: string }
const actor = (): Actor => {
  const secret = generateSecretKey()
  return { secret, pubkey: getPublicKey(secret) }
}

const buyer = actor()
const seller = actor()
const stranger = actor()
const buyerTrade = actor()
const sellerTrade = actor()
const tradeId = 'aa'.repeat(32)
const terms = 'bb'.repeat(32)
const listing = `30402:${seller.pubkey}:bitaxe-601`

function signedReceipt(
  author: Actor,
  counterparty: Actor,
  role: 'buyer' | 'seller',
  outcome: 'settled' | 'expired' = 'settled',
  createdAt = NOW,
  over: Partial<Parameters<typeof unsignedReceiptEvent>[0]> = {},
) {
  return finalizeEvent(
    unsignedReceiptEvent({
      tradeId, terms, author: author.pubkey, counterparty: counterparty.pubkey, role, outcome, listing, createdAt, ...over,
    }),
    author.secret,
  )
}

function signedReview(author: Actor, target: Actor, content = 'On time.', createdAt = NOW) {
  return finalizeEvent(
    unsignedReviewEvent({ tradeId, terms, author: author.pubkey, target: target.pubkey, rating: 'positive', content, createdAt }),
    author.secret,
  )
}

describe('reputation/1', () => {
  it('uses new kinds, round-trips a matched pair, and stays off the v0.2 kinds', () => {
    expect(REPUTATION_RECEIPT_KIND).not.toBe(30403)
    expect(REPUTATION_RECEIPT_KIND).not.toBe(RECEIPT_KIND)
    expect(REPUTATION_REVIEW_KIND).not.toBe(REVIEW_KIND)
    const buyerReceipt = signedReceipt(buyer, seller, 'buyer')
    const sellerReceipt = signedReceipt(seller, buyer, 'seller')
    expect(parseReceiptEvent(buyerReceipt).ok).toBe(true)
    expect(parseReceiptEvent(sellerReceipt).ok).toBe(true)
    expect(verifiedCompletedTrades([buyerReceipt, sellerReceipt])).toEqual([
      { tradeId, terms, buyer: buyer.pubkey, seller: seller.pubkey, completedAt: NOW },
    ])
    expect(buyerReceipt.content).toBe('')
    expect(JSON.stringify(buyerReceipt)).not.toContain('Market Street')
    expect(JSON.stringify(buyerReceipt)).not.toContain(buyerTrade.pubkey)
  })

  it('rejects a bad signature, the wrong kind, unknown tags, PII and a self receipt', () => {
    const good = signedReceipt(buyer, seller, 'buyer')
    const forged = JSON.parse(JSON.stringify(good)) as typeof good
    forged.sig = '00'.repeat(64)
    expect(parseReceiptEvent(forged).ok).toBe(false)
    expect(parseReceiptEvent({ ...JSON.parse(JSON.stringify(good)), kind: 30403 }).ok).toBe(false)
    const extra = finalizeEvent({ ...unsignedReceiptEvent({
      tradeId, terms, author: buyer.pubkey, counterparty: seller.pubkey, role: 'buyer', outcome: 'settled', listing, createdAt: NOW,
    }), tags: [...unsignedReceiptEvent({
      tradeId, terms, author: buyer.pubkey, counterparty: seller.pubkey, role: 'buyer', outcome: 'settled', listing, createdAt: NOW,
    }).tags, ['address', '14 Market Street']] }, buyer.secret)
    expect(parseReceiptEvent(extra).ok).toBe(false)
    const pictured = finalizeEvent({
      ...unsignedReceiptEvent({
        tradeId, terms, author: buyer.pubkey, counterparty: seller.pubkey, role: 'buyer', outcome: 'settled', listing, createdAt: NOW,
      }),
      content: 'data:image/jpeg;base64,aaaa',
    }, buyer.secret)
    expect(parseReceiptEvent(pictured).ok).toBe(false)
    expect(parseReceiptEvent(signedReceipt(buyer, buyer, 'buyer')).ok).toBe(false)
    expect(parseReceiptEvent(signedReceipt(stranger, buyer, 'seller')).ok).toBe(false)
  })

  it('counts a trade only when both settled receipts match, and keeps the latest replaceable event', () => {
    const buyerReceipt = signedReceipt(buyer, seller, 'buyer')
    expect(verifiedCompletedTrades([buyerReceipt])).toEqual([])
    expect(verifiedCompletedTrades([buyerReceipt, signedReceipt(seller, buyer, 'seller', 'expired')])).toEqual([])
    expect(verifiedCompletedTrades([buyerReceipt, signedReceipt(stranger, buyer, 'seller')])).toEqual([])
    const older = signedReceipt(buyer, seller, 'buyer', 'settled', NOW)
    const newer = signedReceipt(buyer, seller, 'buyer', 'settled', NOW + 10)
    const sellerReceipt = signedReceipt(seller, buyer, 'seller')
    expect(verifiedCompletedTrades([older, newer, sellerReceipt])).toHaveLength(1)
    expect(verifiedCompletedTrades([sellerReceipt, newer, older])).toEqual(verifiedCompletedTrades([older, newer, sellerReceipt]))
  })

  it('gates reviews to a verified pair and rejects oversized or self reviews', () => {
    const trades = verifiedCompletedTrades([signedReceipt(buyer, seller, 'buyer'), signedReceipt(seller, buyer, 'seller')])
    const review = parseReviewEvent(signedReview(buyer, seller))
    expect(review.ok).toBe(true)
    expect(review.ok && reviewCounts(review.value, trades)).toBe(true)
    expect(review.ok && reviewCounts(review.value, [])).toBe(false)
    expect(parseReviewEvent(signedReview(buyer, buyer)).ok).toBe(false)
    expect(parseReviewEvent(signedReview(buyer, seller, 'a'.repeat(281))).ok).toBe(false)
    expect(parseReviewEvent({ ...signedReview(buyer, seller), kind: 30404 }).ok).toBe(false)
    const strangerReview = parseReviewEvent(signedReview(stranger, seller))
    expect(strangerReview.ok && reviewCounts(strangerReview.value, trades)).toBe(false)
    expect(parseReviews([signedReview(buyer, seller, 'first', NOW), signedReview(buyer, seller, 'second', NOW + 1)])[0]?.content).toBe('second')
  })

  it('binds identity keys in a private message and keeps that key out of the wrap', () => {
    const rumor = createTradeRumor({
      secret: buyerTrade.secret, recipient: sellerTrade.pubkey, createdAt: NOW, type: REPUTATION_IDENTITY_TYPE,
      trade: tradeId, re: tradeId, body: { key: buyer.pubkey },
    })
    const wrap = wrapTradeRumor({ rumor, secret: buyerTrade.secret, recipient: sellerTrade.pubkey, keepUntil: NOW, now: NOW })
    expect(JSON.stringify(wrap)).not.toContain(buyer.pubkey)
    const opened = openTradeWrap(wrap, sellerTrade.secret, sellerTrade.pubkey)!
    const parties = { buyer: buyerTrade.pubkey, seller: sellerTrade.pubkey, tradeId, sellerIdentity: seller.pubkey }
    expect(parseIdentity(opened, parties)).toMatchObject({ ok: true, value: { role: 'buyer', key: buyer.pubkey } })
    const sellerMsg: TradeMessage = { ...opened, author: sellerTrade.pubkey, recipient: buyerTrade.pubkey, body: { key: seller.pubkey } }
    expect(parseIdentity(sellerMsg, parties).ok).toBe(true)
    expect(parseIdentity({ ...sellerMsg, body: { key: stranger.pubkey } }, parties).ok).toBe(false)
    expect(parseIdentity({ ...opened, body: { key: buyerTrade.pubkey } }, parties).ok).toBe(false)
    expect(reputationExtError({ buyer: buyer.pubkey, seller: seller.pubkey }, listing)).toBeNull()
    expect(reputationExtError({ buyer: buyer.pubkey, seller: stranger.pubkey }, listing)).toContain('listing key')
    expect(reputationListingOn([['reputation', 'off']])).toBe(false)
    expect(reputationListingOn([])).toBe(true)
  })
})
