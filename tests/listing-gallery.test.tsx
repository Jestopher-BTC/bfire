/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { generateSecretKey } from 'nostr-tools/pure'
import type { Event as NostrEvent } from 'nostr-tools'
import { bytesToHex } from '../src/lib/bytes'
import { buildListingEvent, listingFromEvent } from '../src/protocol/listing'
import { AppStateProvider } from '../src/state/AppState'
import { ItemPage } from '../src/pages/Item'
import { MarketPage } from '../src/pages/Market'
import type { Listing } from '../src/types'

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
    queryEvents: async () => [],
    onRelayReconnect: (...args: unknown[]) => onRelayReconnect(...args),
  }
})

const sellerSecret = generateSecretKey()
const sellerSecretHex = bytesToHex(sellerSecret)
const PHOTOS = [
  'https://blossom.primal.net/one.jpg',
  'https://blossom.primal.net/two.jpg',
  'https://cdn.satellite.earth/three.webp',
  'https://cdn.satellite.earth/four.png',
]

function signedListing(images = PHOTOS): Listing {
  const event = buildListingEvent(
    {
      d: 'gallery-camera',
      title: 'Gallery camera',
      summary: 'Four photos',
      description: 'A listing with a photo gallery',
      priceSats: 42000,
      geohash: '9q8yy',
      location: 'San Francisco',
      bondRatio: 1,
      timeoutSec: 3600,
      forfeit: 'opensats@npub.cash',
      expirationHours: 24,
      image: images[0] ?? '',
      images,
      category: 'goods',
    },
    sellerSecretHex,
  )
  const listing = listingFromEvent(event, false)
  if (!listing) throw new Error('signed listing failed to parse')
  return listing
}

function seed(listing: Listing) {
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(false))
  localStorage.setItem('bfire:listings', JSON.stringify([listing]))
}

beforeEach(() => {
  localStorage.clear()
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [])
  fetchListingByShareId.mockReset()
  fetchListingByShareId.mockImplementation(async () => null)
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('Listing detail gallery and Market photo badge', () => {
  it('navigates a multi-photo listing with next, previous, and the photo count', async () => {
    const listing = signedListing()
    seed(listing)
    const user = userEvent.setup()
    render(
      <AppStateProvider>
        <MemoryRouter initialEntries={[`/item/${listing.d}`]}>
          <Routes>
            <Route path="/item/:id" element={<ItemPage />} />
          </Routes>
        </MemoryRouter>
      </AppStateProvider>,
    )

    expect(await screen.findByText('Gallery camera')).toBeTruthy()
    expect(screen.getByText('1 / 4')).toBeTruthy()
    expect(document.querySelector('.item-hero')?.getAttribute('src')).toBe(PHOTOS[0])

    await user.click(screen.getByRole('button', { name: 'Next photo' }))
    expect(screen.getByText('2 / 4')).toBeTruthy()
    expect(document.querySelector('.item-hero')?.getAttribute('src')).toBe(PHOTOS[1])

    await user.click(screen.getByRole('button', { name: 'Previous photo' }))
    expect(screen.getByText('1 / 4')).toBeTruthy()
  })

  it('falls back to a single hero image when a listing has one photo', async () => {
    const listing = signedListing(['https://blossom.primal.net/only.jpg'])
    seed(listing)
    render(
      <AppStateProvider>
        <MemoryRouter initialEntries={[`/item/${listing.d}`]}>
          <Routes>
            <Route path="/item/:id" element={<ItemPage />} />
          </Routes>
        </MemoryRouter>
      </AppStateProvider>,
    )
    expect(await screen.findByText('Gallery camera')).toBeTruthy()
    expect(screen.queryByText('1 / 1')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Next photo' })).toBeNull()
    expect(document.querySelector('.item-hero')?.getAttribute('src')).toBe('https://blossom.primal.net/only.jpg')
  })

  it('shows the cover photo and a photo-count badge on Market cards', async () => {
    const listing = signedListing()
    seed(listing)
    render(
      <AppStateProvider>
        <MemoryRouter>
          <MarketPage />
        </MemoryRouter>
      </AppStateProvider>,
    )
    expect(await screen.findByText('Gallery camera')).toBeTruthy()
    expect(screen.getByText('4 photos')).toBeTruthy()
    expect(document.querySelector('.listing-card img')?.getAttribute('src')).toBe(PHOTOS[0])
  })
})
