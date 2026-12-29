import { distanceKm } from './geohash'
import {
  listingApproxPoint,
  listingFulfillment,
  listingMatchesRadius,
} from './listingLocation'
import { formatApproxDistance, type DistanceUnit } from './distanceUnits'
import { loadJson, saveJson, STORAGE_KEYS } from './storage'
import type { UserLocation } from './userLocation'
import type { Listing } from '../types'

export type MarketScope = 'nearby' | 'ships' | 'digital' | 'all'
export const MARKET_SORTS = ['newest', 'price-asc', 'price-desc', 'nearest'] as const
export type MarketSort = (typeof MARKET_SORTS)[number]
export const DEFAULT_MARKET_SORT: MarketSort = 'newest'

export const MARKET_SORT_OPTIONS: Array<{ id: MarketSort; label: string }> = [
  { id: 'newest', label: 'Newest' },
  { id: 'price-asc', label: 'Price: Low → High' },
  { id: 'price-desc', label: 'Price: High → Low' },
  { id: 'nearest', label: 'Nearest' },
]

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

export function listingNumericPriceSats(listing: Pick<Listing, 'priceSats'>): number | null {
  return Number.isFinite(listing.priceSats) && listing.priceSats > 0 ? listing.priceSats : null
}

export function parseMarketSort(value: unknown): MarketSort {
  if (value === 'price') return 'price-asc'
  return MARKET_SORTS.includes(value as MarketSort) ? (value as MarketSort) : DEFAULT_MARKET_SORT
}

export function loadMarketSort(): MarketSort {
  return parseMarketSort(loadJson<unknown>(STORAGE_KEYS.marketSort, DEFAULT_MARKET_SORT))
}

export function saveMarketSort(sort: MarketSort): MarketSort {
  const next = parseMarketSort(sort)
  saveJson(STORAGE_KEYS.marketSort, next)
  return next
}

function compareMissingLast(aMissing: boolean, bMissing: boolean): number | null {
  if (aMissing && bMissing) return 0
  if (aMissing) return 1
  if (bMissing) return -1
  return null
}

export function sortMarketListings(
  listings: Listing[],
  sort: MarketSort | 'price',
  origin: { lat: number; lon: number } | null,
): Listing[] {
  const next = [...listings]
  const resolved = parseMarketSort(sort)
  if (resolved === 'price-asc' || resolved === 'price-desc') {
    const direction = resolved === 'price-asc' ? 1 : -1
    next.sort((a, b) => {
      const aPrice = listingNumericPriceSats(a)
      const bPrice = listingNumericPriceSats(b)
      const missing = compareMissingLast(aPrice == null, bPrice == null)
      if (missing) return missing
      if (aPrice == null || bPrice == null) return listingCreatedAt(b) - listingCreatedAt(a)
      return (aPrice - bPrice) * direction || listingCreatedAt(b) - listingCreatedAt(a)
    })
    return next
  }
  if (resolved === 'nearest' && origin) {
    next.sort((a, b) => {
      const aKm = listingDistanceKm(a, origin)
      const bKm = listingDistanceKm(b, origin)
      const missing = compareMissingLast(aKm == null, bKm == null)
      if (missing) return missing
      if (aKm == null || bKm == null) return listingCreatedAt(b) - listingCreatedAt(a)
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
