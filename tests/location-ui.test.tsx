/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import type { Event as NostrEvent } from 'nostr-tools'
import { AppStateProvider } from '../src/state/AppState'
import { MarketPage } from '../src/pages/Market'
import { SettingsPage } from '../src/pages/Settings'
import { generateSecretKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { buildListingEvent, listingFromEvent } from '../src/protocol/listing'
import { addSavedLocation } from '../src/lib/userLocation'
import type { Listing } from '../src/types'

const sellerSecretHex = bytesToHex(generateSecretKey())

function liveListing(input: {
  d: string
  title: string
  geohash: string
  location: string
  fulfillment: 'meetup' | 'both'
}): Listing {
  const event = buildListingEvent(
    {
      d: input.d,
      title: input.title,
      summary: input.title,
      description: input.title,
      priceSats: 42000,
      geohash: input.geohash,
      location: input.location,
      bondRatio: 1,
      timeoutSec: 3600,
      forfeit: 'bfire@ambosspay.com',
      expirationHours: 24,
      image: '/listings/camera.svg',
      category: 'goods',
      fulfillment: input.fulfillment,
      radiusKm: 15,
    },
    sellerSecretHex,
  )
  const listing = listingFromEvent(event, false)
  if (!listing) throw new Error('signed listing failed to parse')
  return listing
}

const sfListing = liveListing({
  d: 'sf-camera',
  title: 'Mission film camera',
  geohash: '9q8yy',
  location: 'San Francisco',
  fulfillment: 'both',
})
const brooklynListing = liveListing({
  d: 'brooklyn-bike',
  title: 'Brooklyn track frameset',
  geohash: 'dr5ru',
  location: 'Brooklyn',
  fulfillment: 'meetup',
})

const fetchListings = vi.fn(async () => [] as NostrEvent[])
const publishEvent = vi.fn(async (event: NostrEvent) => ({
  ok: ['wss://relay.example'],
  failed: [],
  reasons: {},
  event,
}))
const fetchListingByShareId = vi.fn(async () => null)
const onRelayReconnect = vi.fn(() => () => {})

vi.mock('../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/relays')>()
  return {
    ...actual,
    fetchListings: (...args: unknown[]) => fetchListings(...args),
    publishEvent: (...args: unknown[]) => publishEvent(...args),
    fetchListingByShareId: (...args: unknown[]) => fetchListingByShareId(...args),
    onRelayReconnect: (...args: unknown[]) => onRelayReconnect(...args),
  }
})

beforeEach(() => {
  localStorage.clear()
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [sfListing.event, brooklynListing.event])
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(true))
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('offline')
    }),
  )
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
})

describe('location picker and listings filter', () => {
  it('adds a ZIP location from Settings and keeps it after remount', async () => {
    const user = userEvent.setup()
    const view = render(
      <AppStateProvider>
        <MemoryRouter>
          <SettingsPage />
        </MemoryRouter>
      </AppStateProvider>,
    )

    await user.type(screen.getByLabelText('5-digit US ZIP code'), '94110')
    await user.type(screen.getByLabelText('Optional label'), 'Home')
    await user.click(screen.getByRole('button', { name: 'Add location' }))
    expect(await screen.findByText('Home · 94110 · San Francisco, CA')).toBeTruthy()
    view.unmount()

    render(
      <AppStateProvider>
        <MemoryRouter>
          <SettingsPage />
        </MemoryRouter>
      </AppStateProvider>,
    )
    expect(await screen.findByText('Home · 94110 · San Francisco, CA')).toBeTruthy()
  })

  it('filters nearby listings and shows a clear filtered indicator', async () => {
    addSavedLocation({
      label: 'Home',
      place: 'San Francisco, CA',
      lat: 37.77,
      lon: -122.42,
      kind: 'city',
    })
    const user = userEvent.setup()
    render(
      <AppStateProvider>
        <MemoryRouter>
          <MarketPage />
        </MemoryRouter>
      </AppStateProvider>,
    )

    expect(await screen.findByText('Mission film camera')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toMatch(/Filtered:/)
    expect(screen.queryByText('Brooklyn track frameset')).toBeNull()
    expect(screen.getAllByText(/mi away/).length).toBeGreaterThan(0)

    await user.click(screen.getByRole('button', { name: 'Show all' }))
    expect(await screen.findByText('Brooklyn track frameset')).toBeTruthy()
  })

  it('switches listing distances from miles to kilometers', async () => {
    addSavedLocation({
      label: 'Home',
      place: 'San Francisco, CA',
      lat: 37.77,
      lon: -122.42,
      kind: 'city',
    })
    const user = userEvent.setup()
    render(
      <AppStateProvider>
        <MemoryRouter>
          <MarketPage />
        </MemoryRouter>
      </AppStateProvider>,
    )

    expect((await screen.findAllByText(/mi away/)).length).toBeGreaterThan(0)
    await user.click(screen.getByRole('button', { name: 'Filters' }))
    expect(screen.getByRole('button', { name: '25 mi' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'km' }))
    expect((await screen.findAllByText(/km away/)).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: '40 km' })).toBeTruthy()
  })
})
