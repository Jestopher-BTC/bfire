import type { Event as NostrEvent } from 'nostr-tools'
import type { PublishResult, RelayClient } from '../nostr/relays'
import { publishListingEvent } from './publishListing'
import { activeRelays } from '../nostr/relayList'
import { listingEventByteLength, listingFitsRelays } from '../protocol/listing'
import { DEFAULT_RELAYS, MAX_LISTING_EVENT_BYTES } from '../protocol/constants'
import type { Listing } from '../types'

export interface RebroadcastResult extends PublishResult {
  live: boolean
  oversized: boolean
  message: string
}

export function canRebroadcastListing(
  listing: Pick<Listing, 'id' | 'pubkey' | 'sample'>,
  sessionPubkey?: string | null,
  locallySaved = false,
): boolean {
  if (listing.sample) return false
  if (locallySaved) return true
  return Boolean(sessionPubkey && listing.pubkey === sessionPubkey)
}

export function oversizedListingRebroadcastMessage(event: NostrEvent): string {
  const bytes = listingEventByteLength(event)
  return `This already-signed listing is ${bytes} bytes. Public relays usually reject events over ${MAX_LISTING_EVENT_BYTES} bytes (48 KB), so they may reject it. Publish a new listing with a smaller photo instead of rebroadcasting this one.`
}

export function describeListingRebroadcast(
  result: PublishResult,
  relayCount: number,
): { live: boolean; message: string } {
  if (result.ok.length === 0) {
    const details = result.failed
      .map((relay) => `${relay.replace(/^wss:\/\//, '')}: ${result.reasons[relay] || 'rejected'}`)
      .join('; ')
    return {
      live: false,
      message: details ? `No relay accepted this listing. ${details}` : 'No relay accepted this listing.',
    }
  }
  return {
    live: true,
    message: `Broadcast to ${result.ok.length} of ${relayCount} relays`,
  }
}

export async function rebroadcastListingEvent(
  listing: Listing,
  relays: string[] = DEFAULT_RELAYS,
  client?: RelayClient,
): Promise<RebroadcastResult> {
  if (listing.sample) {
    return {
      ok: [],
      failed: [],
      reasons: {},
      live: false,
      oversized: false,
      message: 'Sample listings stay on this device and are not sent to relays.',
    }
  }
  if (!listingFitsRelays(listing.event)) {
    return {
      ok: [],
      failed: [],
      reasons: {},
      live: false,
      oversized: true,
      message: oversizedListingRebroadcastMessage(listing.event),
    }
  }
  const targets = activeRelays(relays)
  const published = await publishListingEvent(listing, targets, client)
  return { ...published, ...describeListingRebroadcast(published, targets.length), oversized: false }
}
