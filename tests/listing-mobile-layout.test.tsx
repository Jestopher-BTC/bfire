/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { generateSecretKey } from 'nostr-tools/pure'
import type { Event as NostrEvent } from 'nostr-tools'
import { bytesToHex } from '../src/lib/bytes'
import { listingSharePath } from '../src/lib/lightning'
import { buildListingEvent, listingFromEvent } from '../src/protocol/listing'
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
function liveListing(): Listing {
  const event = buildListingEvent(
    {
      d: 'layout-hot-sauce',
      title: 'Layout hot sauce',
      summary: 'A share-link listing',
      description: 'Opened from a share link on a phone',
      priceSats: 32711,
      geohash: 'dn5bp',
      location: 'Charlotte, North Carolina',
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

function renderListing(listing: Listing) {
  return render(
    <AppStateProvider>
      <MemoryRouter initialEntries={[listingSharePath(listing)]}>
        <Routes>
          <Route path="/l/:pubkey/:dTag" element={<ItemPage />} />
        </Routes>
      </MemoryRouter>
    </AppStateProvider>,
  )
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(false))
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [])
  fetchListingByShareId.mockReset()
  fetchListingByShareId.mockImplementation(async () => null)
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('logged-out listing layout', () => {
  it('keeps Copy share link inside the account card and out of a sticky bar', async () => {
    const listing = liveListing()
    localStorage.setItem('bfire:listings', JSON.stringify([listing]))
    renderListing(listing)

    expect(await screen.findByRole('heading', { name: 'Layout hot sauce' })).toBeTruthy()
    const gate = document.querySelector('[data-live-offer-gate="true"]')
    const copy = screen.getByRole('button', { name: 'Copy share link' })
    expect(gate).toBeTruthy()
    expect(gate?.contains(copy)).toBe(true)
    expect(document.querySelector('.item-layout > .stack > .item-actions')).toBeNull()
  })
})
