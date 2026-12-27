/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { decodeGeohash, encodeGeohash } from '../src/lib/geohash'
import { listingMatchesFulfillment, listingRadiusKm } from '../src/lib/listingLocation'
import { parseWhat3Words } from '../src/lib/what3words'
import { isVerifiedForfeitAddress, UNVERIFIED_FORFEIT_WARNING } from '../src/lib/forfeitRegistry'
import { listingFromEvent, unsignedListingEvent } from '../src/protocol/listing'
import { applyLocalAction, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { sampleListings } from '../src/sandbox/samples'
import {
  PRACTICE_ADDRESS_ONE,
  PRACTICE_ADDRESS_TWO,
  runPracticeScript,
} from '../src/sandbox/practiceScript'
import { ForfeitBeneficiary } from '../src/components/ForfeitBeneficiary'
import { MeetupMap } from '../src/components/MeetupMap'
import { TradeStepper } from '../src/components/TradeStepper'
import type { Listing, StoredTrade } from '../src/types'

afterEach(() => {
  cleanup()
})

function practice(listing: Listing, userRole: 'buyer' | 'seller' = 'buyer'): StoredTrade {
  const buyer = generateSecretKey()
  const seller = generateSecretKey()
  return createOfferTrade({
    listing,
    tradeId: `trade_${listing.d}`,
    session: null,
    demo: true,
    userRole,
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
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@wallet.com',
  })
}

function lockAsBuyer(listing: Listing): StoredTrade {
  let stored = practice(listing, 'buyer')
  stored = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
  stored = runPracticeScript(stored, 'buyer')
  stored = applyLocalAction(stored, null, 'buyer', 'trade.fund_psbt', {
    role: 'buyer',
    sats: stored.trade.payoff.buyerLock,
  }).stored
  return runPracticeScript(stored, 'buyer')
}

describe('Practice scenarios', () => {
  it('labels five Practice listings with scenario badges', () => {
    const listings = sampleListings()
    expect(listings).toHaveLength(5)
    expect(listings.map((item) => item.scenarioBadge)).toEqual([
      'Reliable Trader',
      'Address Changer',
      'No-Response (Ghost)',
      'Last-Minute Actor',
      '50% Refund Requester',
    ])
  })

  it('plays the reliable trader through accept, lock, and handoff', () => {
    const listing = sampleListings()[0]
    let stored = lockAsBuyer(listing)
    expect(stored.trade.stage).toBe('locked')
    stored = applyLocalAction(stored, null, 'buyer', 'trade.delivery_info', {
      mode: 'meetup',
      details: 'Mission cafe',
    }).stored
    stored = runPracticeScript(stored, 'buyer')
    expect(stored.trade.stage).toBe('handoff')
    stored = applyLocalAction(stored, null, 'buyer', 'trade.release').stored
    expect(stored.trade.stage).toBe('closed')
  })

  it('records two delivery addresses from the address-changer buyer', () => {
    const listing = sampleListings()[1]
    let stored = practice(listing, 'seller')
    stored = runPracticeScript(stored, 'seller')
    expect(stored.trade.stage).toBe('offered')
    stored = applyLocalAction(stored, null, 'seller', 'trade.accept', {
      sellerArkPk: stored.actors.sellerArkPk,
    }).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.fund_psbt', {
      role: 'seller',
      sats: stored.trade.payoff.sellerBond,
    }).stored
    stored = runPracticeScript(stored, 'seller')
    expect(stored.trade.deliveryHistory?.map((item) => item.details)).toEqual([
      PRACTICE_ADDRESS_ONE,
      PRACTICE_ADDRESS_TWO,
    ])
  })

  it('lets the ghost seller lock and then stop', () => {
    const listing = sampleListings()[2]
    const stored = lockAsBuyer(listing)
    expect(stored.trade.stage).toBe('locked')
    expect(stored.trade.deliveryReady).toBeFalsy()
    const stalled = runPracticeScript(stored, 'buyer')
    expect(stalled.trade.stage).toBe('locked')
    expect(stalled.trade.shipped).toBeFalsy()
  })

  it('accelerates the last-minute countdown into the low-timer window', () => {
    const listing = sampleListings()[3]
    const stored = lockAsBuyer(listing)
    expect(stored.trade.timeoutAt).toBeTruthy()
    const remaining = (stored.trade.timeoutAt ?? 0) - stored.trade.clock
    expect(remaining).toBeLessThanOrEqual(90)
  })

  it('proposes a 50/50 split from the refund requester', () => {
    const listing = sampleListings()[4]
    const stored = lockAsBuyer(listing)
    expect(stored.trade.splitRequest).toBeTruthy()
    expect(stored.trade.splitRequest?.buyerSats + (stored.trade.splitRequest?.sellerSats ?? 0)).toBe(
      stored.trade.payoff.totalLocked,
    )
    expect(Math.abs((stored.trade.splitRequest?.buyerSats ?? 0) - (stored.trade.splitRequest?.sellerSats ?? 0))).toBeLessThanOrEqual(1)
  })
})

describe('forfeit beneficiary transparency', () => {
  it('marks the network default as a verified beneficiary', () => {
    const listing = sampleListings()[0]
    expect(listing.forfeit).toBe('bfire@ambosspay.com')
    expect(listing.forfeitLabel).toBe('₿Fire Protocol Maintainers')
    expect(isVerifiedForfeitAddress(listing.forfeit)).toBe(true)
    render(<ForfeitBeneficiary listing={listing} />)
    expect(screen.getByText('₿Fire Protocol Maintainers')).toBeTruthy()
    expect(screen.getByText(/bfire@ambosspay.com/)).toBeTruthy()
    expect(screen.getByText('Verified beneficiary')).toBeTruthy()
  })

  it('warns when the forfeit address is custom', () => {
    const event = unsignedListingEvent({
      title: 'Custom forfeit lamp',
      summary: 'A lamp',
      description: 'A lamp',
      priceSats: 12000,
      geohash: '9q8yy',
      location: 'San Francisco',
      bondRatio: 1,
      timeoutSec: 3600,
      forfeit: 'seller@wallet.com',
      expirationHours: 24,
      image: '/listings/camera.svg',
      category: 'goods',
    }, 'aa'.repeat(32))
    const listing = listingFromEvent({ ...event, id: 'x', pubkey: 'aa'.repeat(32), sig: 'bb'.repeat(32) })
    expect(listing).toBeTruthy()
    render(<ForfeitBeneficiary listing={listing!} />)
    expect(screen.getByText(UNVERIFIED_FORFEIT_WARNING)).toBeTruthy()
    expect(screen.queryByText('Verified beneficiary')).toBeNull()
  })
})

describe('geohash radius and delivery pin', () => {
  it('encodes meetup geohash and radius on the listing event', () => {
    const geohash = encodeGeohash(37.77, -122.42, 4)
    const decoded = decodeGeohash(geohash)
    expect(decoded).toBeTruthy()
    const event = unsignedListingEvent({
      title: 'Meetup bike',
      summary: 'A bike',
      description: 'A bike',
      priceSats: 22000,
      geohash,
      location: 'San Francisco',
      bondRatio: 1,
      timeoutSec: 3600,
      forfeit: 'refund@lnurl.mutinynet.com',
      expirationHours: 24,
      image: '/listings/bike.svg',
      category: 'bikes',
      fulfillment: 'meetup',
      radiusKm: 15,
    }, 'cc'.repeat(32))
    expect(event.tags.some((tag) => tag[0] === 'g' && tag[1] === geohash)).toBe(true)
    expect(event.tags.some((tag) => tag[0] === 'radius' && tag[1] === '15')).toBe(true)
    const listing = listingFromEvent({ ...event, id: 'y', pubkey: 'cc'.repeat(32), sig: 'dd'.repeat(32) })
    expect(listingRadiusKm(listing!)).toBe(15)
    expect(listingMatchesFulfillment(listing!, 'meetup')).toBe(true)
    expect(listingMatchesFulfillment(listing!, 'shipping')).toBe(false)
  })

  it('parses what3words and records a private pin in deliveryHistory', () => {
    expect(parseWhat3Words('///filled.count.soap')?.url).toBe('https://w3w.co/filled.count.soap')
    const listing = sampleListings()[0]
    let stored = lockAsBuyer(listing)
    stored = applyLocalAction(stored, null, 'buyer', 'trade.delivery_info', {
      mode: 'meetup',
      details: 'Meet at the cafe',
      lat: 37.77,
      lng: -122.42,
      what3words: '///filled.count.soap',
    }).stored
    expect(stored.trade.deliveryHistory?.[0]?.lat).toBe(37.77)
    expect(stored.trade.deliveryHistory?.[0]?.lng).toBe(-122.42)
    expect(stored.trade.deliveryHistory?.[0]?.what3words).toBe('///filled.count.soap')
  })

  it('renders a jsdom-safe map fallback and Step 3 pin fields', () => {
    render(<MeetupMap listings={sampleListings()} />)
    expect(screen.getByText(/Map preview needs a browser/)).toBeTruthy()

    const listing = sampleListings()[0]
    const stored = lockAsBuyer(listing)
    render(
      <TradeStepper
        trade={stored.trade}
        role="buyer"
        actions={{}}
      />,
    )
    expect(screen.getByPlaceholderText('///filled.count.soap')).toBeTruthy()
    expect(screen.getByText(/Tap the map to drop an exact delivery pin/)).toBeTruthy()
  })
})
