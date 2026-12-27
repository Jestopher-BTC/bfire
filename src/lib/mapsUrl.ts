/**
 * Builds "Open in Maps" links that hand off to the device's default maps /
 * navigation app instead of a fixed web map:
 *
 * - Android: a `geo:` URI, which the OS routes to the user's default maps app
 *   (Google Maps, Waze, OsmAnd, ...) without leaving a blank browser tab.
 * - iOS / iPadOS: an Apple Maps universal link, which opens Apple Maps (or the
 *   default maps app on newer iOS versions) natively.
 * - Desktop and everything else: Google Maps on the web.
 */

export interface MapsTarget {
  lat?: number
  lon?: number
  /** Optional pin name shown by the maps app (Android label, Apple Maps query). */
  label?: string
  /** Free-text place or address, used when no coordinates are available. */
  query?: string
}

export interface MapsPlatform {
  userAgent?: string
  platform?: string
  maxTouchPoints?: number
}

export type MapsApp = 'android' | 'apple' | 'web'

function currentPlatform(): MapsPlatform {
  if (typeof navigator === 'undefined') return {}
  return {
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
  }
}

export function detectMapsApp(platform: MapsPlatform = currentPlatform()): MapsApp {
  const ua = platform.userAgent ?? ''
  if (/Android/i.test(ua)) return 'android'
  if (/iPhone|iPad|iPod/i.test(ua)) return 'apple'
  // iPadOS 13+ reports a desktop Safari UA ("Macintosh"); touch points give it away.
  const macLike = /Macintosh/i.test(ua) || /^Mac/i.test(platform.platform ?? '')
  if (macLike && (platform.maxTouchPoints ?? 0) > 1) return 'apple'
  return 'web'
}

function finiteCoords(target: MapsTarget): { lat: number; lon: number } | null {
  const { lat, lon } = target
  if (typeof lat !== 'number' || typeof lon !== 'number') return null
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null
  return { lat, lon }
}

function cleanText(value: string | undefined): string {
  return (value ?? '').trim()
}

/** Returns the maps URL for the given target on the given (or current) platform, or null if there is nothing to link. */
export function mapsUrl(target: MapsTarget, platform?: MapsPlatform): string | null {
  const coords = finiteCoords(target)
  const label = cleanText(target.label)
  const query = cleanText(target.query) || label
  if (!coords && !query) return null

  const app = detectMapsApp(platform)
  if (app === 'android') {
    if (!coords) return `geo:0,0?q=${encodeURIComponent(query)}`
    const pin = `${coords.lat},${coords.lon}`
    return label ? `geo:${pin}?q=${pin}(${encodeURIComponent(label)})` : `geo:${pin}?q=${pin}`
  }
  if (app === 'apple') {
    if (!coords) return `https://maps.apple.com/?q=${encodeURIComponent(query)}`
    const pin = `${coords.lat},${coords.lon}`
    return `https://maps.apple.com/?ll=${pin}&q=${encodeURIComponent(label || pin)}`
  }
  const search = coords ? `${coords.lat},${coords.lon}` : query
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(search)}`
}

/**
 * Anchor attributes for a maps URL. `geo:` links open the native app directly, so
 * they must not open a new tab (which would be left blank); https links open in a
 * new tab.
 */
export function mapsLinkProps(href: string): { target?: '_blank'; rel?: string } {
  if (href.startsWith('geo:')) return {}
  return { target: '_blank', rel: 'noopener noreferrer' }
}
