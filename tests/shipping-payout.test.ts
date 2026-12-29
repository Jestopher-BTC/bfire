import { describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { sampleListings } from '../src/sandbox/samples'
import { applyLocalAction, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { SHIPPING_ZONE_MAX_LEN, shippingZoneFromBody, trimShippingZone } from '../src/protocol/offerTerms'
import { computePayoff, isValidSplitPayout } from '../src/protocol/payoff'
import { assertSettleableSplit } from '../src/ark/liveTerms'
import type { StoredTrade } from '../src/types'

const listing = { ...sampleListings()[0]!, fulfillment: 'both' as const }

function practiceTrade(): StoredTrade {
  const buyer = generateSecretKey()
  const seller = generateSecretKey()
  return createOfferTrade({
    listing: { ...listing, tradePubkey: getPublicKey(seller), pubkey: getPublicKey(seller) },
    tradeId: 'trade_shipping_payout',
    session: null,
    demo: true,
    userRole: 'buyer',
    actors: {
      buyerSecret: bytesToHex(buyer),
      sellerSecret: bytesToHex(seller),
      buyerPubkey: getPublicKey(buyer),
      sellerPubkey: getPublicKey(seller),
      buyerArkSecret: bytesToHex(generateSecretKey()),
      sellerArkSecret: bytesToHex(generateSecretKey()),
      buyerArkPk: getPublicKey(generateSecretKey()),
      sellerArkPk: getPublicKey(generateSecretKey()),
      buyerTradePubkey: getPublicKey(buyer),
      sellerTradePubkey: getPublicKey(seller),
    },
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@wallet.com',
  })
}

function lock(stored: StoredTrade): StoredTrade {
  let next = applyLocalAction(stored, null, 'seller', 'trade.accept', {}).stored
  next = applyLocalAction(next, null, 'buyer', 'trade.fund_psbt', { role: 'buyer' }).stored
  next = applyLocalAction(next, null, 'seller', 'trade.fund_psbt', { role: 'seller' }).stored
  const timeoutAt = (next.trade.acceptedAt ?? 1) + next.trade.listing.timeoutSec
  return applyLocalAction(next, null, 'seller', 'trade.fund_finalize', { timeoutAt }).stored
}

describe('trade.offer shippingZone', () => {
  it('stores a trimmed delivery zone and leaves termsHash unchanged', () => {
    const stored = practiceTrade()
    const without = applyLocalAction(
      stored,
      null,
      'buyer',
      'trade.offer',
      offerBodyFor(stored, null, { method: 'delivery' }),
    ).stored
    const withZone = applyLocalAction(
      stored,
      null,
      'buyer',
      'trade.offer',
      offerBodyFor(stored, null, { method: 'delivery', shippingZone: '  90210, CA, US  ' }),
    ).stored
    expect(withZone.trade.shippingZone).toBe('90210, CA, US')
    expect(withZone.trade.termsHash).toBe(without.trade.termsHash)
    expect(withZone.events?.[0]?.envelope.body.shippingZone).toBe('90210, CA, US')
  })

  it('caps shippingZone at 120 characters and ignores it for meetup or pickup', () => {
    expect(trimShippingZone(`  ${'x'.repeat(140)}  `)).toHaveLength(SHIPPING_ZONE_MAX_LEN)
    expect(shippingZoneFromBody({ shippingZone: 'Austin, TX' }, 'meetup')).toBe('')
    const stored = practiceTrade()
    const meetup = applyLocalAction(
      stored,
      null,
      'buyer',
      'trade.offer',
      { ...offerBodyFor(stored, null, { method: 'meetup' }), shippingZone: 'Austin, TX' },
    ).stored
    expect(meetup.trade.shippingZone).toBeFalsy()
    expect(meetup.trade.offerMethod).toBe('meetup')
    const long = applyLocalAction(
      stored,
      null,
      'buyer',
      'trade.offer',
      offerBodyFor(stored, null, { method: 'delivery', shippingZone: `  ${'Z'.repeat(140)}  ` }),
    ).stored
    expect(long.trade.shippingZone).toHaveLength(SHIPPING_ZONE_MAX_LEN)
  })

  it('keeps older offers without shippingZone working', () => {
    const stored = practiceTrade()
    const body = offerBodyFor(stored, null, { method: 'delivery' })
    expect(body).not.toHaveProperty('shippingZone')
    const offered = applyLocalAction(stored, null, 'buyer', 'trade.offer', body).stored
    expect(offered.trade.stage).toBe('offered')
    expect(offered.trade.shippingZone).toBeFalsy()
  })
})

describe('trade.split_propose payout adjustments', () => {
  it('shifts sats from the buyer bond to the seller and accepts the split', () => {
    const started = practiceTrade()
    let stored = lock(applyLocalAction(started, null, 'buyer', 'trade.offer', offerBodyFor(started, null)).stored)
    const extra = 2_000
    const buyerSats = stored.trade.payoff.happy.buyer - extra
    const sellerSats = stored.trade.payoff.happy.seller + extra
    stored = applyLocalAction(stored, null, 'seller', 'trade.split_propose', { buyerSats, sellerSats }).stored
    expect(stored.trade.splitRequest).toMatchObject({ buyerSats, sellerSats })
    stored = applyLocalAction(stored, null, 'buyer', 'trade.split_accept').stored
    expect(stored.trade.stage).toBe('partial')
    expect(stored.trade.payoff.partial).toMatchObject({ buyer: buyerSats, seller: sellerSats })
  })

  it('rejects adjustments that exceed the locked pot or the buyer bond', () => {
    const started = practiceTrade()
    const stored = lock(
      applyLocalAction(started, null, 'buyer', 'trade.offer', offerBodyFor(started, null)).stored,
    )
    const payoff = stored.trade.payoff
    const overPot = applyLocalAction(stored, null, 'seller', 'trade.split_propose', {
      buyerSats: payoff.happy.buyer,
      sellerSats: payoff.happy.seller + 1,
    }).stored
    expect(overPot.trade.splitRequest).toBeNull()
    const overBond = applyLocalAction(stored, null, 'seller', 'trade.split_propose', {
      buyerSats: -1,
      sellerSats: payoff.totalLocked + 1,
    }).stored
    expect(overBond.trade.splitRequest).toBeNull()
    expect(isValidSplitPayout(payoff.priceSats, payoff.bondRatio, payoff.happy.buyer - payoff.buyerBond - 1, payoff.happy.seller + payoff.buyerBond + 1)).toBe(false)
  })

  it('preserves partial refunds from seller to buyer', () => {
    const started = practiceTrade()
    let stored = lock(
      applyLocalAction(started, null, 'buyer', 'trade.offer', offerBodyFor(started, null)).stored,
    )
    const delta = 5_000
    const buyerSats = stored.trade.payoff.happy.buyer + delta
    const sellerSats = stored.trade.payoff.happy.seller - delta
    stored = applyLocalAction(stored, null, 'buyer', 'trade.split_propose', { buyerSats, sellerSats }).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.split_accept').stored
    expect(stored.trade.stage).toBe('partial')
    expect(stored.trade.payoff.partial?.buyer).toBe(buyerSats)
    expect(stored.trade.payoff.partial?.seller).toBe(sellerSats)
  })

  it('lets a live split pay the seller extra from the buyer bond, and still refuses a full refund', () => {
    const payoff = computePayoff(listing.priceSats, listing.bondRatio)
    expect(() => assertSettleableSplit(listing, payoff.happy.buyer - 2_000)).not.toThrow()
    expect(() => assertSettleableSplit(listing, 0)).not.toThrow()
    expect(() => assertSettleableSplit(listing, payoff.buyerLock)).toThrow()
  })
})

describe('trade.delivery_info gate', () => {
  it('rejects delivery details before deposits lock', () => {
    const started = practiceTrade()
    let stored = applyLocalAction(
      started,
      null,
      'buyer',
      'trade.offer',
      offerBodyFor(started, null, { method: 'delivery', shippingZone: '90210, CA, US' }),
    ).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.accept', {}).stored
    const blocked = applyLocalAction(stored, null, 'buyer', 'trade.delivery_info', {
      mode: 'ship',
      details: '12 Market Street',
    }).stored
    expect(blocked.trade.deliveryReady).toBeFalsy()
    expect(blocked.trade.deliveryDetails).toBeFalsy()
    expect(blocked.trade.stage).toBe('accepted')
  })
})
