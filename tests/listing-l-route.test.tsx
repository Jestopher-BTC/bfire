/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import type { Event as NostrEvent } from 'nostr-tools'
import { bytesToHex } from '../src/lib/bytes'
import { buildListingEvent, listingFromEvent } from '../src/protocol/listing'
import { listingSharePath } from '../src/lib/lightning'
import { AppStateProvider } from '../src/state/AppState'
import { ItemPage } from '../src/pages/Item'
import type { Listing } from '../src/types'

const fetchListings = vi.fn(async () => [] as NostrEvent[])
const fetchListingByShareId = vi.fn(async () => null as Listing | null)
const onRelayReconnect = vi.fn(() => () => {})

vi.mock('../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/relays')>()
  return {
    ...actual,
    fetchListings: (...args: unknown[]) => fetchListings(...args),
    fetchListingByShareId: (...args: unknown[]) => fetchListingByShareId(...args),
    queryEvents: async () => [],
    onRelayReconnect: (...args: unknown[]) => onRelayReconnect(...args),
  }
})

const sellerSecret = generateSecretKey()
const sellerSecretHex = bytesToHex(sellerSecret)
const sellerPubkey = getPublicKey(sellerSecret)

function signedListing(): Listing {
  const event = buildListingEvent(
    {
      d: 'route-camera',
      title: 'Route film camera',
      summary: 'Cold open listing',
      description: 'Opened from a share link',
      priceSats: 42000,
      geohash: '9q8yy',
      location: 'San Francisco',
      bondRatio: 1,
      timeoutSec: 3600,
      forfeit: 'opensats@npub.cash',
      expirationHours: 24,
      image: '/listings/camera.svg',
      category: 'goods',
    },
    sellerSecretHex,
  )
  const listing = listingFromEvent(event, false)
  if (!listing) throw new Error('signed listing failed to parse')
  return listing
}

function renderListing(path: string) {
  return render(
    <AppStateProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/item/:id" element={<ItemPage />} />
          <Route path="/l/:pubkey/:dTag" element={<ItemPage />} />
        </Routes>
      </MemoryRouter>
    </AppStateProvider>,
  )
}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(true))
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [])
  fetchListingByShareId.mockReset()
  fetchListingByShareId.mockImplementation(async () => null)
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('listing /l/:pubkey/:dTag route', () => {
  it('renders a cached listing from /l/:pubkey/:dTag', async () => {
    const listing = signedListing()
    localStorage.setItem('bfire:listings', JSON.stringify([listing]))
    renderListing(listingSharePath(listing))

    expect(await screen.findByRole('heading', { name: 'Route film camera' })).toBeTruthy()
    expect(screen.getByText('Opened from a share link')).toBeTruthy()
    expect(fetchListingByShareId).not.toHaveBeenCalled()
  })

  it('cold-opens /l/:pubkey/:dTag by fetching authors and #d before the market feed loads', async () => {
    const listing = signedListing()
    fetchListingByShareId.mockImplementation(async (id: unknown) => {
      expect(id).toBe(`${sellerPubkey}:route-camera`)
      return listing
    })
    renderListing(`/l/${sellerPubkey}/route-camera`)

    expect(await screen.findByRole('heading', { name: 'Route film camera' })).toBeTruthy()
    await waitFor(() => expect(fetchListingByShareId).toHaveBeenCalled())
    expect(fetchListingByShareId.mock.calls[0]?.[0]).toBe(`${sellerPubkey}:route-camera`)
  })

  it('still opens the same listing from a legacy /item/:naddr URL', async () => {
    const listing = signedListing()
    fetchListingByShareId.mockImplementation(async (id: unknown) => {
      expect(id).toBe(listing.naddr)
      return listing
    })
    renderListing(`/item/${listing.naddr}`)

    expect(await screen.findByRole('heading', { name: 'Route film camera' })).toBeTruthy()
    expect(fetchListingByShareId.mock.calls[0]?.[0]).toBe(listing.naddr)
  })

  it('shows not found for a /l/ URL whose pubkey is not 64-character hex', async () => {
    renderListing('/l/not-a-pubkey/route-camera')
    expect(await screen.findByRole('heading', { name: 'Listing not found' })).toBeTruthy()
    expect(fetchListingByShareId).not.toHaveBeenCalled()
  })
})
