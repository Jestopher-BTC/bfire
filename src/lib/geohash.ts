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

export function nearbyPrefix(geohash: string, precision = 3): string {
  return geohash.slice(0, precision)
}
