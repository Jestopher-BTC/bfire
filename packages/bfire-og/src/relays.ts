import { SimplePool } from 'nostr-tools/pool'
import type { Filter } from 'nostr-tools'
import { LISTING_KIND } from './config.ts'
import { newestListingEvent, parseListingEvent, type NostrEvent, type OgListing } from './listing.ts'

export type QueryListings = (pubkey: string, dTag: string) => Promise<OgListing | null>

export function createRelayLookup(relays: string[], timeoutMs: number): QueryListings {
  const pool = new SimplePool()
  return async (pubkey, dTag) => {
    const filter: Filter = { kinds: [LISTING_KIND], authors: [pubkey], '#d': [dTag] }
    try {
      const events = (await pool.querySync(relays, filter, { maxWait: timeoutMs })) as NostrEvent[]
      const newest = newestListingEvent(events, pubkey, dTag)
      return newest ? parseListingEvent(newest) : null
    } catch {
      return null
    }
  }
}
