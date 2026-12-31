import { SimplePool } from 'nostr-tools/pool'
import type { Event as NostrEvent, Filter } from 'nostr-tools'
import { DEFAULT_RELAYS, LISTING_KIND } from '../../../src/protocol/constants'
import { listingFromEvent } from '../../../src/protocol/listing'
import { listingAcceptedOnNetwork, listingFeedTags } from '../../../src/protocol/networkIsolation'
import type { Listing } from '../../../src/types'

export interface RelayClient {
  query(filter: Filter, relays?: string[]): Promise<NostrEvent[]>
  publish(event: NostrEvent, relays?: string[]): Promise<{ ok: number; failed: number }>
}

const QUERY_MS = 8_000

export function createRelayClient(): RelayClient {
  const pool = new SimplePool()
  return {
    async query(filter, relays = DEFAULT_RELAYS) {
      const events = await pool.querySync(relays, filter, { maxWait: QUERY_MS })
      return events
    },
    async publish(event, relays = DEFAULT_RELAYS) {
      const results = await Promise.allSettled(pool.publish(relays, event))
      const ok = results.filter((item) => item.status === 'fulfilled').length
      return { ok, failed: results.length - ok }
    },
  }
}

export async function fetchBfireListings(client: RelayClient, limit = 80): Promise<Listing[]> {
  const events = await client.query({ kinds: [LISTING_KIND], '#t': listingFeedTags(), limit })
  const byAddr = new Map<string, NostrEvent>()
  for (const event of events) {
    const d = event.tags.find((tag) => tag[0] === 'd')?.[1]
    if (!d) continue
    const key = `${event.pubkey}:${d}`
    const prev = byAddr.get(key)
    if (!prev || event.created_at > prev.created_at) byAddr.set(key, event)
  }
  return [...byAddr.values()]
    .map((event) => listingFromEvent(event))
    .filter((listing): listing is Listing => listing !== null && listingAcceptedOnNetwork(listing))
}

export async function fetchListingById(client: RelayClient, identifier: string, pubkey?: string): Promise<Listing | null> {
  const filter: Filter = pubkey
    ? { kinds: [LISTING_KIND], authors: [pubkey], '#d': [identifier] }
    : { kinds: [LISTING_KIND], '#d': [identifier], '#t': listingFeedTags() }
  const events = await client.query(filter)
  const newest = events.sort((a, b) => b.created_at - a.created_at)[0]
  const listing = newest ? listingFromEvent(newest) : null
  return listing && listingAcceptedOnNetwork(listing) ? listing : null
}
