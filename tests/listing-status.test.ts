import { describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { mergeListings } from '../src/lib/listingsStore'
import {
  desiredListingStatusForSeller,
  desiredListingStatusForTrade,
  listingHiddenByLiveUserTrade,
  listingVisibleOnMarket,
} from '../src/lib/markListingSold'
import {
  buildListingEvent,
  listingFromEvent,
  listingStatusFromEvent,
  unsignedListingStatusEvent,
  unsignedSoldListingEvent,
} from '../src/protocol/listing'
import { npubFromPubkey } from '../src/nostr/keys'
import type { Listing, Session, StoredTrade } from '../src/types'

const sellerSecret = generateSecretKey()
const sellerSecretHex = bytesToHex(sellerSecret)
const sellerPubkey = getPublicKey(sellerSecret)
const buyerPubkey = getPublicKey(generateSecretKey())

function signedListing(d = 'status-camera', status: 'active' | 'pending' | 'sold' = 'active'): Listing {
  const event = buildListingEvent(
    {
      d,
      title: 'Status camera',
      summary: 'Status camera',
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
      status,
    },
    sellerSecretHex,
  )
  const listing = listingFromEvent(event, false)
  if (!listing) throw new Error('signed listing failed to parse')
  return listing
}

function sellerSession(): Session {
  return {
    method: 'local',
    pubkey: sellerPubkey,
    npub: npubFromPubkey(sellerPubkey),
    secretHex: sellerSecretHex,
    lud16: 'seller@strike.me',
    arkSecretHex: bytesToHex(generateSecretKey()),
    arkPubkey: getPublicKey(generateSecretKey()),
  }
}

function liveTrade(listing: Listing, stage: StoredTrade['trade']['stage'], id = 'trade_status'): StoredTrade {
  return {
    id,
    demo: false,
    userRole: 'seller',
    trade: {
      tradeId: id,
      listing,
      stage,
      sandbox: false,
    } as StoredTrade['trade'],
    actors: {
      buyerSecret: '',
      sellerSecret: '',
      buyerPubkey,
      sellerPubkey: listing.pubkey,
      buyerArkSecret: '',
      sellerArkSecret: '',
      buyerArkPk: '',
      sellerArkPk: '',
    },
  }
}

describe('listing status replacement events', () => {
  it('builds a sold kind 30402 replacement that keeps the exact d tag', () => {
    const listing = signedListing('exact-d-tag')
    const unsigned = unsignedSoldListingEvent(listing)
    expect(unsigned.kind).toBe(30402)
    expect(unsigned.tags.find((tag) => tag[0] === 'd')?.[1]).toBe('exact-d-tag')
    expect(unsigned.tags.find((tag) => tag[0] === 'status')?.[1]).toBe('sold')
    expect(unsigned.tags.find((tag) => tag[0] === 'title')?.[1]).toBe(listing.title)
    expect(unsigned.tags.find((tag) => tag[0] === 'summary')?.[1]).toBe(listing.summary)
    expect(unsigned.tags.find((tag) => tag[0] === 'price')?.[1]).toBe(String(listing.priceSats))
    expect(unsigned.tags.find((tag) => tag[0] === 'location')?.[1]).toBe(listing.location)
    expect(unsigned.tags.find((tag) => tag[0] === 'image')?.[1]).toBe(listing.image)
    expect(unsigned.content.startsWith(listing.description)).toBe(true)
    expect(unsigned.content).toContain(`https://bfire.org/l/${listing.pubkey}/${encodeURIComponent(listing.d)}`)
    expect(unsigned.content).not.toContain('naddr1')
    expect(
      unsigned.tags.filter(
        (tag) => tag[0] === 'r' && tag[1] === `https://bfire.org/l/${listing.pubkey}/${encodeURIComponent(listing.d)}`,
      ),
    ).toHaveLength(1)
    expect(unsigned.created_at).toBeGreaterThan(listing.event.created_at)
    expect(unsigned.tags.filter((tag) => tag[0] === 'status')).toHaveLength(1)
  })

  it('builds pending and active replacements without changing the d tag', () => {
    const listing = signedListing('lifecycle-d')
    const pending = unsignedListingStatusEvent(listing, 'pending')
    const active = unsignedListingStatusEvent({ ...listing, status: 'pending' }, 'active')
    expect(pending.tags.find((tag) => tag[0] === 'd')?.[1]).toBe('lifecycle-d')
    expect(pending.tags.find((tag) => tag[0] === 'status')?.[1]).toBe('pending')
    expect(active.tags.find((tag) => tag[0] === 'd')?.[1]).toBe('lifecycle-d')
    expect(active.tags.find((tag) => tag[0] === 'status')?.[1]).toBe('active')
  })

  it('parses pending and legacy locked tags as pending', () => {
    const listing = signedListing()
    expect(listingStatusFromEvent({ tags: [['status', 'pending']] })).toBe('pending')
    expect(listingStatusFromEvent({ tags: [['status', 'locked']] })).toBe('pending')
    expect(listingVisibleOnMarket(listing)).toBe(true)
    expect(listingVisibleOnMarket({ status: 'pending' })).toBe(false)
    expect(listingVisibleOnMarket({ status: 'sold' })).toBe(false)
  })

  it('hides a listing when the current user already has a live bonded or completed trade', () => {
    const listing = signedListing()
    expect(listingHiddenByLiveUserTrade(listing, [liveTrade(listing, 'locked')])).toBe(true)
    expect(listingHiddenByLiveUserTrade(listing, [liveTrade(listing, 'handoff')])).toBe(true)
    expect(listingHiddenByLiveUserTrade(listing, [liveTrade(listing, 'closed')])).toBe(true)
    expect(listingHiddenByLiveUserTrade(listing, [liveTrade(listing, 'offered')])).toBe(false)
    expect(listingHiddenByLiveUserTrade(listing, [{ ...liveTrade(listing, 'closed'), demo: true }])).toBe(false)
  })
})

describe('listing status merge', () => {
  it('does not resurrect a sold or pending listing from a stale older relay copy', () => {
    const active = signedListing('merge-d')
    const pendingEvent = {
      ...active.event,
      created_at: active.event.created_at + 5,
      tags: active.event.tags.map((tag) => (tag[0] === 'status' ? ['status', 'pending'] : tag)),
    }
    const pending = listingFromEvent(pendingEvent, false)
    const soldEvent = {
      ...active.event,
      created_at: active.event.created_at + 9,
      tags: active.event.tags.map((tag) => (tag[0] === 'status' ? ['status', 'sold'] : tag)),
    }
    const sold = listingFromEvent(soldEvent, false)
    if (!pending || !sold) throw new Error('status listing failed to parse')

    expect(mergeListings([active], [pending], [])[0]?.status).toBe('pending')
    expect(mergeListings([active], [sold], [])[0]?.status).toBe('sold')
    expect(mergeListings([sold], [active], [])[0]?.status).toBe('sold')
  })
})

describe('desired listing status for live seller trades', () => {
  it('maps bonded, completed, and canceled trades onto pending, sold, and active', () => {
    const listing = signedListing()
    const session = sellerSession()
    expect(desiredListingStatusForTrade(liveTrade(listing, 'locked'), listing)).toBe('pending')
    expect(desiredListingStatusForTrade(liveTrade(listing, 'handoff'), listing)).toBe('pending')
    expect(desiredListingStatusForTrade(liveTrade(listing, 'rolled'), listing)).toBe('pending')
    expect(desiredListingStatusForTrade(liveTrade(listing, 'closed'), listing)).toBe('sold')
    expect(desiredListingStatusForTrade(liveTrade(listing, 'partial'), listing)).toBe('sold')
    expect(desiredListingStatusForTrade(liveTrade(listing, 'canceled'), { ...listing, status: 'pending' })).toBe('active')
    expect(desiredListingStatusForTrade(liveTrade(listing, 'canceled'), listing)).toBeNull()
    expect(desiredListingStatusForSeller([liveTrade(listing, 'locked')], listing, session)).toBe('pending')
    expect(desiredListingStatusForSeller([liveTrade(listing, 'closed')], listing, session)).toBe('sold')
    expect(
      desiredListingStatusForSeller([liveTrade(listing, 'canceled')], { ...listing, status: 'pending' }, session),
    ).toBe('active')
  })

  it('leaves a restock listing unchanged after bonded or completed trades', () => {
    const listing = { ...signedListing(), restock: true }
    const session = sellerSession()
    expect(desiredListingStatusForTrade(liveTrade(listing, 'locked'), listing)).toBeNull()
    expect(desiredListingStatusForTrade(liveTrade(listing, 'closed'), listing)).toBeNull()
    expect(desiredListingStatusForSeller([liveTrade(listing, 'locked')], listing, session)).toBeNull()
    expect(desiredListingStatusForSeller([liveTrade(listing, 'closed')], listing, session)).toBeNull()
    expect(listingHiddenByLiveUserTrade(listing, [liveTrade(listing, 'locked')])).toBe(false)
    expect(listingHiddenByLiveUserTrade(listing, [liveTrade(listing, 'closed')])).toBe(false)
  })
})
