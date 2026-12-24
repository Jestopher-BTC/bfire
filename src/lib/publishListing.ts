import { describeListingPublish, publishEvent, type PublishResult, type RelayClient } from '../nostr/relays'
import { activeRelays } from '../nostr/relayList'
import { DEFAULT_RELAYS } from '../protocol/constants'
import type { Listing } from '../types'

export async function publishListingEvent(
  listing: Listing,
  relays: string[] = DEFAULT_RELAYS,
  client?: RelayClient,
): Promise<PublishResult & { live: boolean; message: string }> {
  const targets = activeRelays(relays)
  const result = client
    ? await publishEvent(listing.event, targets, client)
    : await publishEvent(listing.event, targets)
  return { ...result, ...describeListingPublish(result, targets.length) }
}
