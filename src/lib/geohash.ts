const BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz'

export function encodeGeohash(lat: number, lon: number, precision = 5): string {
  let idx = 0
  let bit = 0
  let even = true
  let hash = ''
  let latMin = -90
  let latMax = 90
  let lonMin = -180
  let lonMax = 180

  while (hash.length < precision) {
    if (even) {
      const mid = (lonMin + lonMax) / 2
      if (lon >= mid) {
        idx = idx * 2 + 1
        lonMin = mid
      } else {
        idx = idx * 2
        lonMax = mid
      }
    } else {
      const mid = (latMin + latMax) / 2
      if (lat >= mid) {
        idx = idx * 2 + 1
        latMin = mid
      } else {
        idx = idx * 2
        latMax = mid
      }
    }
    even = !even
    bit += 1
    if (bit === 5) {
      hash += BASE32[idx]
      bit = 0
      idx = 0
    }
  }
  return hash
}

export function decodeGeohash(geohash: string): { lat: number; lon: number } | null {
  const hash = geohash.trim().toLowerCase()
  if (!hash) return null
  let even = true
  let latMin = -90
  let latMax = 90
  let lonMin = -180
  let lonMax = 180

  for (const char of hash) {
    const idx = BASE32.indexOf(char)
    if (idx < 0) return null
    for (let mask = 16; mask >= 1; mask >>= 1) {
      if (even) {
        const mid = (lonMin + lonMax) / 2
        if (idx & mask) lonMin = mid
        else lonMax = mid
      } else {
        const mid = (latMin + latMax) / 2
        if (idx & mask) latMin = mid
        else latMax = mid
      }
      even = !even
    }
  }

  return {
    lat: (latMin + latMax) / 2,
    lon: (lonMin + lonMax) / 2,
  }
}

export function nearbyPrefix(geohash: string, precision = 3): string {
  return geohash.slice(0, precision)
}

const EARTH_KM = 6371

export function distanceKm(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
): number {
  const toRad = (value: number) => (value * Math.PI) / 180
  const dLat = toRad(b.lat - a.lat)
  const dLon = toRad(b.lon - a.lon)
  const lat1 = toRad(a.lat)
  const lat2 = toRad(b.lat)
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)))
}

export const MEETUP_RADIUS_OPTIONS = [5, 15, 50] as const
export type MeetupRadiusKm = (typeof MEETUP_RADIUS_OPTIONS)[number]

export function parseRadiusKm(value: unknown): number | undefined {
  const next = typeof value === 'string' ? Number(value) : value
  if (typeof next !== 'number' || !Number.isFinite(next) || next <= 0) return undefined
  return Math.min(200, Math.round(next))
}
