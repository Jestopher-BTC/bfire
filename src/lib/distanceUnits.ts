import { loadJson, saveJson, STORAGE_KEYS } from './storage'
import { MEETUP_RADIUS_OPTIONS } from './geohash'

export type DistanceUnit = 'mi' | 'km'

export const DEFAULT_DISTANCE_UNIT: DistanceUnit = 'mi'
export const KM_PER_MILE = 1.609344

export const BROWSE_RADIUS_MILES = [10, 25, 50, 100] as const
export const BROWSE_RADIUS_KM = [15, 40, 100] as const

type Listener = () => void
const listeners = new Set<Listener>()

function notify(): void {
  for (const listener of listeners) listener()
}

export function parseDistanceUnit(value: unknown): DistanceUnit {
  return value === 'km' ? 'km' : 'mi'
}

export function loadDistanceUnit(): DistanceUnit {
  return parseDistanceUnit(loadJson<unknown>(STORAGE_KEYS.distanceUnit, DEFAULT_DISTANCE_UNIT))
}

export function saveDistanceUnit(unit: DistanceUnit): DistanceUnit {
  const next = parseDistanceUnit(unit)
  saveJson(STORAGE_KEYS.distanceUnit, next)
  notify()
  return next
}

export function subscribeDistanceUnit(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function kmToMiles(km: number): number {
  return km / KM_PER_MILE
}

export function milesToKm(miles: number): number {
  return miles * KM_PER_MILE
}

export function convertKm(km: number, unit: DistanceUnit): number {
  return unit === 'mi' ? kmToMiles(km) : km
}

export function formatDistanceValue(km: number, unit: DistanceUnit = loadDistanceUnit()): string {
  if (!Number.isFinite(km) || km < 0) return ''
  const value = convertKm(km, unit)
  const rounded = value < 1 ? 1 : Math.round(value)
  return `${rounded} ${unit}`
}

export function formatApproxDistance(km: number, unit: DistanceUnit = loadDistanceUnit()): string {
  const value = formatDistanceValue(km, unit)
  return value ? `~${value} away` : ''
}

export function formatRadius(km: number, unit: DistanceUnit = loadDistanceUnit()): string {
  return formatDistanceValue(km, unit)
}

export interface RadiusOption {
  km: number
  label: string
}

export function browseRadiusOptions(unit: DistanceUnit = loadDistanceUnit()): RadiusOption[] {
  if (unit === 'mi') {
    return BROWSE_RADIUS_MILES.map((miles) => ({
      km: milesToKm(miles),
      label: `${miles} mi`,
    }))
  }
  return BROWSE_RADIUS_KM.map((km) => ({
    km,
    label: `${km} km`,
  }))
}

export function meetupRadiusOptions(unit: DistanceUnit = loadDistanceUnit()): RadiusOption[] {
  return MEETUP_RADIUS_OPTIONS.map((km) => ({
    km,
    label: formatRadius(km, unit),
  }))
}

export function defaultBrowseRadiusKm(unit: DistanceUnit = loadDistanceUnit()): number {
  return unit === 'mi' ? milesToKm(25) : 40
}

export function radiusMatches(storedKm: number | null, optionKm: number): boolean {
  if (storedKm == null) return false
  return Math.abs(storedKm - optionKm) < 0.6
}

export function nextBrowseRadiusKm(current: number | null, unit: DistanceUnit = loadDistanceUnit()): number | null {
  const options = browseRadiusOptions(unit)
  if (current == null) return options[0]?.km ?? null
  const index = options.findIndex((option) => radiusMatches(current, option.km) || current < option.km)
  if (index < 0) return null
  if (radiusMatches(current, options[index]!.km)) return options[index + 1]?.km ?? null
  return options[index]!.km
}

export function snapBrowseRadiusKm(current: number | null, unit: DistanceUnit = loadDistanceUnit()): number | null {
  if (current == null) return null
  const options = browseRadiusOptions(unit)
  let best = options[0]!
  let bestDiff = Number.POSITIVE_INFINITY
  for (const option of options) {
    const diff = Math.abs(option.km - current)
    if (diff < bestDiff) {
      best = option
      bestDiff = diff
    }
  }
  return best.km
}
