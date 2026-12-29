import { isGavinTrade } from './gavin'
import { isPracticeFixtureListing } from '../sandbox/samples'
import type { StoredTrade } from '../types'

export function isPracticeTrade(stored: Pick<StoredTrade, 'demo' | 'trade'> | null | undefined): boolean {
  if (!stored) return false
  if (stored.demo || stored.trade?.sandbox) return true
  const listing = stored.trade?.listing
  if (!listing) return false
  if (isGavinTrade(stored.trade) || listing.d === 'gavin-wagon-wheel') return true
  if ((listing.sample || isPracticeFixtureListing(listing)) && stored.trade?.stage === 'idle') return true
  return false
}

export function isUnsubmittedOfferDraft(stored: Pick<StoredTrade, 'trade'> | null | undefined): boolean {
  return stored?.trade?.stage === 'idle'
}

/** Live Trades storage and the Trades tab only keep submitted, non-practice trades. */
export function shouldPersistLiveTrade(stored: StoredTrade | null | undefined): stored is StoredTrade {
  if (!stored?.id || !stored.trade) return false
  if (isPracticeTrade(stored)) return false
  if (isUnsubmittedOfferDraft(stored)) return false
  return true
}

export function pruneGhostTrades(trades: StoredTrade[]): StoredTrade[] {
  return trades.filter((item) => shouldPersistLiveTrade(item))
}

export function sameListingTrade(
  stored: StoredTrade,
  listing: { id?: string; d?: string; pubkey?: string },
): boolean {
  const current = stored.trade?.listing
  if (!current) return false
  if (listing.id && current.id === listing.id) return true
  return Boolean(listing.d && listing.pubkey && current.d === listing.d && current.pubkey === listing.pubkey)
}
