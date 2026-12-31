import { signEventWithSession } from '../nostr/auth'
import { activeRelays } from '../nostr/relayList'
import { listingFromEvent } from '../protocol/listing'
import { unsignedRelistListingEvent } from '../protocol/v03/listingWrite'
import type { Listing, Session } from '../types'
import { publishListingEvent } from './publishListing'
import { v03WriteInputFromListing } from './v03ListingPublish'
import { v03TradesEnabled } from './v03Trades'

export async function relistListing(
  listing: Listing,
  session: Session,
  relays: string[],
  onStatus?: (message: string) => void,
): Promise<Listing> {
  if (listing.sample) {
    throw new Error('Sample listings stay on this phone and cannot be listed again on relays.')
  }
  if (!session.pubkey || listing.pubkey !== session.pubkey) {
    throw new Error('Only the seller can list this item again.')
  }
  if (listing.status === 'sold') {
    throw new Error('A sold listing stays off the market.')
  }
  const targets = activeRelays(relays)
  const attachV03 = v03TradesEnabled() ? v03WriteInputFromListing(listing, targets) : undefined
  const unsigned = unsignedRelistListingEvent(listing, { attachV03 })
  const signed = await signEventWithSession(session, unsigned, onStatus)
  const next = listingFromEvent(signed, false)
  if (!next) {
    throw new Error('Could not list this item again. Try again.')
  }
  await publishListingEvent(next, targets)
  return next
}
