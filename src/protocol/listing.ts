import { finalizeEvent, generateSecretKey, getPublicKey, type Event as NostrEvent, type EventTemplate } from 'nostr-tools/pure'
import { decode, naddrEncode } from 'nostr-tools/nip19'
import { hexToBytes } from '../lib/bytes'
import { decodeGeohash, parseRadiusKm } from '../lib/geohash'
import { forfeitLabelFor } from '../lib/forfeitRegistry'
import { parseFulfillment, parseShippingRegion } from '../lib/listingLocation'
import type { FulfillmentKind, Listing, ListingStatus, PracticeScenarioId, ShippingRegion } from '../types'
import {
  DEFAULT_ARK_SERVER,
  DEFAULT_BOND_RATIO,
  DEFAULT_FORFEIT,
  DEFAULT_TIMEOUT_SEC,
  LISTING_KIND,
  MAX_LISTING_EVENT_BYTES,
} from './constants'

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

function parseScenarioId(value: string | undefined): PracticeScenarioId | undefined {
  if (
    value === 'reliable' ||
    value === 'address-changer' ||
    value === 'ghost' ||
    value === 'last-minute' ||
    value === 'refund-50'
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
    summary: tag(event, 'summary') ?? '',
    description: event.content,
    priceSats: Number(price[1]),
    geohash,
    location: tag(event, 'location') ?? '',
    status: listingStatusFromEvent(event),
    arkServer: tag(event, 'ark_server') ?? DEFAULT_ARK_SERVER,
    bondRatio: Number(tag(event, 'bond_ratio') ?? DEFAULT_BOND_RATIO),
    timeoutSec: Number(tag(event, 'timeout_sec') ?? DEFAULT_TIMEOUT_SEC),
    forfeit,
    forfeitAddress: forfeit,
    forfeitLabel: forfeitLabelFor(forfeit, tag(event, 'forfeit_label') ?? ''),
    expiration,
    image: images[0] ?? '',
    images,
    category: tag(event, 't') ?? 'goods',
    fulfillment,
    shippingRegion: parseShippingRegion(tag(event, 'region')),
    customRegion: tag(event, 'custom_region') ?? '',
    radiusKm: parseRadiusKm(tag(event, 'radius')),
    approxLat: decoded?.lat,
    approxLng: decoded?.lon,
    scenarioId: parseScenarioId(tag(event, 'scenario')),
    scenarioBadge: tag(event, 'scenario_badge') ?? '',
    reputationAttached: tag(event, 'reputation') !== 'off' && tag(event, 'reputation') !== 'anonymous',
    tradePubkey: (() => {
      const tp = event.tags.find((item) => item[0] === 'tp')
      const value = tp?.[1] ?? ''
      return /^[0-9a-f]{64}$/i.test(value) ? value.toLowerCase() : undefined
    })(),
    event,
    naddr: naddrEncode({
      identifier: d,
      pubkey: event.pubkey,
      kind: LISTING_KIND,
    }),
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
  tags.push(['status', status])
  return {
    kind: LISTING_KIND,
    created_at,
    content: listing.event?.content || listing.description,
    tags,
  }
}

export function unsignedSoldListingEvent(listing: Listing, now = Math.floor(Date.now() / 1000)): EventTemplate {
  return unsignedListingStatusEvent(listing, 'sold', now)
}

export function unsignedListingEvent(draft: ListingDraft): EventTemplate {
  const now = Math.floor(Date.now() / 1000)
  const d = draft.d ?? `bfire-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  const expiration = now + Math.max(1, draft.expirationHours) * 3600
  return {
    kind: LISTING_KIND,
    created_at: now,
    content: draft.description,
    tags: [
      ['d', d],
      ['title', draft.title],
      ['summary', draft.summary],
      ['price', String(draft.priceSats), 'sat'],
      ['g', draft.geohash],
      ['location', draft.location],
      ['status', draft.status ?? 'active'],
      ['ark_server', draft.arkServer ?? DEFAULT_ARK_SERVER],
      ['bond_ratio', String(draft.bondRatio || DEFAULT_BOND_RATIO)],
      ['timeout_sec', String(draft.timeoutSec || DEFAULT_TIMEOUT_SEC)],
      ['forfeit', draft.forfeit || DEFAULT_FORFEIT],
      ...(draft.forfeitLabel ? ([['forfeit_label', draft.forfeitLabel]] as string[][]) : []),
      ...listingImageTagsFromDraft(draft),
      ['t', draft.category || 'goods'],
      ['t', 'bfire'],
      ['fulfillment', draft.fulfillment ?? 'meetup'],
      ...(draft.shippingRegion ? ([['region', draft.shippingRegion]] as string[][]) : []),
      ...(draft.customRegion ? ([['custom_region', draft.customRegion]] as string[][]) : []),
      ...(draft.radiusKm ? ([['radius', String(draft.radiusKm)]] as string[][]) : []),
      ...(draft.scenarioId ? ([['scenario', draft.scenarioId]] as string[][]) : []),
      ...(draft.scenarioBadge ? ([['scenario_badge', draft.scenarioBadge]] as string[][]) : []),
      ['reputation', draft.reputationAttached === false ? 'off' : 'on'],
      ['published_at', String(now)],
      ['expiration', String(expiration)],
      ['alt', `BFire listing: ${draft.title}`],
      ...(draft.tradePubkey && /^[0-9a-f]{64}$/i.test(draft.tradePubkey)
        ? ([['tp', draft.tradePubkey.toLowerCase(), 'v1']] as string[][])
        : []),
    ],
  }
}

export function buildListingEvent(draft: ListingDraft, secretHex: string): NostrEvent {
  return finalizeEvent(unsignedListingEvent(draft), hexToBytes(secretHex))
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
