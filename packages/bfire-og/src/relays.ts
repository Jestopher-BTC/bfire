import { SimplePool } from 'nostr-tools/pool'
import type { Filter } from 'nostr-tools'
import { LISTING_KIND } from './config.ts'
import { parseListingEvent, type NostrEvent, type OgListing } from './listing.ts'

export type QueryListings = (pubkey: string, dTag: string) => Promise<OgListing | null>

export interface RelayCloser {
  close: (reason?: string) => void | Promise<void>
}

export interface RelaySubscribeHandlers {
  maxWait: number
  onevent: (event: NostrEvent) => void
  onclose: () => void
}

export type RelaySubscribe = (relays: string[], filter: Filter, handlers: RelaySubscribeHandlers) => RelayCloser

export function listingFilter(pubkey: string, dTag: string): Filter {
  return { kinds: [LISTING_KIND], authors: [pubkey], '#d': [dTag], limit: 1 }
}

export function firstListingFromRelays(
  subscribe: RelaySubscribe,
  relays: string[],
  pubkey: string,
  dTag: string,
  timeoutMs: number,
): Promise<OgListing | null> {
  return new Promise((resolve) => {
    let settled = false
    let closer: RelayCloser | null = null
    const finish = (listing: OgListing | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      void closer?.close('listing lookup finished')
      resolve(listing)
    }
    const timer = setTimeout(() => finish(null), timeoutMs)
    try {
      closer = subscribe(relays, listingFilter(pubkey, dTag), {
        maxWait: timeoutMs,
        onevent(event) {
          const listing = parseListingEvent(event)
          if (!listing) return
          if (listing.pubkey !== pubkey || listing.d !== dTag) return
          finish(listing)
        },
        onclose() {
          finish(null)
        },
      })
    } catch {
      finish(null)
    }
  })
}

export function createRelayLookup(
  relays: string[],
  timeoutMs: number,
  subscribe?: RelaySubscribe,
): QueryListings {
  const pool = subscribe ? null : new SimplePool()
  const subscribeImpl: RelaySubscribe =
    subscribe ??
    ((relayList, filter, handlers) =>
      pool!.subscribeMany(relayList, filter, {
        maxWait: handlers.maxWait,
        onevent(event) {
          handlers.onevent(event as NostrEvent)
        },
        onclose() {
          handlers.onclose()
        },
      }))
  return (pubkey, dTag) => firstListingFromRelays(subscribeImpl, relays, pubkey, dTag, timeoutMs)
}
