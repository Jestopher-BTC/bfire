import { describe, expect, it } from 'vitest'
import type { Event as NostrEvent } from 'nostr-tools'
import { sampleListings } from '../src/sandbox/samples'
import { listingFromEvent, signListingWithKey } from '../src/protocol/listing'
import { MAX_LISTING_EVENT_BYTES } from '../src/protocol/constants'
import type { RelayClient } from '../src/nostr/relays'
import {
  canRebroadcastListing,
  describeListingRebroadcast,
  oversizedListingRebroadcastMessage,
  rebroadcastListingEvent,
} from '../src/lib/rebroadcast'
import type { Listing } from '../src/types'

const sample = sampleListings()[0]

function signedListing(image = '/listings/camera.svg'): Listing {
  const event = signListingWithKey({
    d: 'rebroadcast-camera',
    title: 'Signed camera',
    summary: 'Signed camera',
    description: 'Already signed locally',
    priceSats: 24000,
    geohash: '9q8yy',
    location: 'San Francisco',
    bondRatio: 1,
    timeoutSec: 3600,
    forfeit: 'opensats@npub.cash',
    expirationHours: 24,
    image,
    category: 'goods',
  })
  const listing = listingFromEvent(event, false)
  if (!listing) throw new Error('signed listing failed to parse')
  return listing
}

function delayed<T>(value: T, ms: number, fail?: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      if (fail !== undefined) reject(fail)
      else resolve(value)
    }, ms)
  })
}

function mockPool(publish: RelayClient['publish']): RelayClient {
  return {
    publish,
    querySync: async () => [],
  }
}

describe('canRebroadcastListing', () => {
  it('hides rebroadcast for built-in sample listings', () => {
    expect(canRebroadcastListing(sample, sample.pubkey, true)).toBe(false)
  })

  it('allows locally saved or session-authored listings', () => {
    const listing = signedListing()
    expect(canRebroadcastListing(listing, null, true)).toBe(true)
    expect(canRebroadcastListing(listing, listing.pubkey, false)).toBe(true)
    expect(canRebroadcastListing(listing, 'ff'.repeat(32), false)).toBe(false)
  })
})

describe('rebroadcastListingEvent', () => {
  it('rebroadcasts the already-signed listing event and reports how many relays accepted', async () => {
    const listing = signedListing()
    const seen: NostrEvent[] = []
    const pool = mockPool((relays, event) => {
      seen.push(event)
      return relays.map((relay) =>
        relay.includes('nos.lol') ? delayed('ok', 10, new Error('rate limited')) : delayed('ok', 10),
      )
    })

    const result = await rebroadcastListingEvent(
      listing,
      ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net'],
      pool,
    )

    expect(seen).toHaveLength(3)
    expect(seen.every((event) => event.id === listing.event.id && event.sig === listing.event.sig)).toBe(true)
    expect(result.ok).toEqual(['wss://relay.damus.io', 'wss://relay.primal.net'])
    expect(result.failed).toEqual(['wss://nos.lol'])
    expect(result.live).toBe(true)
    expect(result.oversized).toBe(false)
    expect(result.message).toBe('Broadcast to 2 of 3 relays')
  })

  it('returns readable rejection reasons when every relay fails', async () => {
    const listing = signedListing()
    const pool = mockPool((relays) =>
      relays.map((relay) =>
        relay.includes('damus')
          ? delayed('ok', 10, 'blocked: pow required')
          : delayed('ok', 10, new Error('connection failure')),
      ),
    )

    const result = await rebroadcastListingEvent(listing, ['wss://relay.damus.io', 'wss://nos.lol'], pool)
    expect(result.ok).toEqual([])
    expect(result.live).toBe(false)
    expect(result.message).toContain('relay.damus.io: blocked: pow required')
    expect(result.message).toContain('nos.lol: connection failure')
    expect(result.message).not.toMatch(/listing is live/i)
  })

  it('explains oversized already-signed listings and does not contact relays', async () => {
    const listing = signedListing(`data:image/jpeg;base64,${'A'.repeat(80_000)}`)
    expect(listing.event.sig).toBeTruthy()
    let published = false
    const pool = mockPool(() => {
      published = true
      return [Promise.resolve('ok')]
    })

    const result = await rebroadcastListingEvent(listing, ['wss://relay.example'], pool)
    expect(published).toBe(false)
    expect(result.oversized).toBe(true)
    expect(result.live).toBe(false)
    expect(result.message).toBe(oversizedListingRebroadcastMessage(listing.event))
    expect(result.message).toMatch(/48 KB/)
    expect(result.message).toMatch(/smaller photo/i)
    expect(result.message).toContain(String(MAX_LISTING_EVENT_BYTES))
  })
})

describe('describeListingRebroadcast', () => {
  it('uses the broadcast count copy for partial relay success', () => {
    const described = describeListingRebroadcast(
      { ok: ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net'], failed: ['wss://relay.nostr.band'], reasons: {} },
      4,
    )
    expect(described.live).toBe(true)
    expect(described.message).toBe('Broadcast to 3 of 4 relays')
  })
})
