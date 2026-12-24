import { describe, expect, it } from 'vitest'
import { getPublicKey } from 'nostr-tools/pure'
import { hexToBytes } from '../src/lib/bytes'
import { isOwnListing, tradesForListing } from '../src/lib/listingOwnership'
import { buildListingEvent, listingFromEvent } from '../src/protocol/listing'
import { sampleListings } from '../src/sandbox/samples'
import type { Listing, StoredTrade } from '../src/types'

const sellerSecret = 'aa'.repeat(32)
const sellerPubkey = getPublicKey(hexToBytes(sellerSecret))
const otherPubkey = getPublicKey(hexToBytes('bb'.repeat(32)))

function signedListing(d = 'seller-camera'): Listing {
  const event = buildListingEvent(
    {
      d,
      title: 'Seller camera',
      summary: 'Seller camera',
      description: 'Listed by the current seller',
      priceSats: 24000,
      geohash: '9q8yy',
      location: 'San Francisco',
      bondRatio: 1,
      timeoutSec: 3600,
      forfeit: 'opensats@npub.cash',
      expirationHours: 24,
      image: '/listings/camera.svg',
      category: 'goods',
    },
    sellerSecret,
  )
  const listing = listingFromEvent(event, false)
  if (!listing) throw new Error('signed listing failed to parse')
  return listing
}

function storedTrade(listing: Listing, id: string): StoredTrade {
  return {
    id,
    demo: true,
    userRole: 'seller',
    trade: { listing } as StoredTrade['trade'],
    actors: {
      buyerSecret: '',
      sellerSecret: '',
      buyerPubkey: otherPubkey,
      sellerPubkey: listing.pubkey,
      buyerArkSecret: '',
      sellerArkSecret: '',
      buyerArkPk: '',
      sellerArkPk: '',
    },
  }
}

describe('isOwnListing', () => {
  it('treats a matching session pubkey as the seller', () => {
    const listing = signedListing()
    expect(listing.pubkey).toBe(sellerPubkey)
    expect(isOwnListing(listing, sellerPubkey)).toBe(true)
  })

  it('keeps a different pubkey on the buyer view', () => {
    const listing = signedListing()
    expect(isOwnListing(listing, otherPubkey)).toBe(false)
    expect(isOwnListing(listing, null)).toBe(false)
    expect(isOwnListing(listing, '')).toBe(false)
  })

  it('keeps built-in Practice demo listings buyable', () => {
    const samples = sampleListings()
    expect(samples.length).toBeGreaterThan(0)
    for (const listing of samples) {
      expect(listing.sample).toBe(true)
      expect(listing.pubkey).toBeTruthy()
      expect(listing.pubkey).not.toBe(sellerPubkey)
      expect(isOwnListing(listing, sellerPubkey)).toBe(false)
      expect(isOwnListing(listing, listing.pubkey)).toBe(false)
      expect(isOwnListing(listing, listing.pubkey, true)).toBe(false)
    }
  })

  it('treats a locally created Practice listing as owned even without a matching session', () => {
    const listing = signedListing('practice-local')
    expect(isOwnListing(listing, otherPubkey, true)).toBe(true)
    expect(isOwnListing(listing, null, true)).toBe(true)
    expect(isOwnListing(listing, otherPubkey, false)).toBe(false)
  })
})

describe('tradesForListing', () => {
  it('finds trades that match the listing d-tag or id', () => {
    const listing = signedListing('match-me')
    const other = signedListing('other-item')
    const byD = storedTrade({ ...listing, id: 'different-id' }, 'trade-d')
    const byId = storedTrade({ ...listing, d: 'different-d' }, 'trade-id')
    const unrelated = storedTrade(other, 'trade-other')

    expect(tradesForListing([byD, byId, unrelated], listing).map((item) => item.id)).toEqual(['trade-d', 'trade-id'])
    expect(tradesForListing([unrelated], listing)).toEqual([])
  })
})
