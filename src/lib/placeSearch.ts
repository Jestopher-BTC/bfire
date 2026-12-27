import { distanceKm } from './geohash'
import { coarsenPoint } from './userLocation'

export interface PlaceHit {
  label: string
  lat: number
  lon: number
  source: 'local' | 'nominatim'
}

interface BuiltInPlace {
  label: string
  lat: number
  lon: number
  aliases: string[]
  region?: string
}

const US_REGION: Record<string, string> = {
  'San Francisco': 'CA',
  Oakland: 'CA',
  'San Jose': 'CA',
  'Los Angeles': 'CA',
  'San Diego': 'CA',
  Sacramento: 'CA',
  Portland: 'OR',
  Seattle: 'WA',
  Denver: 'CO',
  Phoenix: 'AZ',
  'Las Vegas': 'NV',
  'Salt Lake City': 'UT',
  Austin: 'TX',
  Dallas: 'TX',
  Houston: 'TX',
  'San Antonio': 'TX',
  Chicago: 'IL',
  Minneapolis: 'MN',
  Detroit: 'MI',
  Atlanta: 'GA',
  Miami: 'FL',
  Nashville: 'TN',
  'New Orleans': 'LA',
  Washington: 'DC',
  Philadelphia: 'PA',
  'New York': 'NY',
  Brooklyn: 'NY',
  Boston: 'MA',
  Pittsburgh: 'PA',
  Baltimore: 'MD',
}

const NOMINATIM_SEARCH = 'https://nominatim.openstreetmap.org/search'
const NOMINATIM_REVERSE = 'https://nominatim.openstreetmap.org/reverse'
const CACHE_LIMIT = 40

const PLACE_CACHE = new Map<string, PlaceHit[]>()

export const BUILTIN_PLACES: BuiltInPlace[] = [
  { label: 'San Francisco', lat: 37.77, lon: -122.42, aliases: ['sf', '94102', '94103', '94110', 'mission'] },
  { label: 'Oakland', lat: 37.8, lon: -122.27, aliases: ['94607', '94612'] },
  { label: 'San Jose', lat: 37.34, lon: -121.89, aliases: ['95112', '95113'] },
  { label: 'Los Angeles', lat: 34.05, lon: -118.24, aliases: ['la', '90012', '90028'] },
  { label: 'San Diego', lat: 32.72, lon: -117.16, aliases: ['92101'] },
  { label: 'Sacramento', lat: 38.58, lon: -121.49, aliases: ['95814'] },
  { label: 'Portland', lat: 45.52, lon: -122.68, aliases: ['97201', '97209'] },
  { label: 'Seattle', lat: 47.61, lon: -122.33, aliases: ['98101', '98104'] },
  { label: 'Denver', lat: 39.74, lon: -104.99, aliases: ['80202'] },
  { label: 'Phoenix', lat: 33.45, lon: -112.07, aliases: ['85004'] },
  { label: 'Las Vegas', lat: 36.17, lon: -115.14, aliases: ['89101'] },
  { label: 'Salt Lake City', lat: 40.76, lon: -111.89, aliases: ['84101'] },
  { label: 'Austin', lat: 30.27, lon: -97.74, aliases: ['78701', '78702'] },
  { label: 'Dallas', lat: 32.78, lon: -96.8, aliases: ['75201'] },
  { label: 'Houston', lat: 29.76, lon: -95.37, aliases: ['77002'] },
  { label: 'San Antonio', lat: 29.42, lon: -98.49, aliases: ['78205'] },
  { label: 'Chicago', lat: 41.88, lon: -87.63, aliases: ['60601', '60614'] },
  { label: 'Minneapolis', lat: 44.98, lon: -93.27, aliases: ['55401'] },
  { label: 'Detroit', lat: 42.33, lon: -83.05, aliases: ['48226'] },
  { label: 'Atlanta', lat: 33.75, lon: -84.39, aliases: ['30303'] },
  { label: 'Miami', lat: 25.76, lon: -80.19, aliases: ['33130', '33131'] },
  { label: 'Nashville', lat: 36.16, lon: -86.78, aliases: ['37203'] },
  { label: 'New Orleans', lat: 29.95, lon: -90.07, aliases: ['70112'] },
  { label: 'Washington', lat: 38.91, lon: -77.04, aliases: ['dc', 'washington dc', '20001'] },
  { label: 'Philadelphia', lat: 39.95, lon: -75.17, aliases: ['philly', '19107'] },
  { label: 'New York', lat: 40.71, lon: -74.01, aliases: ['nyc', 'manhattan', '10001', '10002'] },
  { label: 'Brooklyn', lat: 40.68, lon: -73.94, aliases: ['11201', '11211', 'williamsburg'] },
  { label: 'Boston', lat: 42.36, lon: -71.06, aliases: ['02108', '02116'] },
  { label: 'Pittsburgh', lat: 40.44, lon: -79.99, aliases: ['15222'] },
  { label: 'Baltimore', lat: 39.29, lon: -76.61, aliases: ['21201'] },
  { label: 'Toronto', lat: 43.65, lon: -79.38, aliases: ['m5v'] },
  { label: 'Vancouver', lat: 49.28, lon: -123.12, aliases: ['v6b'] },
  { label: 'Montreal', lat: 45.5, lon: -73.57, aliases: ['h2y'] },
  { label: 'Mexico City', lat: 19.43, lon: -99.13, aliases: ['cdmx'] },
  { label: 'London', lat: 51.51, lon: -0.13, aliases: ['ec1a'] },
  { label: 'Manchester', lat: 53.48, lon: -2.24, aliases: [] },
  { label: 'Dublin', lat: 53.35, lon: -6.26, aliases: [] },
  { label: 'Paris', lat: 48.86, lon: 2.35, aliases: [] },
  { label: 'Berlin', lat: 52.52, lon: 13.4, aliases: ['mitte', '10115'] },
  { label: 'Amsterdam', lat: 52.37, lon: 4.9, aliases: [] },
  { label: 'Lisbon', lat: 38.72, lon: -9.14, aliases: ['lisboa'] },
  { label: 'Madrid', lat: 40.42, lon: -3.7, aliases: [] },
  { label: 'Barcelona', lat: 41.39, lon: 2.17, aliases: [] },
  { label: 'Rome', lat: 41.9, lon: 12.5, aliases: ['roma'] },
  { label: 'Prague', lat: 50.08, lon: 14.44, aliases: [] },
  { label: 'Vienna', lat: 48.21, lon: 16.37, aliases: [] },
  { label: 'Stockholm', lat: 59.33, lon: 18.07, aliases: [] },
  { label: 'Lagos', lat: 6.52, lon: 3.38, aliases: [] },
  { label: 'Nairobi', lat: -1.29, lon: 36.82, aliases: [] },
  { label: 'Cape Town', lat: -33.92, lon: 18.42, aliases: [] },
  { label: 'Dubai', lat: 25.2, lon: 55.27, aliases: [] },
  { label: 'Mumbai', lat: 19.08, lon: 72.88, aliases: ['bombay'] },
  { label: 'Bangalore', lat: 12.97, lon: 77.59, aliases: ['bengaluru'] },
  { label: 'Singapore', lat: 1.35, lon: 103.82, aliases: [] },
  { label: 'Hong Kong', lat: 22.32, lon: 114.17, aliases: [] },
  { label: 'Tokyo', lat: 35.68, lon: 139.69, aliases: ['shibuya'] },
  { label: 'Osaka', lat: 34.69, lon: 135.5, aliases: [] },
  { label: 'Seoul', lat: 37.57, lon: 126.98, aliases: [] },
  { label: 'Sydney', lat: -33.87, lon: 151.21, aliases: [] },
  { label: 'Melbourne', lat: -37.81, lon: 144.96, aliases: [] },
  { label: 'Auckland', lat: -36.85, lon: 174.76, aliases: [] },
  { label: 'São Paulo', lat: -23.55, lon: -46.63, aliases: ['sao paulo'] },
  { label: 'Buenos Aires', lat: -34.6, lon: -58.38, aliases: [] },
]

function normalizeQuery(value: string): string {
  return value.trim().toLowerCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ')
}

export function placeDisplayLabel(place: Pick<BuiltInPlace, 'label' | 'region'>): string {
  const region = place.region || US_REGION[place.label]
  return region ? `${place.label}, ${region}` : place.label
}

function hitFromPlace(place: BuiltInPlace, source: PlaceHit['source'] = 'local'): PlaceHit {
  const point = coarsenPoint(place.lat, place.lon)
  return { label: placeDisplayLabel(place), lat: point.lat, lon: point.lon, source }
}

export function searchBuiltInPlaces(query: string, limit = 8): PlaceHit[] {
  const needle = normalizeQuery(query)
  if (!needle) return BUILTIN_PLACES.slice(0, limit).map((place) => hitFromPlace(place))
  const scored = BUILTIN_PLACES.map((place) => {
    const label = normalizeQuery(place.label)
    const display = normalizeQuery(placeDisplayLabel(place))
    const aliases = place.aliases.map(normalizeQuery)
    let score = 0
    if (label === needle || display === needle || aliases.includes(needle)) score = 100
    else if (label.startsWith(needle) || display.startsWith(needle) || aliases.some((alias) => alias.startsWith(needle))) score = 80
    else if (label.includes(needle) || display.includes(needle) || aliases.some((alias) => alias.includes(needle))) score = 50
    return { place, score }
  })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.place.label.localeCompare(b.place.label))
  return scored.slice(0, limit).map((item) => hitFromPlace(item.place))
}

export function lookupBuiltInZip(zip: string): PlaceHit | null {
  const code = zip.trim()
  if (!/^\d{5}$/.test(code)) return null
  for (const place of BUILTIN_PLACES) {
    if (place.aliases.includes(code)) {
      const hit = hitFromPlace(place)
      return { ...hit, label: `${code} · ${hit.label}` }
    }
  }
  return null
}

export function nearestBuiltInPlace(lat: number, lon: number): PlaceHit {
  let best = BUILTIN_PLACES[0]!
  let bestKm = Number.POSITIVE_INFINITY
  for (const place of BUILTIN_PLACES) {
    const km = distanceKm({ lat, lon }, place)
    if (km < bestKm) {
      best = place
      bestKm = km
    }
  }
  return hitFromPlace(best)
}

export function resolvePlaceLabel(query: string): PlaceHit | null {
  const matches = searchBuiltInPlaces(query, 1)
  const needle = normalizeQuery(query)
  if (!needle) return null
  const top = matches[0]
  if (!top) return null
  const label = normalizeQuery(top.label)
  const place = BUILTIN_PLACES.find((item) => placeDisplayLabel(item) === top.label || item.label === top.label)
  const aliases = place?.aliases.map(normalizeQuery) ?? []
  const display = place ? normalizeQuery(placeDisplayLabel(place)) : label
  if (label === needle || display === needle || aliases.includes(needle) || label.startsWith(needle) || display.startsWith(needle)) {
    return top
  }
  return matches[0] ?? null
}

export async function lookupZip(zip: string): Promise<PlaceHit | null> {
  const local = lookupBuiltInZip(zip)
  if (local) return local
  const code = zip.trim()
  if (!/^\d{5}$/.test(code)) return null
  try {
    const params = new URLSearchParams({
      postalcode: code,
      country: 'us',
      format: 'jsonv2',
      addressdetails: '1',
      limit: '1',
    })
    const rows = (await fetchNominatim(`${NOMINATIM_SEARCH}?${params}`)) as Array<{
      lat?: string
      lon?: string
      display_name?: string
      name?: string
      address?: { city?: string; town?: string; village?: string; municipality?: string; state?: string; country?: string }
    }>
    const row = rows[0]
    const lat = Number(row?.lat)
    const lon = Number(row?.lon)
    if (!row || !Number.isFinite(lat) || !Number.isFinite(lon)) return null
    const point = coarsenPoint(lat, lon)
    return {
      label: `${code} · ${nominatimLabel(row)}`,
      lat: point.lat,
      lon: point.lon,
      source: 'nominatim',
    }
  } catch {
    return null
  }
}

function cacheKey(kind: string, query: string): string {
  return `${kind}:${normalizeQuery(query)}`
}

function remember(key: string, hits: PlaceHit[]): PlaceHit[] {
  PLACE_CACHE.set(key, hits)
  if (PLACE_CACHE.size > CACHE_LIMIT) {
    const first = PLACE_CACHE.keys().next().value
    if (first) PLACE_CACHE.delete(first)
  }
  return hits
}

function nominatimLabel(row: {
  display_name?: string
  name?: string
  address?: { city?: string; town?: string; village?: string; municipality?: string; state?: string; country?: string }
}): string {
  const address = row.address
  const city = address?.city || address?.town || address?.village || address?.municipality || row.name
  if (city && address?.state && address.state !== city) return `${city}, ${address.state}`
  if (city && address?.country) return `${city}, ${address.country}`
  if (city) return city
  const display = row.display_name?.split(',').slice(0, 2).join(',').trim()
  return display || 'Saved place'
}

async function fetchNominatim(url: string, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal,
  })
  if (!response.ok) throw new Error(`Place lookup failed (${response.status})`)
  return response.json()
}

export type PlaceSearchDetail = 'city' | 'place'

export interface PlaceSearchOptions {
  allowNetwork?: boolean
  signal?: AbortSignal
  limit?: number
  coarsen?: boolean
  detail?: PlaceSearchDetail
}

function pointForHit(lat: number, lon: number, coarsen: boolean): { lat: number; lon: number } {
  if (coarsen) return coarsenPoint(lat, lon)
  return { lat: Math.round(lat * 1e5) / 1e5, lon: Math.round(lon * 1e5) / 1e5 }
}

export function nominatimPlaceLabel(
  row: {
    display_name?: string
    name?: string
    address?: { city?: string; town?: string; village?: string; municipality?: string; state?: string; country?: string }
  },
  detail: PlaceSearchDetail = 'city',
): string {
  if (detail === 'city') return nominatimLabel(row)
  const name = row.name?.trim()
  const display = row.display_name?.split(',').map((part) => part.trim()).filter(Boolean) ?? []
  if (name && display.length) {
    const rest = display.filter((part) => part.toLowerCase() !== name.toLowerCase()).slice(0, 2)
    return rest.length ? `${name}, ${rest.join(', ')}` : name
  }
  if (display.length) return display.slice(0, 3).join(', ')
  return nominatimLabel(row)
}

export async function searchPlacesDetailed(
  query: string,
  options?: PlaceSearchOptions,
): Promise<{ hits: PlaceHit[]; offline: boolean }> {
  const local = searchBuiltInPlaces(query)
  const needle = query.trim()
  if (!needle || options?.allowNetwork === false) return { hits: local, offline: false }
  const limit = Math.max(1, Math.min(8, options?.limit ?? 5))
  const coarsen = options?.coarsen !== false
  const detail = options?.detail ?? 'city'
  const key = cacheKey(`search:${detail}:${coarsen ? 'coarse' : 'fine'}:${limit}`, needle)
  const cached = PLACE_CACHE.get(key)
  if (cached) return { hits: cached, offline: false }
  try {
    const params = new URLSearchParams({
      q: needle,
      format: 'json',
      addressdetails: '1',
      limit: String(limit),
    })
    const rows = (await fetchNominatim(`${NOMINATIM_SEARCH}?${params}`, options?.signal)) as Array<{
      lat?: string
      lon?: string
      display_name?: string
      name?: string
      address?: { city?: string; town?: string; village?: string; municipality?: string; state?: string; country?: string }
    }>
    const remote: PlaceHit[] = []
    for (const row of rows) {
      const lat = Number(row.lat)
      const lon = Number(row.lon)
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue
      const point = pointForHit(lat, lon, coarsen)
      remote.push({
        label: nominatimPlaceLabel(row, detail),
        lat: point.lat,
        lon: point.lon,
        source: 'nominatim',
      })
    }
    const merged = [...remote]
    for (const hit of local) {
      if (!merged.some((item) => item.label === hit.label)) merged.push(hit)
    }
    return { hits: remember(key, merged.length ? merged.slice(0, Math.max(limit, local.length)) : local), offline: false }
  } catch (error) {
    if (options?.signal?.aborted) throw error
    return { hits: local, offline: true }
  }
}

export async function searchPlaces(query: string, options?: PlaceSearchOptions): Promise<PlaceHit[]> {
  const result = await searchPlacesDetailed(query, options)
  return result.hits
}

export async function reversePlace(lat: number, lon: number): Promise<PlaceHit> {
  const point = coarsenPoint(lat, lon)
  const fallback = nearestBuiltInPlace(point.lat, point.lon)
  const key = cacheKey('reverse', `${point.lat},${point.lon}`)
  const cached = PLACE_CACHE.get(key)?.[0]
  if (cached) return cached
  try {
    const params = new URLSearchParams({
      lat: String(point.lat),
      lon: String(point.lon),
      format: 'jsonv2',
      zoom: '10',
      addressdetails: '1',
    })
    const row = (await fetchNominatim(`${NOMINATIM_REVERSE}?${params}`)) as {
      display_name?: string
      name?: string
      address?: { city?: string; town?: string; village?: string; municipality?: string; state?: string; country?: string }
    }
    const hit: PlaceHit = {
      label: nominatimLabel(row) || fallback.label,
      lat: point.lat,
      lon: point.lon,
      source: 'nominatim',
    }
    remember(key, [hit])
    return hit
  } catch {
    return { ...fallback, lat: point.lat, lon: point.lon }
  }
}

export function clearPlaceCache(): void {
  PLACE_CACHE.clear()
}
