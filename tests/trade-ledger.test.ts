import { describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { sampleListings } from '../src/sandbox/samples'
import { applyLocalAction, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { depositBackCopy, discountDeltaFromSplit, ledgerCostCopy, splitFromDiscount, tradeMilestones } from '../src/lib/tradeLedger'
import type { StoredTrade } from '../src/types'

const listing = sampleListings()[1]

function practice(): StoredTrade {
  const buyer = generateSecretKey()
  const seller = generateSecretKey()
  return createOfferTrade({
    listing,
    tradeId: 'trade_ledger',
    session: null,
    demo: true,
    userRole: 'buyer',
    actors: {
      buyerSecret: bytesToHex(buyer),
      sellerSecret: bytesToHex(seller),
      buyerPubkey: getPublicKey(buyer),
      sellerPubkey: listing.pubkey,
      buyerArkSecret: bytesToHex(generateSecretKey()),
      sellerArkSecret: bytesToHex(generateSecretKey()),
      buyerArkPk: getPublicKey(generateSecretKey()),
      sellerArkPk: getPublicKey(generateSecretKey()),
      buyerTradePubkey: getPublicKey(buyer),
      sellerTradePubkey: getPublicKey(seller),
    },
    buyerLud16: 'maya@strike.me',
    sellerLud16: 'dan@wallet.com',
  })
}

describe('trade ledger copy', () => {
  it('describes buyer and seller cost from the current lock state', () => {
    let stored = practice()
    expect(ledgerCostCopy(stored.trade, 'buyer').primary).toMatch(/item \+ .* refundable deposit = .* to lock/)
    expect(ledgerCostCopy(stored.trade, 'seller').primary).toMatch(/refundable deposit to lock/)

    stored = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.accept', {}).stored
    stored = applyLocalAction(stored, null, 'buyer', 'trade.fund_psbt', { role: 'buyer' }).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.fund_psbt', { role: 'seller' }).stored
    const timeoutAt = (stored.trade.acceptedAt ?? 1) + stored.trade.listing.timeoutSec
    stored = applyLocalAction(stored, null, 'seller', 'trade.fund_finalize', { timeoutAt }).stored

    expect(ledgerCostCopy(stored.trade, 'buyer').primary).toMatch(/locked/)
    expect(ledgerCostCopy(stored.trade, 'seller').primary).toMatch(/deposit locked/)
    expect(depositBackCopy(stored.trade, 'buyer')).toMatch(/maya@strike.me/)
    expect(tradeMilestones(stored.trade).some((item) => item.id === 'locked' && item.status === 'done')).toBe(true)
  })

  it('maps a discount proposal onto a split of the locked total', () => {
    let stored = practice()
    stored = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.accept', {}).stored
    stored = applyLocalAction(stored, null, 'buyer', 'trade.fund_psbt', { role: 'buyer' }).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.fund_psbt', { role: 'seller' }).stored
    const timeoutAt = (stored.trade.acceptedAt ?? 1) + stored.trade.listing.timeoutSec
    stored = applyLocalAction(stored, null, 'seller', 'trade.fund_finalize', { timeoutAt }).stored
    const split = splitFromDiscount(stored.trade, 15000)
    stored = applyLocalAction(stored, null, 'seller', 'trade.split_propose', split).stored
    expect(discountDeltaFromSplit(stored.trade)).toBe(15000)
    expect(tradeMilestones(stored.trade).some((item) => item.id === 'discount' && item.status === 'active')).toBe(true)
  })
})
