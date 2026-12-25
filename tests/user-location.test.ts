/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { decodeGeohash, distanceKm, encodeGeohash } from '../src/lib/geohash'
import {
  addSavedLocation,
  clearUserLocation,
  loadLocationPrefs,
  loadUserLocation,
  makeUserLocation,
  saveUserLocation,
  setActiveLocation,
} from '../src/lib/userLocation'
import { lookupBuiltInZip, searchBuiltInPlaces, searchPlaces } from '../src/lib/placeSearch'
import {
  listingDistanceKm,
  listingMatchesScope,
  sortMarketListings,
} from '../src/lib/listingProximity'
import { sampleListings } from '../src/sandbox/samples'
import type { Listing } from '../src/types'
import {
  formatApproxDistance,
  formatRadius,
  kmToMiles,
  loadDistanceUnit,
  milesToKm,
  saveDistanceUnit,
  browseRadiusOptions,
} from '../src/lib/distanceUnits'
import { fulfillmentLabel } from '../src/lib/listingLocation'

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  localStorage.clear()
})

function listingAt(partial: Partial<Listing> & Pick<Listing, 'id' | 'title' | 'fulfillment'>): Listing {
  const sample = sampleListings()[0]!
  return {
    ...sample,
    ...partial,
    event: sample.event,
  }
}

describe('user location persistence', () => {
  it('saves a coarse location in localStorage and restores it after reload', () => {
    const saved = saveUserLocation(
      makeUserLocation({ label: 'Austin, TX', lat: 30.2672, lon: -97.7431, radiusKm: 40 }),
    )
    expect(saved.lat).toBe(30.27)
    expect(saved.lon).toBe(-97.74)
    expect(saved.geohash).toBe(encodeGeohash(30.27, -97.74, 4))
    expect(loadUserLocation()?.label).toBe('Austin, TX')
    expect(JSON.parse(localStorage.getItem('bfire:userLocation') ?? 'null')).toBeTruthy()
  })

  it('keeps more than one labeled location and can switch the active one', () => {
    const home = addSavedLocation({ label: 'Home', place: 'Austin, TX', lat: 30.27, lon: -97.74, kind: 'city' })
    const work = addSavedLocation({ label: 'Work', place: '94110 · San Francisco, CA', lat: 37.77, lon: -122.42, kind: 'zip', zip: '94110' })
    expect(loadLocationPrefs().locations).toHaveLength(2)
    expect(loadUserLocation()?.label).toBe('Work')
    setActiveLocation(home.id)
    expect(loadUserLocation()?.label).toBe('Home')
    clearUserLocation()
    expect(loadUserLocation()).toBeNull()
    expect(work.zip).toBe('94110')
  })

  it('reuses an existing ZIP instead of saving a duplicate', () => {
    addSavedLocation({ label: 'Home', place: '94110 · San Francisco, CA', lat: 37.77, lon: -122.42, kind: 'zip', zip: '94110' })
    addSavedLocation({ label: 'Home again', place: '94110 · San Francisco, CA', lat: 37.77, lon: -122.42, kind: 'zip', zip: '94110' })
    expect(loadLocationPrefs().locations).toHaveLength(1)
    expect(loadUserLocation()?.label).toBe('Home again')
  })
})

describe('place lookup and geohash distance', () => {
  it('resolves built-in cities, city-state queries, and ZIP codes offline', async () => {
    expect(searchBuiltInPlaces('Austin, TX')[0]?.label).toBe('Austin, TX')
    expect(searchBuiltInPlaces('Los Angeles, CA')[0]?.label).toBe('Los Angeles, CA')
    expect(lookupBuiltInZip('94110')?.label).toContain('San Francisco')
    const offline = await searchPlaces('Berlin', { allowNetwork: false })
    expect(offline[0]?.label).toBe('Berlin')
  })

  it('computes distance from a decoded listing geohash', () => {
    const listing = sampleListings().find((item) => item.location === 'San Francisco')!
    const decoded = decodeGeohash(listing.geohash)
    expect(decoded).toBeTruthy()
    const km = listingDistanceKm(listing, { lat: 37.77, lon: -122.42 })
    expect(km).not.toBeNull()
    expect(km!).toBeLessThan(8)
    expect(distanceKm({ lat: 37.77, lon: -122.42 }, { lat: 40.68, lon: -73.94 })).toBeGreaterThan(4000)
  })
})

describe('radius filtering and nearest-first sorting', () => {
  const origin = { lat: 37.77, lon: -122.42 }

  it('keeps nearby pickup, shipping, and digital listings while dropping distant meetup-only items', () => {
    const listings = sampleListings()
    const nearby = listings.filter((item) => listingMatchesScope(item, 'all', origin, 40))
    expect(nearby.some((item) => item.location === 'San Francisco')).toBe(true)
    expect(nearby.some((item) => item.fulfillment === 'meetup' && item.location === 'Brooklyn')).toBe(false)
    expect(nearby.some((item) => item.fulfillment === 'shipping')).toBe(true)
    const ships = listings.filter((item) => listingMatchesScope(item, 'ships', origin, 40))
    expect(ships.every((item) => item.fulfillment === 'shipping' || item.fulfillment === 'both')).toBe(true)
    const digital = [
      listingAt({ id: 'digital-1', title: 'PDF guide', fulfillment: 'digital', geohash: '', location: 'Remote' }),
    ]
    expect(digital.filter((item) => listingMatchesScope(item, 'digital', origin, 40))).toHaveLength(1)
    expect(listingMatchesScope(digital[0]!, 'nearby', origin, 40)).toBe(false)
  })

  it('sorts nearest first from the saved origin', () => {
    const sorted = sortMarketListings(sampleListings(), 'nearest', origin)
    expect(sorted[0]?.location).toBe('San Francisco')
    const brooklynIndex = sorted.findIndex((item) => item.location === 'Brooklyn')
    const austinIndex = sorted.findIndex((item) => item.location === 'Austin')
    expect(austinIndex).toBeGreaterThan(-1)
    expect(brooklynIndex).toBeGreaterThan(austinIndex)
  })
})

describe('distance units', () => {
  it('defaults to miles and persists a kilometers choice', () => {
    expect(loadDistanceUnit()).toBe('mi')
    saveDistanceUnit('km')
    expect(loadDistanceUnit()).toBe('km')
    expect(JSON.parse(localStorage.getItem('bfire:distanceUnit') ?? 'null')).toBe('km')
  })

  it('converts and formats distances in the selected unit', () => {
    expect(Math.round(kmToMiles(13))).toBe(8)
    expect(Math.round(milesToKm(25))).toBe(40)
    expect(formatApproxDistance(13, 'mi')).toBe('~8 mi away')
    expect(formatApproxDistance(13, 'km')).toBe('~13 km away')
    expect(formatRadius(15, 'mi')).toBe('9 mi')
    expect(formatRadius(15, 'km')).toBe('15 km')
    expect(browseRadiusOptions('mi').map((item) => item.label)).toEqual(['10 mi', '25 mi', '50 mi', '100 mi'])
    expect(browseRadiusOptions('km').map((item) => item.label)).toEqual(['15 km', '40 km', '100 km'])
    const meetup = sampleListings().find((item) => item.fulfillment === 'meetup')!
    expect(fulfillmentLabel(meetup, 'mi')).toMatch(/mi/)
    expect(fulfillmentLabel(meetup, 'km')).toMatch(/km/)
  })
})
