import type { EventTemplate } from 'nostr-tools/pure'
import { ARKADE_NETWORK, type ArkadeNetworkName } from '../protocol/constants'
import { unsignedListingEvent, type ListingDraft } from '../protocol/listing'
import { attachV03ListingTags } from '../protocol/v03/listingWrite'
import type { Listing } from '../types'
import { v03TradesEnabled } from './v03Trades'

export function unsignedListingForPublish(
  draft: ListingDraft,
  authorPubkey: string,
  options: {
    v03?: boolean
    relays: string[]
    network?: ArkadeNetworkName
    tradeKey?: string
  },
): EventTemplate {
  const unsigned = unsignedListingEvent(draft, authorPubkey)
  const writeV03 = options.v03 ?? v03TradesEnabled()
  if (!writeV03) return unsigned
  const tradeKey = (options.tradeKey ?? draft.tradePubkey ?? '').trim()
  return attachV03ListingTags(unsigned, {
    tradeKey,
    relays: options.relays,
    priceSats: draft.priceSats,
    bondRatio: draft.bondRatio,
    timeoutSec: draft.timeoutSec,
    network: options.network ?? ARKADE_NETWORK,
    market: draft.market ?? draft.category,
  })
}

export function v03WriteInputFromListing(
  listing: Pick<Listing, 'priceSats' | 'bondRatio' | 'timeoutSec' | 'tradePubkey' | 'market' | 'category'>,
  relays: string[],
  network: ArkadeNetworkName = ARKADE_NETWORK,
) {
  return {
    tradeKey: listing.tradePubkey ?? '',
    relays,
    priceSats: listing.priceSats,
    bondRatio: listing.bondRatio,
    timeoutSec: listing.timeoutSec,
    network,
    market: listing.market ?? listing.category,
  }
}
