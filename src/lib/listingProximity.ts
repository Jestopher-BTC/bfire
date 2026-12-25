import { distanceKm } from './geohash'
import {
  listingApproxPoint,
  listingFulfillment,
  listingMatchesRadius,
} from './listingLocation'
import { formatApproxDistance, type DistanceUnit } from './distanceUnits'
import type { UserLocation } from './userLocation'
import type { Listing } from '../types'

export type MarketScope = 'nearby' | 'ships' | 'digital' | 'all'
export type MarketSort = 'nearest' | 'newest' | 'price'

export function listingDistanceKm(
  listing: Pick<Listing, 'approxLat' | 'approxLng' | 'geohash'>,
  origin: { lat: number; lon: number } | null,
): number | null {
  if (!origin) return null
  const point = listingApproxPoint(listing)
  if (!point) return null
  return distanceKm(origin, point)
}

export function listingDistanceLabel(
  listing: Pick<Listing, 'approxLat' | 'approxLng' | 'geohash' | 'fulfillment' | 'event'>,
  origin: { lat: number; lon: number } | null,
  unit?: DistanceUnit,
): string {
  const fulfillment = listingFulfillment(listing)
  if (fulfillment === 'digital' || fulfillment === 'shipping') return ''
  const km = listingDistanceKm(listing, origin)
  return km == null ? '' : formatApproxDistance(km, unit)
}

export function isLocalPickupListing(listing: Listing): boolean {
  const fulfillment = listingFulfillment(listing)
  return fulfillment === 'meetup' || fulfillment === 'both'
}

export function listingMatchesScope(
  listing: Listing,
  scope: MarketScope,
  origin: { lat: number; lon: number } | null,
  radiusKm: number | null,
): boolean {
  const fulfillment = listingFulfillment(listing)
  if (scope === 'digital') return fulfillment === 'digital'
  if (scope === 'ships') return fulfillment === 'shipping' || fulfillment === 'both'
  if (scope === 'nearby') {
    if (!isLocalPickupListing(listing)) return false
    return listingMatchesRadius(listing, origin, radiusKm)
  }
  if (!origin || radiusKm == null) return true
  if (fulfillment === 'meetup') return listingMatchesRadius(listing, origin, radiusKm)
  return true
}

export function listingCreatedAt(listing: Listing): number {
  const published = listing.event?.tags?.find((tag) => tag[0] === 'published_at')?.[1]
  const tagged = published ? Number(published) : NaN
  if (Number.isFinite(tagged) && tagged > 0) return tagged
  return listing.event?.created_at ?? 0
}

export function sortMarketListings(
  listings: Listing[],
  sort: MarketSort,
  origin: { lat: number; lon: number } | null,
): Listing[] {
  const next = [...listings]
  if (sort === 'price') {
    next.sort((a, b) => a.priceSats - b.priceSats || listingCreatedAt(b) - listingCreatedAt(a))
    return next
  }
  if (sort === 'nearest' && origin) {
    next.sort((a, b) => {
      const aKm = listingDistanceKm(a, origin)
      const bKm = listingDistanceKm(b, origin)
      if (aKm == null && bKm == null) return listingCreatedAt(b) - listingCreatedAt(a)
      if (aKm == null) return 1
      if (bKm == null) return -1
      return aKm - bKm || listingCreatedAt(b) - listingCreatedAt(a)
    })
    return next
  }
  next.sort((a, b) => listingCreatedAt(b) - listingCreatedAt(a))
  return next
}

export function originFromLocation(location: UserLocation | null): { lat: number; lon: number } | null {
  if (!location) return null
  return { lat: location.lat, lon: location.lon }
}
