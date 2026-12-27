import { useEffect, useRef, useState } from 'react'
import { listingApproxPoint, listingRadiusKm } from '../lib/listingLocation'
import { formatRadius } from '../lib/distanceUnits'
import type { Listing } from '../types'
import 'leaflet/dist/leaflet.css'

export function canRenderLeaflet(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) return false
  try {
    const canvas = document.createElement('canvas')
    return Boolean(canvas.getContext?.('2d'))
  } catch {
    return false
  }
}

/** Leaflet renders string popups as HTML. Listing titles come from public relays, so pass a text node instead. */
export function popupText(value: string): HTMLElement {
  const node = document.createElement('span')
  node.textContent = value
  return node
}

export function MeetupMap({
  listings,
  center,
  radiusKm,
  onPick,
  pin,
  height = 240,
}: {
  listings?: Listing[]
  center?: { lat: number; lon: number }
  radiusKm?: number | null
  onPick?: (lat: number, lng: number) => void
  pin?: { lat: number; lng: number } | null
  height?: number
}) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const pickRef = useRef(onPick)
  pickRef.current = onPick
  const [fallback, setFallback] = useState(!canRenderLeaflet())
  const listingKey = (listings ?? []).map((item) => item.id).join('|')
  const centerLat = center?.lat
  const centerLon = center?.lon
  const pinLat = pin?.lat
  const pinLng = pin?.lng

  useEffect(() => {
    if (!canRenderLeaflet() || !hostRef.current) {
      setFallback(true)
      return
    }
    let cancelled = false
    let map: { remove: () => void } | null = null

    void import('leaflet')
      .then((leaflet) => {
        if (cancelled || !hostRef.current) return
        const L = leaflet.default
        const start = centerLat !== undefined && centerLon !== undefined ? { lat: centerLat, lon: centerLon } : { lat: 37.77, lon: -122.42 }
        const instance = L.map(hostRef.current, {
          scrollWheelZoom: false,
          attributionControl: true,
        }).setView([start.lat, start.lon], 12)
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
          attribution: '&copy; OpenStreetMap',
          maxZoom: 18,
        }).addTo(instance)

        const bounds: Array<[number, number]> = []
        for (const listing of listings ?? []) {
          const point = listingApproxPoint(listing)
          if (!point) continue
          const radius = (listingRadiusKm(listing) ?? 15) * 1000
          L.circle([point.lat, point.lon], {
            radius,
            color: '#f0a03a',
            weight: 2,
            fillOpacity: 0.18,
          })
            .addTo(instance)
            .bindPopup(popupText(listing.title))
          L.circleMarker([point.lat, point.lon], {
            radius: 7,
            color: '#f0a03a',
            fillColor: '#f0a03a',
            fillOpacity: 0.9,
            weight: 1,
          })
            .addTo(instance)
            .bindPopup(popupText(`${listing.title} · ${formatRadius(listingRadiusKm(listing) ?? 15)}`))
          bounds.push([point.lat, point.lon])
        }
        if (bounds.length === 1) {
          instance.setView(bounds[0], 11)
        } else if (bounds.length > 1) {
          instance.fitBounds(bounds, { padding: [24, 24], maxZoom: 11 })
        }
        window.setTimeout(() => instance.invalidateSize(), 50)

        if (radiusKm && centerLat !== undefined && centerLon !== undefined) {
          L.circle([centerLat, centerLon], {
            radius: radiusKm * 1000,
            color: '#9dcc8f',
            weight: 1,
            fillOpacity: 0.08,
          }).addTo(instance)
        }

        if (pinLat !== undefined && pinLng !== undefined) {
          L.circleMarker([pinLat, pinLng], { radius: 8, color: '#f0a03a' }).addTo(instance)
        }

        instance.on('click', (event: { latlng: { lat: number; lng: number } }) => {
          pickRef.current?.(event.latlng.lat, event.latlng.lng)
        })

        map = instance
        setFallback(false)
      })
      .catch(() => {
        if (!cancelled) setFallback(true)
      })

    return () => {
      cancelled = true
      map?.remove()
    }
  }, [centerLat, centerLon, listingKey, listings, pinLat, pinLng, radiusKm])

  if (fallback) {
    return (
      <div className="map-fallback panel" data-map-fallback="true">
        <p className="muted">Map preview needs a browser with canvas support. Approximate meetup areas still filter in the list.</p>
        {pin ? (
          <p>
            Pin {pin.lat.toFixed(5)}, {pin.lng.toFixed(5)}
          </p>
        ) : null}
        {onPick ? (
          <button
            type="button"
            className="ghost tap"
            onClick={() => {
              const lat = centerLat ?? 37.77
              const lon = centerLon ?? -122.42
              onPick(lat, lon)
            }}
          >
            Use map center
          </button>
        ) : null}
      </div>
    )
  }

  return <div ref={hostRef} className="meetup-map" style={{ height }} data-meetup-map="true" />
}
