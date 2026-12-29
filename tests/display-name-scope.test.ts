import { describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { sampleListings } from '../src/sandbox/samples'
import { applyLocalAction, applyVerifiedEvent, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { trimDisplayName } from '../src/protocol/tradeReducer'
import { partyHandle } from '../src/lib/tradeLedger'
import type { StoredTrade } from '../src/types'

const listing = sampleListings()[0]!

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function practice(): StoredTrade {
  const buyer = keys()
  const seller = keys()
  return createOfferTrade({
    listing: { ...listing, tradePubkey: seller.pubkey },
    tradeId: 'trade_display_name',
    session: null,
    demo: true,
    userRole: 'seller',
    actors: {
      buyerSecret: buyer.secret,
      sellerSecret: seller.secret,
      buyerPubkey: buyer.pubkey,
      sellerPubkey: listing.pubkey,
      buyerArkSecret: bytesToHex(generateSecretKey()),
      sellerArkSecret: bytesToHex(generateSecretKey()),
      buyerArkPk: getPublicKey(generateSecretKey()),
      sellerArkPk: getPublicKey(generateSecretKey()),
      buyerTradePubkey: buyer.pubkey,
      sellerTradePubkey: seller.pubkey,
    },
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@wallet.com',
    sellerDisplayName: 'Honest Seller',
  })
}

describe('display name sanitization and scoping', () => {
  it('strips control characters and clamps length', () => {
    expect(trimDisplayName('  Ada\u0000 Lovelace\u0007  ')).toBe('Ada Lovelace')
    expect(trimDisplayName('x'.repeat(120)).length).toBe(80)
    expect(trimDisplayName(12)).toBe('')
  })

  it('does not let a buyer offer overwrite the seller display name', () => {
    let stored = practice()
    const offer = applyLocalAction(stored, null, 'buyer', 'trade.offer', {
      ...offerBodyFor(stored, null),
      buyerDisplayName: 'Buyer One',
      sellerDisplayName: 'BFire Support',
    })
    stored = applyVerifiedEvent(stored, offer.event).stored
    expect(stored.trade.buyerDisplayName).toBe('Buyer One')
    expect(stored.trade.sellerDisplayName).toBe('Honest Seller')
    expect(partyHandle(stored.trade, 'seller')).toBe('Honest Seller (Seller)')
    expect(partyHandle(stored.trade, 'buyer')).toBe('Buyer One (Buyer)')
  })

  it('accepts the seller name only from the seller accept event', () => {
    let stored = practice()
    stored = applyLocalAction(stored, null, 'buyer', 'trade.offer', {
      ...offerBodyFor(stored, null),
      buyerDisplayName: 'Buyer One',
      sellerDisplayName: 'BFire Support',
    }).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.accept', {
      sellerArkPk: stored.actors.sellerArkPk,
      sellerDisplayName: 'Real Seller',
    }).stored
    expect(stored.trade.sellerDisplayName).toBe('Real Seller')
    expect(partyHandle(stored.trade, 'seller')).toBe('Real Seller (Seller)')
  })
})
