import { describe, expect, it } from 'vitest'
import { listingFromEvent, unsignedListingEvent } from '../src/protocol/listing'
import { sampleBtcOffers, sampleListings, sampleListingsForMode } from '../src/sandbox/samples'
import {
  DEFAULT_BTC_BOND_RATIO,
  clampBtcBondRatio,
  isBtcListing,
  listingBtcSide,
  listingPaymentRail,
  listingPublisherRole,
  takerRoleForListing,
} from '../src/lib/btcOffers'
import { LISTING_KIND } from '../src/protocol/constants'

const draft = {
  title: 'Sell BTC · 0.01 BTC · Zelle',
  summary: 'Selling BTC for Zelle',
  description: 'Zelle after deposits lock',
  priceSats: 1_000_000,
  geohash: '',
  location: 'Zelle',
  bondRatio: 0.15,
  timeoutSec: 3600,
  forfeit: 'opensats@npub.cash',
  expirationHours: 24,
  image: '/listings/btc.svg',
  category: 'btc',
  market: 'btc' as const,
  btcSide: 'sell' as const,
  paymentRail: 'zelle' as const,
  premiumPct: 2.5,
  fiatMinUsd: 50,
  fiatMaxUsd: 200,
}

describe('BTC offer listings', () => {
  it('publishes kind 30402 offers tagged apart from goods listings', () => {
    const unsigned = unsignedListingEvent(draft, '22'.repeat(32))
    expect(unsigned.kind).toBe(LISTING_KIND)
    expect(unsigned.tags.some((tag) => tag[0] === 't' && tag[1] === 'bfire')).toBe(true)
    expect(unsigned.tags.some((tag) => tag[0] === 't' && tag[1] === 'bfire-btc')).toBe(true)
    expect(unsigned.tags.some((tag) => tag[0] === 't' && tag[1] === 'zelle')).toBe(true)
    expect(unsigned.tags.some((tag) => tag[0] === 'rail' && tag[1] === 'zelle')).toBe(true)
    expect(unsigned.tags.some((tag) => tag[0] === 'side' && tag[1] === 'sell')).toBe(true)
    expect(unsigned.tags.some((tag) => tag[0] === '-')).toBe(false)
  })

  it('parses BTC offer fields from a listing event', () => {
    const listing = listingFromEvent({
      id: '11'.repeat(32),
      pubkey: '22'.repeat(32),
      created_at: Math.floor(Date.now() / 1000),
      kind: LISTING_KIND,
      tags: unsignedListingEvent(draft, '22'.repeat(32)).tags,
      content: draft.description,
      sig: '33'.repeat(32),
    })
    expect(listing).toBeTruthy()
    expect(isBtcListing(listing)).toBe(true)
    expect(listingBtcSide(listing!)).toBe('sell')
    expect(listingPaymentRail(listing!)).toBe('zelle')
    expect(listing?.premiumPct).toBe(2.5)
    expect(listing?.bondRatio).toBe(0.15)
    expect(listing?.fiatMinUsd).toBe(50)
  })

  it('keeps goods sample listings off the BTC market and ships practice BTC offers', () => {
    expect(sampleListings().every((item) => !isBtcListing(item))).toBe(true)
    const offers = sampleBtcOffers()
    expect(offers.length).toBeGreaterThanOrEqual(2)
    expect(offers.every((item) => isBtcListing(item))).toBe(true)
    expect(offers.some((item) => listingPaymentRail(item) === 'zelle')).toBe(true)
    expect(sampleListingsForMode(true).some((item) => isBtcListing(item))).toBe(true)
    expect(sampleListingsForMode(false)).toEqual([])
  })

  it('defaults BTC bonds to 15% and clamps the P2P range', () => {
    expect(DEFAULT_BTC_BOND_RATIO).toBe(0.15)
    expect(clampBtcBondRatio(0.01)).toBe(0.05)
    expect(clampBtcBondRatio(1.4)).toBe(1)
    expect(clampBtcBondRatio(0.15)).toBe(0.15)
  })

  it('treats a Buy BTC poster as the buyer when a counterparty takes the offer', () => {
    const buy = sampleBtcOffers().find((item) => item.btcSide === 'buy')
    const sell = sampleBtcOffers().find((item) => item.btcSide === 'sell')
    expect(buy && listingPublisherRole(buy)).toBe('buyer')
    expect(buy && takerRoleForListing(buy)).toBe('seller')
    expect(sell && listingPublisherRole(sell)).toBe('seller')
    expect(sell && takerRoleForListing(sell)).toBe('buyer')
  })
})
