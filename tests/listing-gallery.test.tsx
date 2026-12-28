/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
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

describe('Listing full-image viewer', () => {
  function renderItem(listing: Listing) {
    seed(listing)
    return render(
      <AppStateProvider>
        <MemoryRouter initialEntries={[`/item/${listing.d}`]}>
          <Routes>
            <Route path="/item/:id" element={<ItemPage />} />
          </Routes>
        </MemoryRouter>
      </AppStateProvider>,
    )
  }

  it('opens an uncropped full-image viewer from the listing hero', async () => {
    const listing = signedListing(['https://blossom.primal.net/only.jpg'])
    const user = userEvent.setup()
    renderItem(listing)

    expect(await screen.findByText('Gallery camera')).toBeTruthy()
    const open = screen.getByRole('button', { name: 'View full image' })
    expect(open.querySelector('.listing-hero-expand')).toBeTruthy()
    await user.click(open)

    const dialog = screen.getByRole('dialog', { name: 'Full listing photo' })
    const fullImage = within(dialog).getByRole('img', { name: 'Gallery camera' })
    expect(fullImage.getAttribute('src')).toBe('https://blossom.primal.net/only.jpg')
    expect(fullImage.classList.contains('listing-photo-lightbox-image')).toBe(true)
    expect(within(dialog).queryByText('1 / 1')).toBeNull()
  })

  it('closes the viewer with the close button, backdrop, and Escape', async () => {
    const listing = signedListing(['https://blossom.primal.net/only.jpg'])
    const user = userEvent.setup()
    renderItem(listing)
    expect(await screen.findByText('Gallery camera')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'View full image' }))
    await user.click(screen.getByRole('button', { name: 'Close full image' }))
    expect(screen.queryByRole('dialog', { name: 'Full listing photo' })).toBeNull()

    await user.click(screen.getByRole('button', { name: 'View full image' }))
    fireEvent.mouseDown(document.querySelector('.listing-photo-lightbox-backdrop')!)
    expect(screen.queryByRole('dialog', { name: 'Full listing photo' })).toBeNull()

    await user.click(screen.getByRole('button', { name: 'View full image' }))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Full listing photo' })).toBeNull()
  })

  it('navigates photos in the viewer with buttons, arrows, swipe, and listing thumbnails', async () => {
    const listing = signedListing()
    const user = userEvent.setup()
    renderItem(listing)
    expect(await screen.findByText('Gallery camera')).toBeTruthy()

    await user.click(screen.getAllByRole('tab')[2]!)
    expect(document.querySelector('.item-hero')?.getAttribute('src')).toBe(PHOTOS[2])

    await user.click(screen.getByRole('button', { name: 'View full image' }))
    const dialog = screen.getByRole('dialog', { name: 'Full listing photo 3 of 4' })
    expect(within(dialog).getByText('3 / 4')).toBeTruthy()
    expect(within(dialog).getByRole('img').getAttribute('src')).toBe(PHOTOS[2])

    await user.click(within(dialog).getByRole('button', { name: 'Next photo' }))
    expect(screen.getByRole('dialog', { name: 'Full listing photo 4 of 4' })).toBeTruthy()
    expect(within(screen.getByRole('dialog')).getByRole('img').getAttribute('src')).toBe(PHOTOS[3])

    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('dialog', { name: 'Full listing photo 1 of 4' })).toBeTruthy()

    await user.keyboard('{ArrowLeft}')
    expect(screen.getByRole('dialog', { name: 'Full listing photo 4 of 4' })).toBeTruthy()

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Previous photo' }))
    expect(screen.getByRole('dialog', { name: 'Full listing photo 3 of 4' })).toBeTruthy()

    const viewer = screen.getByRole('dialog')
    fireEvent.pointerDown(viewer, { clientX: 180, pointerType: 'touch' })
    fireEvent.pointerUp(viewer, { clientX: 80, pointerType: 'touch' })
    expect(screen.getByRole('dialog', { name: 'Full listing photo 4 of 4' })).toBeTruthy()

    fireEvent.pointerDown(screen.getByRole('dialog'), { clientX: 80, pointerType: 'touch' })
    fireEvent.pointerUp(screen.getByRole('dialog'), { clientX: 180, pointerType: 'touch' })
    expect(screen.getByRole('dialog', { name: 'Full listing photo 3 of 4' })).toBeTruthy()
  })
})
