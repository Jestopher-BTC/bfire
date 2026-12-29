/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { generateSecretKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { buildListingEvent, listingFromEvent } from '../src/protocol/listing'
import {
  loadMarketSort,
  parseMarketSort,
  saveMarketSort,
  sortMarketListings,
} from '../src/lib/listingProximity'
import type { Listing } from '../src/types'

const sellerSecretHex = bytesToHex(generateSecretKey())

function listingAt(input: {
  d: string
  title: string
  priceSats: number
  createdAt: number
  geohash?: string
  location?: string
}): Listing {
  const event = buildListingEvent(
    {
      d: input.d,
      title: input.title,
      summary: input.title,
      description: input.title,
      priceSats: input.priceSats,
      geohash: input.geohash ?? '',
      location: input.location ?? 'Remote',
      bondRatio: 1,
      timeoutSec: 3600,
      forfeit: 'bfire@ambosspay.com',
      expirationHours: 48,
      image: '/listings/camera.svg',
      category: 'goods',
      fulfillment: input.geohash ? 'meetup' : 'digital',
    },
    sellerSecretHex,
  )
  event.created_at = input.createdAt
  const published = event.tags.find((tag) => tag[0] === 'published_at')
  if (published) published[1] = String(input.createdAt)
  const listing = listingFromEvent(event, false)
  if (!listing) throw new Error(`listing ${input.d} failed to parse`)
  return listing
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  localStorage.clear()
})

describe('market listing sort', () => {
  const olderCheapFar = listingAt({
    d: 'cheap-far',
    title: 'Cheap far',
    priceSats: 1000,
    createdAt: 100,
    geohash: 'dr5ru',
    location: 'Brooklyn',
  })
  const newerMidNear = listingAt({
    d: 'mid-near',
    title: 'Mid near',
    priceSats: 5000,
    createdAt: 300,
    geohash: '9q8yy',
    location: 'San Francisco',
  })
  const midExpensiveNoPin = listingAt({
    d: 'expensive-remote',
    title: 'Expensive remote',
    priceSats: 9000,
    createdAt: 200,
    geohash: '',
    location: 'Remote',
  })
  const listings = [olderCheapFar, newerMidNear, midExpensiveNoPin]
  const origin = { lat: 37.77, lon: -122.42 }

  it('defaults to newest and sorts by created_at descending', () => {
    expect(parseMarketSort(undefined)).toBe('newest')
    expect(sortMarketListings(listings, 'newest', origin).map((item) => item.d)).toEqual([
      'mid-near',
      'expensive-remote',
      'cheap-far',
    ])
  })

  it('sorts price low to high and high to low, with missing prices last', () => {
    const noPrice = { ...newerMidNear, d: 'no-price', id: 'no-price', priceSats: Number.NaN }
    const mixed = [...listings, noPrice]
    expect(sortMarketListings(mixed, 'price-asc', origin).map((item) => item.d)).toEqual([
      'cheap-far',
      'mid-near',
      'expensive-remote',
      'no-price',
    ])
    expect(sortMarketListings(mixed, 'price-desc', origin).map((item) => item.d)).toEqual([
      'expensive-remote',
      'mid-near',
      'cheap-far',
      'no-price',
    ])
    expect(sortMarketListings(mixed, 'price', origin).map((item) => item.d)[0]).toBe('cheap-far')
  })

  it('sorts nearest first when a saved location exists and puts missing coordinates last', () => {
    expect(sortMarketListings(listings, 'nearest', origin).map((item) => item.d)).toEqual([
      'mid-near',
      'cheap-far',
      'expensive-remote',
    ])
  })

  it('keeps nearest usable without a saved location by falling back to newest', () => {
    expect(sortMarketListings(listings, 'nearest', null).map((item) => item.d)).toEqual([
      'mid-near',
      'expensive-remote',
      'cheap-far',
    ])
  })

  it('persists the chosen sort order', () => {
    expect(loadMarketSort()).toBe('newest')
    expect(saveMarketSort('price-desc')).toBe('price-desc')
    expect(loadMarketSort()).toBe('price-desc')
    expect(JSON.parse(localStorage.getItem('bfire:marketSort') ?? 'null')).toBe('price-desc')
  })
})
