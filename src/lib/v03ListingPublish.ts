import type { EventTemplate } from 'nostr-tools/pure'
import { requireV03WindowSec } from '../ark/bondEscrow1/coinLifetime'
import { ARKADE_NETWORK, type ArkadeNetworkName } from '../protocol/constants'
import { unsignedListingEvent, type ListingDraft } from '../protocol/listing'
import { attachV03ListingTags } from '../protocol/v03/listingWrite'
import { KeyRing, listingKeyName } from '../state/v03/keys'
import type { Listing } from '../types'
import { v03TradesEnabled } from './v03Trades'

/** Same key `desk.listingKey(d)` returns. The `d` tag must already be fixed. */
export function deskListingKey(arkSecretHex: string, d: string): string {
  return new KeyRing(arkSecretHex).publicKey(listingKeyName(d))
}

function listingD(draft: ListingDraft, now: number): string {
  return draft.d ?? `bfire-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

export function unsignedListingForPublish(
  draft: ListingDraft,
  authorPubkey: string,
  options: {
    v03?: boolean
    relays: string[]
    network?: ArkadeNetworkName
    /** Wallet seed. The v0.3 `bf` key comes from this seed and the listing `d`. */
    arkSecretHex?: string
    /** Coin lifetime in seconds from the seller's coins. Required when v0.3 tags are written. */
    coinLifetimeSec?: number
  },
): EventTemplate {
  const writeV03 = options.v03 ?? v03TradesEnabled()
  const network = options.network ?? ARKADE_NETWORK
  if (!writeV03) return unsignedListingEvent(draft, authorPubkey, network)
  const now = Math.floor(Date.now() / 1000)
  const d = listingD(draft, now)
  const unsigned = unsignedListingEvent({ ...draft, d }, authorPubkey, network)
  const arkSecretHex = (options.arkSecretHex ?? '').trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(arkSecretHex)) {
    throw new Error('A v0.3 listing needs the wallet seed')
  }
  requireV03WindowSec(options.coinLifetimeSec)
  return attachV03ListingTags(unsigned, {
    tradeKey: deskListingKey(arkSecretHex, d),
    relays: options.relays,
    priceSats: draft.priceSats,
    bondRatio: draft.bondRatio,
    coinLifetimeSec: options.coinLifetimeSec!,
    network: options.network ?? ARKADE_NETWORK,
    market: draft.market ?? draft.category,
  })
}

export function v03WriteInputFromListing(
  listing: Pick<Listing, 'd' | 'priceSats' | 'bondRatio' | 'market' | 'category'>,
  relays: string[],
  input: {
    arkSecretHex: string
    coinLifetimeSec: number
    network?: ArkadeNetworkName
  },
) {
  const arkSecretHex = input.arkSecretHex.trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(arkSecretHex)) {
    throw new Error('A v0.3 listing needs the wallet seed')
  }
  requireV03WindowSec(input.coinLifetimeSec)
  return {
    tradeKey: deskListingKey(arkSecretHex, listing.d),
    relays,
    priceSats: listing.priceSats,
    bondRatio: listing.bondRatio,
    coinLifetimeSec: input.coinLifetimeSec,
    network: input.network ?? ARKADE_NETWORK,
    market: listing.market ?? listing.category,
  }
}
