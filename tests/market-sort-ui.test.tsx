/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { generateSecretKey } from 'nostr-tools/pure'
import type { Event as NostrEvent } from 'nostr-tools'
import { bytesToHex } from '../src/lib/bytes'
import { buildListingEvent, listingFromEvent } from '../src/protocol/listing'
import { addSavedLocation } from '../src/lib/userLocation'
import { saveDistanceUnit } from '../src/lib/distanceUnits'
import { AppStateProvider } from '../src/state/AppState'
import { MarketPage } from '../src/pages/Market'
import { sampleListings } from '../src/sandbox/samples'
import type { Listing } from '../src/types'

const fetchListings = vi.fn(async () => [] as NostrEvent[])
const fetchListingByShareId = vi.fn(async () => null)
const onRelayReconnect = vi.fn(() => () => {})

vi.mock('../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/relays')>()
  return {
    ...actual,
    fetchListings: (...args: unknown[]) => fetchListings(...args),
    fetchListingByShareId: (...args: unknown[]) => fetchListingByShareId(...args),
    onRelayReconnect: (...args: unknown[]) => onRelayReconnect(...args),
  }
})

const sellerSecretHex = bytesToHex(generateSecretKey())

function liveListing(input: {
  d: string
  title: string
  priceSats: number
  createdAt: number
  geohash: string
  location: string
}): Listing {
  const event = buildListingEvent(
    {
      d: input.d,
      title: input.title,
      summary: input.title,
      description: input.title,
      priceSats: input.priceSats,
      geohash: input.geohash,
      location: input.location,
      bondRatio: 1,
      timeoutSec: 3600,
      forfeit: 'bfire@ambosspay.com',
      expirationHours: 48,
      image: '/listings/camera.svg',
      category: 'goods',
      fulfillment: 'meetup',
    },
    sellerSecretHex,
  )
  event.created_at = input.createdAt
  const published = event.tags.find((tag) => tag[0] === 'published_at')
  if (published) published[1] = String(input.createdAt)
  const listing = listingFromEvent(event, false)
  if (!listing) throw new Error('signed listing failed to parse')
  return listing
}

const cheapFar = liveListing({
  d: 'cheap-far',
  title: 'Cheap Brooklyn lamp',
  priceSats: 2000,
  createdAt: 100,
  geohash: 'dr5ru',
  location: 'Brooklyn',
})
const priceyNear = liveListing({
  d: 'pricey-near',
  title: 'Pricey SF camera',
  priceSats: 8000,
  createdAt: 300,
  geohash: '9q8yy',
  location: 'San Francisco',
})

function renderMarket() {
  return render(
    <AppStateProvider>
      <MemoryRouter>
        <MarketPage />
      </MemoryRouter>
    </AppStateProvider>,
  )
}

function listingTitles(): string[] {
  return screen.getAllByRole('heading', { level: 2 }).map((node) => node.textContent ?? '')
}

beforeEach(() => {
  localStorage.clear()
  fetchListings.mockReset()
  fetchListingByShareId.mockReset()
  fetchListings.mockImplementation(async () => [cheapFar.event, priceyNear.event, sampleListings()[0]!.event])
  fetchListingByShareId.mockImplementation(async () => null)
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(false))
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('Market sort controls', () => {
  it('defaults to Newest, hides fake listings, and persists a price sort', async () => {
    const user = userEvent.setup()
    renderMarket()

    expect(await screen.findByText('Pricey SF camera')).toBeTruthy()
    expect(screen.queryByText(sampleListings()[0]!.title)).toBeNull()
    expect((screen.getByLabelText('Sort listings') as HTMLSelectElement).value).toBe('newest')
    expect(listingTitles()).toEqual(['Pricey SF camera', 'Cheap Brooklyn lamp'])

    await user.selectOptions(screen.getByLabelText('Sort listings'), 'price-asc')
    expect(listingTitles()).toEqual(['Cheap Brooklyn lamp', 'Pricey SF camera'])
    expect(JSON.parse(localStorage.getItem('bfire:marketSort') ?? 'null')).toBe('price-asc')
  })

  it('asks for a saved location before nearest sort and keeps the list usable', async () => {
    const user = userEvent.setup()
    renderMarket()

    expect(await screen.findByText('Pricey SF camera')).toBeTruthy()
    await user.selectOptions(screen.getByLabelText('Sort listings'), 'nearest')
    expect(screen.getByRole('status').textContent).toMatch(/saved location/)
    expect(screen.getByRole('link', { name: 'saved location' }).getAttribute('href')).toBe('/settings#location')
    expect(listingTitles()).toEqual(['Pricey SF camera', 'Cheap Brooklyn lamp'])
  })

  it('sorts nearest first from the saved location and honors kilometer labels', async () => {
    addSavedLocation({
      label: 'Home',
      place: 'San Francisco, CA',
      lat: 37.77,
      lon: -122.42,
      kind: 'city',
    })
    saveDistanceUnit('km')
    const user = userEvent.setup()
    renderMarket()

    expect(await screen.findByText('Pricey SF camera')).toBeTruthy()
    await user.selectOptions(screen.getByLabelText('Sort listings'), 'nearest')
    expect(listingTitles()[0]).toBe('Pricey SF camera')
    expect(screen.getAllByText(/km away/).length).toBeGreaterThan(0)
  })
})
