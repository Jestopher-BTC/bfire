import type { Listing, StoredTrade } from '../types'

export function isOwnListing(
  listing: Pick<Listing, 'pubkey' | 'sample'>,
  sessionPubkey?: string | null,
  practiceLocallySaved = false,
): boolean {
  // Built-in Practice demo listings are signed with sample keys and stay buyable.
  if (listing.sample) return false
  if (Boolean(sessionPubkey && listing.pubkey && sessionPubkey === listing.pubkey)) return true
  // Practice listings saved on this phone still belong to the local seller after sign-out or a key switch.
  return practiceLocallySaved
}

export function tradesForListing(
  trades: StoredTrade[],
  listing: Pick<Listing, 'd' | 'id'>,
): StoredTrade[] {
  return trades.filter((item) => item.trade.listing.d === listing.d || item.trade.listing.id === listing.id)
}
