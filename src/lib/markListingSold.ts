import { signEventWithSession, sessionUsesLocalKey } from '../nostr/auth'
import { activeRelays } from '../nostr/relayList'
import {
  listingFromEvent,
  listingKeepsLive,
  listingPublishedStatus,
  unsignedListingRestockEvent,
  unsignedListingStatusEvent,
} from '../protocol/listing'
import type { Listing, ListingStatus, Session, StoredTrade } from '../types'
import { publishListingEvent } from './publishListing'

const BONDED_STAGES = new Set(['locked', 'handoff', 'rolled'])
const COMPLETED_SALE_STAGES = new Set(['closed', 'partial'])

export function locallyStatusListing(listing: Listing, status: ListingStatus): Listing {
  if (listing.status === status) return listing
  return { ...listing, status }
}

export function locallySoldListing(listing: Listing): Listing {
  return locallyStatusListing(listing, 'sold')
}

export function isBondedTradeStage(stage: string): boolean {
  return BONDED_STAGES.has(stage)
}

export function isCompletedSaleStage(stage: string): boolean {
  return COMPLETED_SALE_STAGES.has(stage)
}

export function listingVisibleOnMarket(listing: Pick<Listing, 'status'>): boolean {
  return listing.status === 'active'
}

export function listingMatchesTrade(
  listing: Pick<Listing, 'id' | 'd' | 'pubkey'>,
  stored: Pick<StoredTrade, 'trade'>,
): boolean {
  return (
    stored.trade.listing.id === listing.id ||
    (stored.trade.listing.d === listing.d && stored.trade.listing.pubkey === listing.pubkey)
  )
}

export function listingHiddenByLiveUserTrade(
  listing: Pick<Listing, 'id' | 'd' | 'pubkey' | 'restock'>,
  trades: StoredTrade[],
): boolean {
  if (listingKeepsLive(listing)) return false
  return trades.some((stored) => {
    if (stored.demo || stored.trade.sandbox) return false
    if (!listingMatchesTrade(listing, stored)) return false
    return isBondedTradeStage(stored.trade.stage) || isCompletedSaleStage(stored.trade.stage)
  })
}

export function sellerOwnsLiveTrade(stored: StoredTrade, session: Session | null | undefined): boolean {
  if (!session?.pubkey || stored.demo || stored.trade.sandbox) return false
  return stored.trade.listing.pubkey === session.pubkey
}

export function sellerOwnsCompletedTrade(
  stored: StoredTrade,
  session: Session | null | undefined,
): boolean {
  return sellerOwnsLiveTrade(stored, session) && isCompletedSaleStage(stored.trade.stage)
}

export function canAutoSignListingStatus(session: Session | null | undefined): boolean {
  return Boolean(session && sessionUsesLocalKey(session))
}

export function canAutoSignSoldListing(session: Session | null | undefined): boolean {
  return canAutoSignListingStatus(session)
}

export function listingNeedsRelist(listing: Pick<Listing, 'status' | 'event'>): boolean {
  if (listing.status === 'sold') return false
  return listing.status === 'pending' || listingPublishedStatus(listing, 'pending')
}

export function desiredListingStatusForTrade(
  stored: StoredTrade,
  listing: Pick<Listing, 'status' | 'event' | 'restock'>,
): ListingStatus | null {
  if (stored.demo || stored.trade.sandbox) return null
  if (listingKeepsLive(listing)) return null
  if (isCompletedSaleStage(stored.trade.stage)) return 'sold'
  if (isBondedTradeStage(stored.trade.stage)) return 'pending'
  if (stored.trade.stage === 'canceled' && listingNeedsRelist(listing)) return 'active'
  return null
}

export function desiredListingStatusForSeller(
  trades: StoredTrade[],
  listing: Listing,
  session: Session | null | undefined,
): ListingStatus | null {
  const owned = trades.filter(
    (stored) =>
      sellerOwnsLiveTrade(stored, session) &&
      (stored.trade.listing.id === listing.id ||
        (stored.trade.listing.d === listing.d && stored.trade.listing.pubkey === listing.pubkey)),
  )
  if (listingKeepsLive(listing)) return null
  if (owned.some((stored) => isCompletedSaleStage(stored.trade.stage))) return 'sold'
  if (owned.some((stored) => isBondedTradeStage(stored.trade.stage))) return 'pending'
  if (listingNeedsRelist(listing) && owned.some((stored) => stored.trade.stage === 'canceled')) return 'active'
  return null
}

export async function setListingStatus(
  listing: Listing,
  status: ListingStatus,
  session: Session,
  relays: string[],
  onStatus?: (message: string) => void,
): Promise<Listing> {
  if (listing.sample) {
    throw new Error('Sample listings stay on this device and cannot change status on relays.')
  }
  if (!session.pubkey || listing.pubkey !== session.pubkey) {
    throw new Error('Only the seller can update this listing.')
  }
  if (listing.status === status && listingPublishedStatus(listing, status)) return listing

  const unsigned = unsignedListingStatusEvent(listing, status)
  const signed = await signEventWithSession(session, unsigned, onStatus)
  const next = listingFromEvent(signed, false)
  if (!next) {
    throw new Error('Could not update this listing. Try again.')
  }
  await publishListingEvent(next, activeRelays(relays))
  return next
}

export async function setListingRestock(
  listing: Listing,
  restock: boolean,
  session: Session,
  relays: string[],
  onStatus?: (message: string) => void,
): Promise<Listing> {
  if (listing.sample) {
    throw new Error('Sample listings stay on this device and cannot change status on relays.')
  }
  if (!session.pubkey || listing.pubkey !== session.pubkey) {
    throw new Error('Only the seller can update this listing.')
  }
  if (Boolean(listing.restock) === restock && !(restock && listing.status === 'pending')) return listing
  const unsigned = unsignedListingRestockEvent(listing, restock)
  const signed = await signEventWithSession(session, unsigned, onStatus)
  const next = listingFromEvent(signed, false)
  if (!next) {
    throw new Error('Could not update this listing. Try again.')
  }
  await publishListingEvent(next, activeRelays(relays))
  return next
}

export async function markListingSold(
  listing: Listing,
  session: Session,
  relays: string[],
  onStatus?: (message: string) => void,
): Promise<Listing> {
  return setListingStatus(listing, 'sold', session, relays, onStatus)
}
