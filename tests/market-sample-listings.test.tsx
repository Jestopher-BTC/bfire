/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { generateSecretKey } from 'nostr-tools/pure'
import type { Event as NostrEvent } from 'nostr-tools'
import { bytesToHex } from '../src/lib/bytes'
import { buildListingEvent, listingFromEvent } from '../src/protocol/listing'
import { AppStateProvider } from '../src/state/AppState'
import { MarketPage } from '../src/pages/Market'
import { PracticePage } from '../src/pages/Practice'
import { gavinListing, isPracticeFixtureListing, sampleListings } from '../src/sandbox/samples'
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

vi.mock('../src/lib/protocolSyncLog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/protocolSyncLog')>()
  return {
    ...actual,
    relayConnectionSnapshot: () => [
      { url: 'wss://relay.primal.net', connected: true, lastError: '' },
      { url: 'wss://nos.lol', connected: true, lastError: '' },
      { url: 'wss://relay.ditto.pub', connected: true, lastError: '' },
      { url: 'wss://nostr.bitcoiner.social', connected: true, lastError: '' },
      { url: 'wss://offchain.pub', connected: true, lastError: '' },
    ],
  }
})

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

const SAMPLE_TITLE = sampleListings()[0]?.title ?? 'Leica M6 TTL, black chrome'
const sellerSecretHex = bytesToHex(generateSecretKey())

function liveListing(): Listing {
  const event = buildListingEvent(
    {
      d: 'live-hot-sauce',
      title: 'Live hot sauce',
      summary: 'A real listing',
      description: 'A real Nostr listing',
      priceSats: 16000,
      geohash: 'dnq8',
      location: 'Charlotte, North Carolina',
      bondRatio: 1,
      timeoutSec: 3600,
      forfeit: 'bfire@ambosspay.com',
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

function renderMarket() {
  return render(
    <AppStateProvider>
      <MemoryRouter>
        <MarketPage />
      </MemoryRouter>
    </AppStateProvider>,
  )
}

beforeEach(() => {
  localStorage.clear()
  fetchListings.mockReset()
  publishEvent.mockClear()
  fetchListingByShareId.mockReset()
  fetchListings.mockImplementation(async () => [])
  fetchListingByShareId.mockImplementation(async () => null)
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('Market sample listings by mode', () => {
  it('hides sample listings in live Market mode and shows a warm empty state', async () => {
    localStorage.setItem('bfire:sandbox', JSON.stringify(false))
    renderMarket()

    expect(await screen.findByText('No listings yet')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Sell something' })).toBeTruthy()
    expect(screen.queryByText(SAMPLE_TITLE)).toBeNull()
  })

  it('keeps sample listings off the Market feed even in Practice mode', async () => {
    localStorage.setItem('bfire:sandbox', JSON.stringify(true))
    renderMarket()

    expect(await screen.findByText('No listings yet')).toBeTruthy()
    expect(screen.queryByText(SAMPLE_TITLE)).toBeNull()
    expect(screen.queryByText('Wagon wheel')).toBeNull()
  })

  it('shows real Nostr listings and still hides practice fixtures', async () => {
    const live = liveListing()
    fetchListings.mockImplementation(async () => [live.event, sampleListings()[0]!.event])
    localStorage.setItem('bfire:sandbox', JSON.stringify(false))
    renderMarket()

    expect(await screen.findByText('Live hot sauce')).toBeTruthy()
    expect(screen.queryByText(SAMPLE_TITLE)).toBeNull()
  })

  it('keeps Gavin practice fixtures available to the /practice tutorial', () => {
    const gavin = gavinListing()
    expect(gavin.title).toBe('Wagon wheel')
    expect(gavin.sample).toBe(true)
    expect(isPracticeFixtureListing(gavin)).toBe(true)
    expect(isPracticeFixtureListing(liveListing())).toBe(false)
  })

  it('still renders the Practice with Gavin tutorial', async () => {
    render(
      <AppStateProvider>
        <MemoryRouter>
          <PracticePage />
        </MemoryRouter>
      </AppStateProvider>,
    )
    expect(await screen.findByRole('heading', { name: 'Practice with Gavin' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'I want to buy' })).toBeTruthy()
  })
})
