import type { EventTemplate } from 'nostr-tools/pure'
import { requireV03WindowSec } from '../../ark/bondEscrow1/coinLifetime'
import { bondListingParams, bondListingParamsJson } from '../../ark/bondEscrow1/listingParams'
import type { BondNetwork } from '../../ark/bondEscrow1/terms'
import { bondAmounts } from '../payoff'
import { isHex32 } from './canonical'
import { CHAT_EXT, DELIVERY_EXT } from './ext'
import { MAX_LISTING_LIFE_SEC, v03ListingTags, type V03Listing } from './listing'
import { BF_VERSION } from './types'
import { stampListingNetworkTags } from '../networkIsolation'
import { arkadeNetwork } from '../../ark/config'

const V03_TAG_NAMES = new Set(['bf', 'relays', 'contract', 'ext'])
const WSS_RELAY = /^wss:\/\/[^\s]+$/

export interface V03ListingWriteInput {
  tradeKey: string
  relays: string[]
  priceSats: number
  bondRatio: number
  /** Coin lifetime in seconds, from the seller's coins. The window is derived from this. */
  coinLifetimeSec: number
  network: BondNetwork
  market?: string
}

/** Goods trades need chat and a way to send a delivery address. */
export const GOODS_LISTING_EXT = [CHAT_EXT, DELIVERY_EXT] as const

function tagValue(tags: string[][], name: string): string | undefined {
  return tags.find((tag) => tag[0] === name)?.[1]
}

function isBtcListingTags(tags: string[][], market?: string): boolean {
  if (market === 'btc') return true
  return tags.some((tag) => (tag[0] === 'market' && tag[1] === 'btc') || (tag[0] === 't' && tag[1] === 'bfire-btc'))
}

/** Relays the seller reads offers on. v0.3 allows 1 to 3. */
export function v03ListingRelays(relays: string[]): string[] {
  const next: string[] = []
  const seen = new Set<string>()
  for (const relay of relays) {
    const url = relay.trim().replace(/\/+$/, '')
    if (!WSS_RELAY.test(url) || seen.has(url)) continue
    seen.add(url)
    next.push(url)
    if (next.length === 3) break
  }
  return next
}

export function listingExpiration(tags: string[][]): number | null {
  const text = tagValue(tags, 'expiration') ?? ''
  if (!/^[0-9]{1,12}$/.test(text)) return null
  const expiration = Number(text)
  return expiration > 0 ? expiration : null
}

function requireExpiration(event: Pick<EventTemplate, 'created_at' | 'tags'>): number {
  const expiration = listingExpiration(event.tags)
  if (expiration == null) throw new Error('A v0.3 listing needs a valid expiration tag')
  if (expiration <= event.created_at) throw new Error('A v0.3 listing needs an expiration after created_at')
  return expiration
}

function capExpiration(event: EventTemplate): EventTemplate {
  const expiration = requireExpiration(event)
  const latest = event.created_at + MAX_LISTING_LIFE_SEC
  if (expiration <= latest) return event
  return {
    ...event,
    tags: event.tags.map((tag) => (tag[0] === 'expiration' ? ['expiration', String(latest)] : [...tag])),
  }
}

function v03TagsFor(input: V03ListingWriteInput, expiration: number): string[][] {
  const tradeKey = input.tradeKey.trim().toLowerCase()
  if (!isHex32(tradeKey)) throw new Error('A v0.3 listing needs the seller trade key')
  const relays = v03ListingRelays(input.relays)
  if (relays.length < 1) throw new Error('A v0.3 listing needs 1 to 3 relays')
  const bonds = bondAmounts(input.priceSats, input.bondRatio)
  const params = bondListingParams({
    network: input.network,
    buyerDeposit: bonds.buyerBond,
    sellerDeposit: bonds.sellerBond,
    window: requireV03WindowSec(input.coinLifetimeSec),
  })
  const listing: V03Listing = {
    tradeKey,
    relays,
    contracts: [{ id: 'bond-escrow-arkade/1', params: bondListingParamsJson(params) }],
    requiredExt: [...GOODS_LISTING_EXT],
    expiration,
  }
  return v03ListingTags(listing)
}

/**
 * Add v0.3 tags beside the v0.2 tags. Bitcoin-for-cash listings stay v0.2 only.
 * The v0.2 tags stay in place so an older app can still read the listing.
 */
export function attachV03ListingTags(event: EventTemplate, input: V03ListingWriteInput): EventTemplate {
  if (isBtcListingTags(event.tags, input.market)) return event
  const capped = capExpiration(event)
  const expiration = requireExpiration(capped)
  const withoutV03 = capped.tags.filter((tag) => !V03_TAG_NAMES.has(tag[0] ?? ''))
  const tags = stampListingNetworkTags(withoutV03, input.network)
  tags.push(...v03TagsFor(input, expiration))
  return { ...capped, tags }
}

export function eventHasV03ListingTags(tags: string[][]): boolean {
  return tags.some((tag) => tag[0] === 'bf' && tag[1] === BF_VERSION)
}

/**
 * Publish the same listing again with a new expiration.
 * Status, restock and both tag sets stay as they are, so an open trade keeps its listing.
 */
export function unsignedRelistListingEvent(
  listing: {
    d: string
    title: string
    event: { created_at: number; content: string; tags: string[][] }
  },
  options: {
    now?: number
    lifeSec?: number
    attachV03?: V03ListingWriteInput
  } = {},
): EventTemplate {
  const now = options.now ?? Math.floor(Date.now() / 1000)
  const created_at = Math.max(now, (listing.event.created_at ?? 0) + 1)
  const lifeSec = Math.min(Math.max(1, options.lifeSec ?? 7 * 24 * 60 * 60), MAX_LISTING_LIFE_SEC)
  const expiration = created_at + lifeSec
  const tags = listing.event.tags
    .filter((tag) => tag[0] !== 'expiration')
    .map((tag) => [...tag])
  if (!tags.some((tag) => tag[0] === 'd')) tags.unshift(['d', listing.d])
  if (!tags.some((tag) => tag[0] === 'title')) tags.push(['title', listing.title])
  tags.push(['expiration', String(expiration)])
  const stamped = stampListingNetworkTags(tags, options.attachV03?.network ?? arkadeNetwork())
  const next: EventTemplate = {
    kind: 30402,
    created_at,
    content: listing.event.content,
    tags: stamped,
  }
  if (options.attachV03) return attachV03ListingTags(next, options.attachV03)
  if (eventHasV03ListingTags(next.tags)) requireExpiration(next)
  return next
}
