import { LISTING_KIND, LISTING_PUBKEY_HEX_RE } from './config.ts'

export interface NostrEvent {
  id: string
  pubkey: string
  created_at: number
  kind: number
  tags: string[][]
  content: string
  sig: string
}

export type FulfillmentKind = 'shipping' | 'meetup' | 'both' | 'digital'
export type ShippingRegion = 'worldwide' | 'us' | 'eu' | 'custom'
export type ListingStatus = 'active' | 'pending' | 'sold'

export interface OgListing {
  pubkey: string
  d: string
  title: string
  summary: string
  description: string
  priceSats: number
  location: string
  image: string
  images: string[]
  fulfillment: FulfillmentKind
  shippingRegion?: ShippingRegion
  customRegion: string
  radiusKm?: number
  status: ListingStatus
  createdAt: number
}

const TRADE_FOOTER_RE =
  /(?:\n+)?Trade on ₿Fire: https:\/\/bfire\.org\/(?:item\/[^\s]+|l\/[0-9a-fA-F]{64}\/[^\s]+)$/

function tag(event: Pick<NostrEvent, 'tags'>, name: string): string | undefined {
  return event.tags.find((item) => item[0] === name)?.[1]
}

function parseFulfillment(value: string | undefined): FulfillmentKind {
  if (value === 'shipping' || value === 'meetup' || value === 'both' || value === 'digital') return value
  return 'meetup'
}

function parseShippingRegion(value: string | undefined): ShippingRegion | undefined {
  if (value === 'worldwide' || value === 'us' || value === 'eu' || value === 'custom') return value
  return undefined
}

function parseRadiusKm(value: string | undefined): number | undefined {
  if (value == null || value === '') return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

export function stripListingTradeFooter(content: string): string {
  let next = content.replace(/\s+$/u, '')
  while (TRADE_FOOTER_RE.test(next)) {
    next = next.replace(TRADE_FOOTER_RE, '').replace(/\s+$/u, '')
  }
  return next
}

export function normalizeListingPubkey(pubkey: string): string | null {
  const normalized = pubkey.trim().toLowerCase()
  return LISTING_PUBKEY_HEX_RE.test(normalized) ? normalized : null
}

export function decodePathSegment(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function listingStatusFromEvent(event: Pick<NostrEvent, 'tags'>): ListingStatus {
  const status = tag(event, 'status')
  if (status === 'sold') return 'sold'
  if (status === 'pending' || status === 'locked') return 'pending'
  return 'active'
}

export function parseListingEvent(event: NostrEvent): OgListing | null {
  if (event.kind !== LISTING_KIND) return null
  const d = tag(event, 'd')?.trim()
  const title = tag(event, 'title')?.trim()
  const price = event.tags.find((item) => item[0] === 'price')
  if (!d || !title || !price?.[1]) return null
  const priceSats = Number(price[1])
  if (!Number.isSafeInteger(priceSats) || priceSats <= 0) return null
  if (price[2] && !/^sats?$/i.test(price[2])) return null
  const images = event.tags
    .filter((item) => item[0] === 'image' && item[1]?.trim())
    .map((item) => item[1].trim())
  return {
    pubkey: event.pubkey.toLowerCase(),
    d,
    title,
    summary: stripListingTradeFooter(tag(event, 'summary') ?? ''),
    description: stripListingTradeFooter(event.content ?? ''),
    priceSats,
    location: tag(event, 'location')?.trim() ?? '',
    image: images[0] ?? '',
    images,
    fulfillment: parseFulfillment(tag(event, 'fulfillment')),
    shippingRegion: parseShippingRegion(tag(event, 'region')),
    customRegion: tag(event, 'custom_region')?.trim() ?? '',
    radiusKm: parseRadiusKm(tag(event, 'radius')),
    status: listingStatusFromEvent(event),
    createdAt: event.created_at,
  }
}

export function newestListingEvent(events: NostrEvent[], pubkey: string, dTag: string): NostrEvent | null {
  let best: NostrEvent | null = null
  for (const event of events) {
    if (event.kind !== LISTING_KIND) continue
    if (event.pubkey.toLowerCase() !== pubkey) continue
    const d = event.tags.find((item) => item[0] === 'd')?.[1]
    if (d !== dTag) continue
    if (!best || event.created_at > best.created_at) best = event
  }
  return best
}

export function fulfillmentPills(listing: Pick<OgListing, 'location' | 'fulfillment' | 'shippingRegion' | 'customRegion' | 'radiusKm'>): string[] {
  const pills: string[] = []
  if (listing.location) pills.push(listing.location)
  if (listing.fulfillment === 'digital') {
    pills.push('Digital / Remote')
    return pills
  }
  if (listing.fulfillment === 'shipping' || listing.fulfillment === 'both') {
    if (listing.shippingRegion === 'us') pills.push('Ships · US only')
    else if (listing.shippingRegion === 'eu') pills.push('Ships · EU / Regional')
    else if (listing.shippingRegion === 'custom') {
      pills.push(listing.customRegion ? `Ships · ${listing.customRegion}` : 'Ships · Custom region')
    } else {
      pills.push('Shipping')
    }
  }
  if (listing.fulfillment === 'meetup' || listing.fulfillment === 'both') {
    pills.push('Local pickup')
  }
  return pills
}

export function listingShareLine(listing: Pick<OgListing, 'location' | 'fulfillment' | 'shippingRegion' | 'customRegion' | 'radiusKm'>): string {
  return fulfillmentPills(listing).join(' · ')
}
