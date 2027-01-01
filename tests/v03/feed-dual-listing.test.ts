import { describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import type { Event as NostrEvent, Filter } from 'nostr-tools'
import { bytesToHex } from '../../src/lib/bytes'
import { listingVisibleOnMarket } from '../../src/lib/markListingSold'
import { isBtcListing } from '../../src/lib/btcOffers'
import { unsignedListingForPublish } from '../../src/lib/v03ListingPublish'
import { fetchListing, fetchListings, type RelayClient, type RelaySubscribeParams } from '../../src/nostr/relays'
import { listingFromEvent, unsignedListingEvent, type ListingDraft } from '../../src/protocol/listing'
import { LISTING_KIND } from '../../src/protocol/constants'
import { OPERATOR_PINS } from '../../src/ark/bondEscrow1/pins'
import { isPracticeFixtureListing } from '../../src/sandbox/samples'

const MUTINYNET_OPERATOR = OPERATOR_PINS.mutinynet[0]!.operator
const MUTINYNET_FALLBACK = OPERATOR_PINS.mutinynet[0]!.fallback
const RELAYS = ['wss://relay.fast', 'wss://relay.slow']
const COIN_LIFE_SEC = 7 * 24 * 60 * 60

const sellerSecret = generateSecretKey()
const sellerPubkey = getPublicKey(sellerSecret)
const arkSecretHex = bytesToHex(generateSecretKey())

/** Same goods draft Sell writes on a Mutinynet build. */
function sellDraft(d: string, title: string): ListingDraft {
  return {
    d,
    title,
    summary: title,
    description: title,
    priceSats: 10146,
    geohash: '9q5b',
    location: 'Compton, California',
    bondRatio: 1,
    timeoutSec: 14 * 24 * 60 * 60,
    forfeit: MUTINYNET_FALLBACK,
    forfeitLabel: 'Mutinynet Faucet',
    expirationHours: 168,
    image: '/listings/camera.svg',
    category: 'goods',
    arkServer: MUTINYNET_OPERATOR,
    fulfillment: 'meetup',
    radiusKm: 15,
  }
}

function sign(unsigned: ReturnType<typeof unsignedListingEvent>): NostrEvent {
  return finalizeEvent(unsigned, sellerSecret)
}

function v02SellListing() {
  return sign(unsignedListingForPublish(sellDraft('v02-feed-mug', 'Plain mug'), sellerPubkey, {
    v03: false,
    relays: RELAYS,
    network: 'mutinynet',
    arkSecretHex,
  }))
}

function dualSellListing() {
  return sign(unsignedListingForPublish(sellDraft('v03-feed-mug', 'Black Mug'), sellerPubkey, {
    v03: true,
    relays: RELAYS,
    network: 'mutinynet',
    arkSecretHex,
    coinLifetimeSec: COIN_LIFE_SEC,
  }))
}

function eventMatchesFeedFilter(event: NostrEvent, filter: Filter): boolean {
  if (filter.kinds && !filter.kinds.includes(event.kind)) return false
  const wanted = filter['#t']
  if (wanted && !event.tags.some((tag) => tag[0] === 't' && wanted.includes(tag[1] ?? ''))) return false
  return true
}

function feedPool(options: {
  fast: NostrEvent[]
  slow: NostrEvent[]
  slowAfterMs: number
}): RelayClient {
  return {
    publish: () => {
      throw new Error('publish should not be called')
    },
    querySync: async () => {
      throw new Error('querySync should not run when subscribeMany is available')
    },
    subscribeMany: (_relays, filter, params: RelaySubscribeParams) => {
      const timers: ReturnType<typeof setTimeout>[] = []
      const emit = (events: NostrEvent[]) => {
        for (const event of events) {
          if (eventMatchesFeedFilter(event, filter)) params.onevent?.(event)
        }
      }
      timers.push(setTimeout(() => emit(options.fast), 15))
      timers.push(setTimeout(() => {
        emit(options.slow)
        params.oneose?.()
      }, options.slowAfterMs))
      return {
        close: () => {
          for (const timer of timers) clearTimeout(timer)
        },
      }
    },
  }
}

function feedVisible(events: NostrEvent[]) {
  return events
    .map((event) => listingFromEvent(event, false))
    .filter((item): item is NonNullable<typeof item> => Boolean(item))
    .filter((item) => !isPracticeFixtureListing(item) && !isBtcListing(item) && listingVisibleOnMarket(item))
}

describe('home feed dual-tagged Mutinynet listings', () => {
  it('writes a Sell listing with both v0.2 tags and v0.3 tags, marked for Mutinynet', () => {
    const event = dualSellListing()
    expect(event.kind).toBe(LISTING_KIND)
    expect(event.tags.some((tag) => tag[0] === 't' && tag[1] === 'bfire-mutinynet')).toBe(true)
    expect(event.tags.some((tag) => tag[0] === 't' && tag[1] === 'bfire')).toBe(false)
    expect(event.tags.some((tag) => tag[0] === 'network' && tag[1] === 'mutinynet')).toBe(true)
    expect(event.tags.some((tag) => tag[0] === 'bond_ratio')).toBe(true)
    expect(event.tags.find((tag) => tag[0] === 'bf')?.[1]).toBe('0.3')
    expect(event.tags.some((tag) => tag[0] === 'relays')).toBe(true)
    expect(event.tags.some((tag) => tag[0] === 'contract')).toBe(true)
    expect(event.tags.some((tag) => tag[0] === 'expiration')).toBe(true)
    expect(event.tags.find((tag) => tag[0] === 'ark_server')?.[1]).toBe(MUTINYNET_OPERATOR)
    expect(event.tags.find((tag) => tag[0] === 'forfeit')?.[1]).toBe(MUTINYNET_FALLBACK)
    const listing = listingFromEvent(event, false)
    expect(listing?.title).toBe('Black Mug')
    expect(listing?.status).toBe('active')
    expect(listingVisibleOnMarket(listing!)).toBe(true)
  })

  it('hides dual-tagged Mutinynet listings from a mainnet home feed', async () => {
    const older = v02SellListing()
    const dual = dualSellListing()
    const pool = feedPool({
      fast: [older],
      slow: [dual, older],
      slowAfterMs: 1_500,
    })

    const remote = await fetchListings(3_000, RELAYS, pool)
    expect(feedVisible(remote).map((item) => item.title)).toEqual([])
  })

  it('still finds that dual-tagged listing from the share lookup used by /l and /item', async () => {
    const dual = dualSellListing()
    const pool = feedPool({
      fast: [],
      slow: [dual],
      slowAfterMs: 1_500,
    })
    const found = await fetchListing({ pubkey: dual.pubkey, identifier: 'v03-feed-mug' }, 3_000, RELAYS, pool)
    expect(found?.id).toBe(dual.id)
    expect(listingFromEvent(found!, false)?.title).toBe('Black Mug')
  })
})

describe('v0.2-only listings stay unchanged on the home feed', () => {
  it('writes, parses, and shows a v0.2-only Mutinynet goods listing the same way', async () => {
    const event = v02SellListing()
    expect(event.tags.some((tag) => tag[0] === 'bf')).toBe(false)
    expect(event.tags.some((tag) => tag[0] === 'contract')).toBe(false)
    expect(event.tags.some((tag) => tag[0] === 'relays')).toBe(false)
    expect(event.tags.some((tag) => tag[0] === 't' && tag[1] === 'bfire-mutinynet')).toBe(true)
    expect(event.tags.find((tag) => tag[0] === 'price')).toEqual(['price', '10146', 'sat'])
    expect(event.tags.find((tag) => tag[0] === 'status')?.[1]).toBe('active')

    const listing = listingFromEvent(event, false)
    expect(listing).toMatchObject({
      title: 'Plain mug',
      priceSats: 10146,
      bondRatio: 1,
      timeoutSec: 14 * 24 * 60 * 60,
      forfeit: MUTINYNET_FALLBACK,
      status: 'active',
      arkServer: MUTINYNET_OPERATOR,
      category: 'goods',
      market: 'goods',
    })

    const pool = feedPool({
      fast: [event],
      slow: [event],
      slowAfterMs: 40,
    })
    const remote = await fetchListings(1_000, RELAYS, pool)
    expect(feedVisible(remote).map((item) => item.title)).toEqual([])
  })
})
