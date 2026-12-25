import { encodeGeohash } from './geohash'
import { defaultBrowseRadiusKm } from './distanceUnits'
import { loadJson, removeKey, saveJson, STORAGE_KEYS } from './storage'

export const DEFAULT_BROWSE_RADIUS_KM = 40
export const BROWSE_RADIUS_OPTIONS = [15, 40, 100] as const
export type BrowseRadiusKm = (typeof BROWSE_RADIUS_OPTIONS)[number]
export type LocationKind = 'zip' | 'city' | 'map' | 'gps'
export type LocationScope = 'all' | 'nearby'

export interface SavedLocation {
  id: string
  label: string
  place: string
  lat: number
  lon: number
  geohash: string
  kind: LocationKind
  zip?: string
}

export interface LocationPrefs {
  locations: SavedLocation[]
  activeId: string | null
  radiusKm: number | null
  scope: LocationScope
}

export interface UserLocation {
  label: string
  lat: number
  lon: number
  geohash: string
  radiusKm: number | null
}

type Listener = () => void

const listeners = new Set<Listener>()

const EMPTY_PREFS: LocationPrefs = {
  locations: [],
  activeId: null,
  radiusKm: DEFAULT_BROWSE_RADIUS_KM,
  scope: 'all',
}

function notify(): void {
  for (const listener of listeners) listener()
}

export function coarsenCoord(value: number, digits = 2): number {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

export function coarsenPoint(lat: number, lon: number): { lat: number; lon: number } {
  return { lat: coarsenCoord(lat), lon: coarsenCoord(lon) }
}

export function normalizeRadiusKm(value: unknown): number | null {
  if (value == null || value === 'anywhere') return null
  const next = typeof value === 'string' ? Number(value) : value
  if (typeof next !== 'number' || !Number.isFinite(next) || next <= 0) return DEFAULT_BROWSE_RADIUS_KM
  return Math.min(500, Math.round(next))
}

function newLocationId(): string {
  return `loc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

export function makeSavedLocation(input: {
  id?: string
  label?: string
  place: string
  lat: number
  lon: number
  kind: LocationKind
  zip?: string
}): SavedLocation {
  const point = coarsenPoint(input.lat, input.lon)
  const place = input.place.trim() || 'Saved place'
  return {
    id: input.id?.trim() || newLocationId(),
    label: (input.label ?? '').trim() || place,
    place,
    lat: point.lat,
    lon: point.lon,
    geohash: encodeGeohash(point.lat, point.lon, 4),
    kind: input.kind,
    zip: input.zip,
  }
}

export function makeUserLocation(input: {
  label: string
  lat: number
  lon: number
  radiusKm?: number | null
}): UserLocation {
  const point = coarsenPoint(input.lat, input.lon)
  return {
    label: input.label.trim() || 'Saved place',
    lat: point.lat,
    lon: point.lon,
    geohash: encodeGeohash(point.lat, point.lon, 4),
    radiusKm: input.radiusKm === undefined ? DEFAULT_BROWSE_RADIUS_KM : normalizeRadiusKm(input.radiusKm),
  }
}

function parseSavedLocation(value: unknown): SavedLocation | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Partial<SavedLocation> & { label?: string }
  if (typeof record.lat !== 'number' || typeof record.lon !== 'number') return null
  if (!Number.isFinite(record.lat) || !Number.isFinite(record.lon)) return null
  if (record.lat < -90 || record.lat > 90 || record.lon < -180 || record.lon > 180) return null
  const kind: LocationKind =
    record.kind === 'zip' || record.kind === 'city' || record.kind === 'map' || record.kind === 'gps' ? record.kind : 'city'
  return makeSavedLocation({
    id: typeof record.id === 'string' ? record.id : undefined,
    label: typeof record.label === 'string' ? record.label : undefined,
    place: typeof record.place === 'string' ? record.place : typeof record.label === 'string' ? record.label : 'Saved place',
    lat: record.lat,
    lon: record.lon,
    kind,
    zip: typeof record.zip === 'string' ? record.zip : undefined,
  })
}

function parsePrefs(value: unknown): LocationPrefs {
  if (!value || typeof value !== 'object') return { ...EMPTY_PREFS }
  const record = value as Partial<LocationPrefs> & Partial<SavedLocation>
  if (Array.isArray(record.locations)) {
    const locations = record.locations.map(parseSavedLocation).filter((item): item is SavedLocation => Boolean(item))
    const activeId =
      typeof record.activeId === 'string' && locations.some((item) => item.id === record.activeId) ? record.activeId : locations[0]?.id ?? null
    return {
      locations,
      activeId,
      radiusKm: record.radiusKm === null ? null : normalizeRadiusKm(record.radiusKm ?? DEFAULT_BROWSE_RADIUS_KM),
      scope: record.scope === 'nearby' ? 'nearby' : 'all',
    }
  }
  const legacy = parseSavedLocation(record)
  if (!legacy) return { ...EMPTY_PREFS }
  return {
    locations: [legacy],
    activeId: legacy.id,
    radiusKm: record.radiusKm === null ? null : normalizeRadiusKm((record as { radiusKm?: unknown }).radiusKm),
    scope: 'nearby',
  }
}

export function loadLocationPrefs(): LocationPrefs {
  return parsePrefs(loadJson<unknown>(STORAGE_KEYS.userLocation, null))
}

function writePrefs(prefs: LocationPrefs): LocationPrefs {
  if (!prefs.locations.length) {
    removeKey(STORAGE_KEYS.userLocation)
    notify()
    return { ...EMPTY_PREFS, radiusKm: prefs.radiusKm, scope: 'all' }
  }
  saveJson(STORAGE_KEYS.userLocation, prefs)
  notify()
  return prefs
}

export function loadUserLocation(): UserLocation | null {
  const prefs = loadLocationPrefs()
  const active = prefs.locations.find((item) => item.id === prefs.activeId) ?? null
  if (!active) return null
  return {
    label: active.label,
    lat: active.lat,
    lon: active.lon,
    geohash: active.geohash,
    radiusKm: prefs.radiusKm,
  }
}

export function saveUserLocation(location: UserLocation): UserLocation {
  const saved = makeSavedLocation({
    label: location.label,
    place: location.label,
    lat: location.lat,
    lon: location.lon,
    kind: 'city',
  })
  writePrefs({
    locations: [saved],
    activeId: saved.id,
    radiusKm: location.radiusKm,
    scope: 'nearby',
  })
  return makeUserLocation(location)
}

export function addSavedLocation(input: {
  label?: string
  place: string
  lat: number
  lon: number
  kind: LocationKind
  zip?: string
}): SavedLocation {
  const prefs = loadLocationPrefs()
  const existing =
    input.zip
      ? prefs.locations.find((item) => item.zip === input.zip)
      : prefs.locations.find(
          (item) => item.place === input.place.trim() && item.lat === coarsenCoord(input.lat) && item.lon === coarsenCoord(input.lon),
        )
  if (existing) {
    const next = {
      ...existing,
      label: (input.label ?? '').trim() || existing.label,
    }
    writePrefs({
      ...prefs,
      locations: prefs.locations.map((item) => (item.id === existing.id ? next : item)),
      activeId: existing.id,
      radiusKm: prefs.radiusKm ?? defaultBrowseRadiusKm(),
      scope: 'nearby',
    })
    return next
  }
  const saved = makeSavedLocation(input)
  writePrefs({
    ...prefs,
    locations: [...prefs.locations, saved],
    activeId: saved.id,
    radiusKm: prefs.radiusKm ?? defaultBrowseRadiusKm(),
    scope: 'nearby',
  })
  return saved
}

export function setActiveLocation(id: string | null): LocationPrefs {
  const prefs = loadLocationPrefs()
  if (id && !prefs.locations.some((item) => item.id === id)) return prefs
  return writePrefs({
    ...prefs,
    activeId: id,
    scope: id ? prefs.scope : 'all',
  })
}

export function removeSavedLocation(id: string): LocationPrefs {
  const prefs = loadLocationPrefs()
  const locations = prefs.locations.filter((item) => item.id !== id)
  const activeId = prefs.activeId === id ? locations[0]?.id ?? null : prefs.activeId
  return writePrefs({
    ...prefs,
    locations,
    activeId,
    scope: activeId ? prefs.scope : 'all',
  })
}

export function updateLocationPrefs(patch: Partial<Pick<LocationPrefs, 'radiusKm' | 'scope' | 'activeId'>>): LocationPrefs {
  const prefs = loadLocationPrefs()
  const activeId =
    patch.activeId === undefined
      ? prefs.activeId
      : patch.activeId && prefs.locations.some((item) => item.id === patch.activeId)
        ? patch.activeId
        : patch.activeId === null
          ? null
          : prefs.activeId
  return writePrefs({
    ...prefs,
    activeId,
    radiusKm: patch.radiusKm === undefined ? prefs.radiusKm : normalizeRadiusKm(patch.radiusKm),
    scope: patch.scope ?? prefs.scope,
  })
}

export function updateUserLocationRadius(radiusKm: number | null): UserLocation | null {
  updateLocationPrefs({ radiusKm })
  return loadUserLocation()
}

export function clearUserLocation(): void {
  removeKey(STORAGE_KEYS.userLocation)
  notify()
}

export function subscribeUserLocation(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export { formatApproxDistance, nextBrowseRadiusKm } from './distanceUnits'

export function locationDisplayName(location: SavedLocation): string {
  if (location.label && location.label !== location.place) return `${location.label} · ${location.place}`
  return location.label || location.place
}
