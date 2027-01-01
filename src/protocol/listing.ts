import { finalizeEvent, generateSecretKey, getPublicKey, type Event as NostrEvent, type EventTemplate } from 'nostr-tools/pure'
import { decode, naddrEncode } from 'nostr-tools/nip19'
import { hexToBytes } from '../lib/bytes'
import { decodeGeohash, parseRadiusKm } from '../lib/geohash'
import { forfeitLabelFor } from '../lib/forfeitRegistry'
import { parseFulfillment, parseShippingRegion } from '../lib/listingLocation'
import {
  BTC_MARKET_TAG,
  clampBtcBondRatio,
  listingBtcSide,
  listingPaymentRail,
  parsePaymentRail,
} from '../lib/btcOffers'
import type {
  BtcSide,
  FulfillmentKind,
  Listing,
  ListingMarket,
  ListingStatus,
  PaymentRail,
  PracticeScenarioId,
  ShippingRegion,
} from '../types'
import {
  DEFAULT_ARK_SERVER,
  DEFAULT_BOND_RATIO,
  DEFAULT_BTC_BOND_RATIO,
  DEFAULT_FORFEIT,
  DEFAULT_TIMEOUT_SEC,
  UNSTATED_TIMEOUT_SEC,
  LISTING_KIND,
  MAX_LISTING_EVENT_BYTES,
  type ArkadeNetworkName,
} from './constants'
import { stampListingNetworkTags } from './networkIsolation'
import { arkadeNetwork } from '../ark/config'

/** Canonical public origin for listing links published to Nostr. Never localhost. */
export const BFIRE_PUBLIC_ORIGIN = 'https://bfire.org'
export const LISTING_TRADE_FOOTER_PREFIX = 'Trade on ₿Fire: '
const LISTING_PUBKEY_HEX_RE = /^[0-9a-f]{64}$/
const LISTING_TRADE_FOOTER_RE =
  /(?:\n+)?Trade on ₿Fire: https:\/\/bfire\.org\/(?:item\/[^\s]+|l\/[0-9a-fA-F]{64}\/[^\s]+)$/

export interface ListingDraft {
  d?: string
  title: string
  summary: string
  description: string
  priceSats: number
  geohash: string
  location: string
  bondRatio: number
  timeoutSec: number
  forfeit: string
  forfeitLabel?: string
  expirationHours: number
  image: string
  images?: string[]
  category: string
  arkServer?: string
  status?: ListingStatus
  tradePubkey?: string
  fulfillment?: FulfillmentKind
  shippingRegion?: ShippingRegion
  customRegion?: string
  radiusKm?: number
  scenarioId?: PracticeScenarioId
  scenarioBadge?: string
  reputationAttached?: boolean
  restock?: boolean
  market?: ListingMarket
  btcSide?: BtcSide
  paymentRail?: PaymentRail
  premiumPct?: number
  fiatMinUsd?: number
  fiatMaxUsd?: number
}

function tag(event: NostrEvent, name: string): string | undefined {
  return event.tags.find((t) => t[0] === name)?.[1]
}

export function listingImages(listing: Pick<Listing, 'image'> & { images?: string[] }): string[] {
  const fromArray = Array.isArray(listing.images)
    ? listing.images.map((url) => url.trim()).filter(Boolean)
    : []
  if (fromArray.length) return fromArray
  return listing.image?.trim() ? [listing.image.trim()] : []
}

export function listingCoverImage(listing: Pick<Listing, 'image'> & { images?: string[] }, fallback = '/listings/camera.svg'): string {
  return listingImages(listing)[0] || fallback
}

export function listingImageTagsFromDraft(draft: Pick<ListingDraft, 'image' | 'images'>): string[][] {
  const urls = (draft.images?.length ? draft.images : draft.image ? [draft.image] : [])
    .map((url) => url.trim())
    .filter(Boolean)
  return urls.map((url) => ['image', url])
}

function imageUrlsFromEvent(event: NostrEvent): string[] {
  return event.tags
    .filter((item) => item[0] === 'image' && item[1]?.trim())
    .map((item) => item[1].trim())
}

function eventHasTag(event: Pick<NostrEvent, 'tags'>, name: string, value?: string): boolean {
  return event.tags.some((item) => item[0] === name && (value == null || item[1] === value))
}

export function listingRestockFromEvent(event: Pick<NostrEvent, 'tags'> | null | undefined): boolean {
  const value = event?.tags?.find((item) => item[0] === 'restock')?.[1]?.trim().toLowerCase()
  return value === '1' || value === 'true' || value === 'on' || value === 'yes'
}

export function listingKeepsLive(
  listing: (Pick<Listing, 'restock'> & { event?: Pick<Listing['event'], 'tags'> | null }) | null | undefined,
): boolean {
  if (listing?.restock === true) return true
  if (listing?.restock === false) return false
  return listingRestockFromEvent(listing?.event)
}

function parseOptionalNumber(value: string | undefined): number | undefined {
  if (value == null || value === '') return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function listingMarketFromEvent(event: NostrEvent): ListingMarket {
  if (eventHasTag(event, 't', BTC_MARKET_TAG) || tag(event, 'market') === 'btc' || tag(event, 't') === 'btc') {
    return 'btc'
  }
  return 'goods'
}

export function listingNaddrFor(pubkey: string, identifier: string): string {
  return naddrEncode({
    identifier,
    pubkey,
    kind: LISTING_KIND,
  })
}

export function normalizeListingPubkey(pubkey: string): string {
  const normalized = pubkey.trim().toLowerCase()
  if (!LISTING_PUBKEY_HEX_RE.test(normalized)) {
    throw new Error('Listing URLs need a lowercase 64-character hex pubkey.')
  }
  return normalized
}

export function isListingPubkeyHex(pubkey: string): boolean {
  return LISTING_PUBKEY_HEX_RE.test(pubkey.trim().toLowerCase())
}

/** In-app and public path for a listing. Contains no NIP-19 prefixes. */
export function listingPublicPath(pubkey: string, dTag: string): string {
  return `/l/${normalizeListingPubkey(pubkey)}/${encodeURIComponent(dTag)}`
}

export function listingItemUrl(pubkey: string, dTag: string): string {
  return `${BFIRE_PUBLIC_ORIGIN}${listingPublicPath(pubkey, dTag)}`
}

function isBfireListingRefUrl(value: string | undefined): boolean {
  return Boolean(value && /^https:\/\/bfire\.org\/(?:item\/|l\/)/.test(value))
}

export function listingTradeFooter(url: string): string {
  return `${LISTING_TRADE_FOOTER_PREFIX}${url}`
}

export function stripListingTradeFooter(content: string): string {
  let next = content.replace(/\s+$/u, '')
  while (LISTING_TRADE_FOOTER_RE.test(next)) {
    next = next.replace(LISTING_TRADE_FOOTER_RE, '').replace(/\s+$/u, '')
  }
  return next
}

export function withListingTradeFooter(description: string, url: string): string {
  const body = stripListingTradeFooter(description)
  const footer = listingTradeFooter(url)
  return body ? `${body}\n\n${footer}` : footer
}

export function listingReferenceTags(tags: string[][], url: string): string[][] {
  const withoutDupes = tags.filter((item) => !(item[0] === 'r' && (item[1] === url || isBfireListingRefUrl(item[1]))))
  return [...withoutDupes, ['r', url]]
}

function parseScenarioId(value: string | undefined): PracticeScenarioId | undefined {
  if (
    value === 'reliable' ||
    value === 'address-changer' ||
    value === 'ghost' ||
    value === 'last-minute' ||
    value === 'refund-50' ||
    value === 'gavin'
  ) {
    return value
  }
  return undefined
}

export function listingFromEvent(event: NostrEvent, sample = false): Listing | null {
  if (event.kind !== LISTING_KIND) return null
  const d = tag(event, 'd')
  const title = tag(event, 'title')
  const price = event.tags.find((t) => t[0] === 'price')
  if (!d || !title || !price?.[1]) return null
  // Any client can publish kind 30402. A "50 USD" price must never read as 50 sats.
  const priceSats = Number(price[1])
  if (!Number.isSafeInteger(priceSats) || priceSats <= 0) return null
  if (price[2] && !/^sats?$/i.test(price[2])) return null
  const bondRatio = Number(
    tag(event, 'bond_ratio') ??
      (listingMarketFromEvent(event) === 'btc' ? DEFAULT_BTC_BOND_RATIO : DEFAULT_BOND_RATIO),
  )
  const timeoutSec = Number(tag(event, 'timeout_sec') ?? UNSTATED_TIMEOUT_SEC)
  if (!(bondRatio > 0 && bondRatio <= 1) || !Number.isSafeInteger(timeoutSec) || timeoutSec <= 0) return null
  const expiration = Number(tag(event, 'expiration') ?? 0)
  if (expiration && expiration < Math.floor(Date.now() / 1000)) return null
  const geohash = tag(event, 'g') ?? ''
  const decoded = geohash ? decodeGeohash(geohash) : null
  const forfeit = tag(event, 'forfeit') ?? DEFAULT_FORFEIT
  const fulfillment = parseFulfillment(tag(event, 'fulfillment'))
  const images = imageUrlsFromEvent(event)
  const listing: Listing = {
    id: `${event.pubkey}:${d}`,
    d,
    pubkey: event.pubkey,
    title,
    summary: stripListingTradeFooter(tag(event, 'summary') ?? ''),
    description: stripListingTradeFooter(event.content),
    priceSats,
    geohash,
    location: tag(event, 'location') ?? '',
    status: listingStatusFromEvent(event),
    arkServer: tag(event, 'ark_server') ?? DEFAULT_ARK_SERVER,
    bondRatio,
    timeoutSec,
    forfeit,
    forfeitAddress: forfeit,
    forfeitLabel: forfeitLabelFor(forfeit, tag(event, 'forfeit_label') ?? ''),
    expiration,
    image: images[0] ?? '',
    images,
    category: listingMarketFromEvent(event) === 'btc' ? 'btc' : (tag(event, 't') ?? 'goods'),
    market: listingMarketFromEvent(event),
    btcSide: listingMarketFromEvent(event) === 'btc' ? listingBtcSide({ event, market: 'btc', category: 'btc' }) : undefined,
    paymentRail:
      listingMarketFromEvent(event) === 'btc'
        ? listingPaymentRail({ event, paymentRail: parsePaymentRail(tag(event, 'rail')) })
        : undefined,
    premiumPct: listingMarketFromEvent(event) === 'btc' ? parseOptionalNumber(tag(event, 'premium')) ?? 0 : undefined,
    fiatMinUsd: listingMarketFromEvent(event) === 'btc' ? parseOptionalNumber(tag(event, 'fiat_min')) : undefined,
    fiatMaxUsd: listingMarketFromEvent(event) === 'btc' ? parseOptionalNumber(tag(event, 'fiat_max')) : undefined,
    fulfillment,
    shippingRegion: parseShippingRegion(tag(event, 'region')),
    customRegion: tag(event, 'custom_region') ?? '',
    radiusKm: parseRadiusKm(tag(event, 'radius')),
    approxLat: decoded?.lat,
    approxLng: decoded?.lon,
    scenarioId: parseScenarioId(tag(event, 'scenario')),
    scenarioBadge: tag(event, 'scenario_badge') ?? '',
    reputationAttached: tag(event, 'reputation') !== 'off' && tag(event, 'reputation') !== 'anonymous',
    restock: listingRestockFromEvent(event),
    tradePubkey: (() => {
      const tp = event.tags.find((item) => item[0] === 'tp')
      const value = tp?.[1] ?? ''
      return /^[0-9a-f]{64}$/i.test(value) ? value.toLowerCase() : undefined
    })(),
    event,
    naddr: listingNaddrFor(event.pubkey, d),
    sample,
  }
  return listing
}

export function listingStatusFromEvent(event: Pick<NostrEvent, 'tags'>): ListingStatus {
  const status = tag(event as NostrEvent, 'status')
  if (status === 'sold') return 'sold'
  if (status === 'pending' || status === 'locked') return 'pending'
  return 'active'
}

export function listingPublishedStatus(listing: Pick<Listing, 'event'>, status: ListingStatus): boolean {
  return listingStatusFromEvent(listing.event) === status
}

export function listingPublishedSold(listing: Pick<Listing, 'status' | 'event'>): boolean {
  return listing.status === 'sold' && listingPublishedStatus(listing, 'sold')
}

export function unsignedListingStatusEvent(
  listing: Listing,
  status: ListingStatus,
  now = Math.floor(Date.now() / 1000),
): EventTemplate {
  const created_at = Math.max(now, (listing.event.created_at ?? 0) + 1)
  const sourceTags = listing.event?.tags?.length ? listing.event.tags : []
  const tags = sourceTags.filter((item) => item[0] !== 'status').map((item) => [...item])
  const existingD = tags.find((item) => item[0] === 'd')
  if (!existingD) {
    tags.unshift(['d', listing.d])
  } else if (existingD[1] !== listing.d) {
    existingD[1] = listing.d
  }
  if (!tags.some((item) => item[0] === 'title')) tags.push(['title', listing.title])
  if (!tags.some((item) => item[0] === 'summary')) tags.push(['summary', listing.summary])
  if (!tags.some((item) => item[0] === 'price')) tags.push(['price', String(listing.priceSats), 'sat'])
  if (!tags.some((item) => item[0] === 'location')) tags.push(['location', listing.location])
  if (!tags.some((item) => item[0] === 'image')) {
    for (const url of listingImages(listing)) tags.push(['image', url])
  }
  const withoutRestock = tags.filter((item) => item[0] !== 'restock')
  if (listing.restock) withoutRestock.push(['restock', '1'])
  withoutRestock.push(['status', status])
  const itemUrl = listingItemUrl(listing.pubkey, listing.d)
  return {
    kind: LISTING_KIND,
    created_at,
    content: withListingTradeFooter(listing.event?.content || listing.description, itemUrl),
    tags: stampListingNetworkTags(listingReferenceTags(withoutRestock, itemUrl), arkadeNetwork()),
  }
}

export function unsignedSoldListingEvent(listing: Listing, now = Math.floor(Date.now() / 1000)): EventTemplate {
  return unsignedListingStatusEvent(listing, 'sold', now)
}

/** Republish the same listing with the restock flag on or off. Enabling restock also restores a pending listing to active. */
export function unsignedListingRestockEvent(
  listing: Listing,
  restock: boolean,
  now = Math.floor(Date.now() / 1000),
): EventTemplate {
  const nextStatus: ListingStatus = restock && listing.status === 'pending' ? 'active' : listing.status
  const next = unsignedListingStatusEvent({ ...listing, restock, status: nextStatus }, nextStatus, now)
  return next
}

export function unsignedListingEvent(
  draft: ListingDraft,
  authorPubkey: string,
  network: ArkadeNetworkName = arkadeNetwork(),
): EventTemplate {
  if (!/^[0-9a-f]{64}$/i.test(authorPubkey)) {
    throw new Error('Listing events need the author pubkey so the BFire listing link can be computed before signing.')
  }
  const now = Math.floor(Date.now() / 1000)
  const d = draft.d ?? `bfire-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  const expiration = now + Math.max(1, draft.expirationHours) * 3600
  const btc = draft.market === 'btc' || draft.category === 'btc'
  const rail = draft.paymentRail ?? 'zelle'
  const bondRatio = btc
    ? clampBtcBondRatio(draft.bondRatio || DEFAULT_BTC_BOND_RATIO)
    : draft.bondRatio || DEFAULT_BOND_RATIO
  const itemUrl = listingItemUrl(authorPubkey, d)
  return {
    kind: LISTING_KIND,
    created_at: now,
    content: withListingTradeFooter(draft.description, itemUrl),
    tags: stampListingNetworkTags([
      ['d', d],
      ['title', draft.title],
      ['summary', stripListingTradeFooter(draft.summary)],
      ['price', String(draft.priceSats), 'sat'],
      ['g', draft.geohash],
      ['location', draft.location],
      ['status', draft.status ?? 'active'],
      ['ark_server', draft.arkServer ?? DEFAULT_ARK_SERVER],
      ['bond_ratio', String(bondRatio)],
      ['timeout_sec', String(draft.timeoutSec || DEFAULT_TIMEOUT_SEC)],
      ['forfeit', draft.forfeit || DEFAULT_FORFEIT],
      ...(draft.forfeitLabel ? ([['forfeit_label', draft.forfeitLabel]] as string[][]) : []),
      ...listingImageTagsFromDraft(draft),
      ['t', btc ? 'btc' : draft.category || 'goods'],
      ['t', 'bfire'],
      ...(btc
        ? ([
            ['t', BTC_MARKET_TAG],
            ['t', rail],
            ['market', 'btc'],
            ['side', draft.btcSide ?? 'sell'],
            ['rail', rail],
            ['premium', String(draft.premiumPct ?? 0)],
            ...(draft.fiatMinUsd != null ? ([['fiat_min', String(draft.fiatMinUsd)]] as string[][]) : []),
            ...(draft.fiatMaxUsd != null ? ([['fiat_max', String(draft.fiatMaxUsd)]] as string[][]) : []),
          ] as string[][])
        : []),
      ['fulfillment', btc ? 'digital' : (draft.fulfillment ?? 'meetup')],
      ...(draft.shippingRegion ? ([['region', draft.shippingRegion]] as string[][]) : []),
      ...(draft.customRegion ? ([['custom_region', draft.customRegion]] as string[][]) : []),
      ...(draft.radiusKm ? ([['radius', String(draft.radiusKm)]] as string[][]) : []),
      ...(draft.scenarioId ? ([['scenario', draft.scenarioId]] as string[][]) : []),
      ...(draft.scenarioBadge ? ([['scenario_badge', draft.scenarioBadge]] as string[][]) : []),
      ['reputation', draft.reputationAttached === false ? 'off' : 'on'],
      ...(draft.restock ? ([['restock', '1']] as string[][]) : []),
      ['published_at', String(now)],
      ['expiration', String(expiration)],
      ['alt', `BFire listing: ${draft.title}`],
      ...(draft.tradePubkey && /^[0-9a-f]{64}$/i.test(draft.tradePubkey)
        ? ([['tp', draft.tradePubkey.toLowerCase(), 'v1']] as string[][])
        : []),
      ['r', itemUrl],
    ], network),
  }
}

export function buildListingEvent(draft: ListingDraft, secretHex: string): NostrEvent {
  const secret = hexToBytes(secretHex)
  return finalizeEvent(unsignedListingEvent(draft, getPublicKey(secret)), secret)
}

export function signListingWithKey(draft: ListingDraft, secret = generateSecretKey()): NostrEvent {
  return buildListingEvent(draft, Array.from(secret, (b) => b.toString(16).padStart(2, '0')).join(''))
}

export function pubkeyOf(secretHex: string): string {
  return getPublicKey(hexToBytes(secretHex))
}

export interface ListingShareLookup {
  pubkey?: string
  identifier: string
}

export function parseListingShareId(id: string): ListingShareLookup {
  const raw = id.trim()
  try {
    const decoded = decode(raw)
    if (decoded.type === 'naddr' && decoded.data.identifier) {
      return { pubkey: decoded.data.pubkey, identifier: decoded.data.identifier }
    }
  } catch {
    // Fall through to pubkey:d or bare d-tag ids.
  }
  const colon = raw.indexOf(':')
  if (colon === 64 && /^[0-9a-f]{64}$/i.test(raw.slice(0, 64)) && raw.slice(65)) {
    return { pubkey: raw.slice(0, 64).toLowerCase(), identifier: raw.slice(65) }
  }
  return { identifier: raw }
}

export function findListingByShareId(listings: Listing[], id: string): Listing | undefined {
  const direct = listings.find((item) => item.naddr === id || item.id === id || item.d === id)
  if (direct) return direct
  const lookup = parseListingShareId(id)
  if (lookup.pubkey) {
    return listings.find((item) => item.d === lookup.identifier && item.pubkey === lookup.pubkey)
  }
  return listings.find((item) => item.d === lookup.identifier)
}

export function listingEventByteLength(event: NostrEvent): number {
  return new TextEncoder().encode(JSON.stringify(event)).length
}

export function listingFitsRelays(event: NostrEvent): boolean {
  return listingEventByteLength(event) <= MAX_LISTING_EVENT_BYTES
}

export function assertListingFitsRelays(event: NostrEvent): void {
  const bytes = listingEventByteLength(event)
  if (bytes > MAX_LISTING_EVENT_BYTES) {
    throw new Error(
      `This listing is ${bytes} bytes. Public relays usually reject events over ${MAX_LISTING_EVENT_BYTES} bytes. Use a smaller photo and try again.`,
    )
  }
}
