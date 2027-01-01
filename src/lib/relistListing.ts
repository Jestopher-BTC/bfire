import {
  COIN_LIFETIME_UNAVAILABLE,
  readWalletCoinLifetimeSec,
  requireV03WindowSec,
  type TimedCoin,
} from '../ark/bondEscrow1/coinLifetime'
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
  wallet?: { getVtxos(): Promise<TimedCoin[]> } | null,
): Promise<Listing> {
  if (listing.sample) {
    throw new Error('Sample listings stay on this device and cannot be listed again on relays.')
  }
  if (!session.pubkey || listing.pubkey !== session.pubkey) {
    throw new Error('Only the seller can list this item again.')
  }
  if (listing.status === 'sold') {
    throw new Error('A sold listing stays off the market.')
  }
  const targets = activeRelays(relays)
  let attachV03: ReturnType<typeof v03WriteInputFromListing> | undefined
  if (v03TradesEnabled()) {
    const coinLifetimeSec = await readWalletCoinLifetimeSec(wallet)
    if (coinLifetimeSec == null) throw new Error(COIN_LIFETIME_UNAVAILABLE)
    requireV03WindowSec(coinLifetimeSec)
    attachV03 = v03WriteInputFromListing(listing, targets, {
      arkSecretHex: session.arkSecretHex,
      coinLifetimeSec,
    })
  }
  const unsigned = unsignedRelistListingEvent(listing, { attachV03 })
  const signed = await signEventWithSession(session, unsigned, onStatus)
  const next = listingFromEvent(signed, false)
  if (!next) {
    throw new Error('Could not list this item again. Try again.')
  }
  await publishListingEvent(next, targets)
  return next
}
