import { decodeGeohash, distanceKm, parseRadiusKm } from './geohash'
import { formatRadius, type DistanceUnit } from './distanceUnits'
import type { FulfillmentKind, Listing, ShippingRegion } from '../types'

export const FULFILLMENT_OPTIONS: Array<{ id: FulfillmentKind; label: string }> = [
  { id: 'shipping', label: 'Shipping' },
  { id: 'meetup', label: 'Local Meetup' },
  { id: 'both', label: 'Both' },
  { id: 'digital', label: 'Digital / Remote' },
]

export const SHIPPING_REGION_OPTIONS: Array<{ id: ShippingRegion; label: string }> = [
  { id: 'worldwide', label: 'Worldwide' },
  { id: 'us', label: 'US only' },
  { id: 'eu', label: 'EU / Regional' },
  { id: 'custom', label: 'Custom region' },
]

export function parseFulfillment(value: string | undefined): FulfillmentKind {
  if (value === 'shipping' || value === 'meetup' || value === 'both' || value === 'digital') return value
  return 'meetup'
}

export function parseShippingRegion(value: string | undefined): ShippingRegion | undefined {
  if (value === 'worldwide' || value === 'us' || value === 'eu' || value === 'custom') return value
  return undefined
}

export function listingFulfillment(listing: Pick<Listing, 'fulfillment' | 'event'>): FulfillmentKind {
  if (listing.fulfillment) return listing.fulfillment
  const tag = listing.event?.tags?.find((item) => item[0] === 'fulfillment')?.[1]
  return parseFulfillment(tag)
}

export function listingRadiusKm(listing: Pick<Listing, 'radiusKm' | 'event' | 'fulfillment'>): number | undefined {
  if (typeof listing.radiusKm === 'number') return listing.radiusKm
  const tagged = parseRadiusKm(listing.event?.tags?.find((item) => item[0] === 'radius')?.[1])
  if (tagged) return tagged
  const fulfillment = listingFulfillment(listing)
  return fulfillment === 'meetup' || fulfillment === 'both' ? 15 : undefined
}

export function listingApproxPoint(
  listing: Pick<Listing, 'approxLat' | 'approxLng' | 'geohash'>,
): { lat: number; lon: number } | null {
  if (typeof listing.approxLat === 'number' && typeof listing.approxLng === 'number') {
    return { lat: listing.approxLat, lon: listing.approxLng }
  }
  return listing.geohash ? decodeGeohash(listing.geohash) : null
}

export function listingMatchesFulfillment(
  listing: Listing,
  filter: FulfillmentKind | 'all',
): boolean {
  if (filter === 'all') return true
  const fulfillment = listingFulfillment(listing)
  if (filter === 'shipping') return fulfillment === 'shipping' || fulfillment === 'both'
  if (filter === 'meetup') return fulfillment === 'meetup' || fulfillment === 'both'
  return fulfillment === filter
}

export function listingMatchesRadius(
  listing: Listing,
  origin: { lat: number; lon: number } | null,
  radiusKm: number | null,
): boolean {
  if (!origin || !radiusKm) return true
  const fulfillment = listingFulfillment(listing)
  if (fulfillment === 'digital' || fulfillment === 'shipping') return true
  const point = listingApproxPoint(listing)
  if (!point) return true
  const listingRadius = listingRadiusKm(listing) ?? 0
  return distanceKm(origin, point) <= radiusKm + listingRadius
}

export function fulfillmentLabel(listing: Listing, unit?: DistanceUnit): string {
  const fulfillment = listingFulfillment(listing)
  if (fulfillment === 'digital') return 'Digital / Remote'
  if (fulfillment === 'shipping') {
    const region = listing.shippingRegion ?? parseShippingRegion(listing.event?.tags?.find((item) => item[0] === 'region')?.[1])
    if (region === 'us') return 'Ships · US only'
    if (region === 'eu') return 'Ships · EU / Regional'
    if (region === 'custom') return listing.customRegion ? `Ships · ${listing.customRegion}` : 'Ships · Custom region'
    return 'Ships · Worldwide'
  }
  if (fulfillment === 'both') {
    const radius = listingRadiusKm(listing)
    return radius ? `Ships or meetup · ${formatRadius(radius, unit)}` : 'Ships or meetup'
  }
  const radius = listingRadiusKm(listing)
  return radius ? `Meetup · ${formatRadius(radius, unit)}` : 'Local meetup'
}
