/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { generateSecretKey } from 'nostr-tools/pure'
import type { Event as NostrEvent } from 'nostr-tools'
import { bytesToHex } from '../src/lib/bytes'
import { buildListingEvent, listingFromEvent } from '../src/protocol/listing'
import { AppStateProvider } from '../src/state/AppState'
import { MarketPage } from '../src/pages/Market'
import type { Listing } from '../src/types'
import type { ListingFetchObserver } from '../src/lib/listingFeed'

const fetchListings = vi.fn(async () => [] as NostrEvent[])
const publishEvent = vi.fn(async (event: NostrEvent) => ({
  ok: ['wss://relay.example'],
  failed: [],
  reasons: {},
  event,
}))
const fetchListingByShareId = vi.fn(async () => null)
const onRelayReconnect = vi.fn(() => () => {})
const relaySnapshot = vi.hoisted(() => ({
  current: [
    { url: 'wss://relay.primal.net', connected: true, lastError: '' },
    { url: 'wss://nos.lol', connected: true, lastError: '' },
    { url: 'wss://relay.ditto.pub', connected: true, lastError: '' },
    { url: 'wss://nostr.bitcoiner.social', connected: true, lastError: '' },
    { url: 'wss://offchain.pub', connected: true, lastError: '' },
  ],
}))

vi.mock('../src/lib/protocolSyncLog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/protocolSyncLog')>()
  return {
    ...actual,
    relayConnectionSnapshot: () => relaySnapshot.current,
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
  relaySnapshot.current = relaySnapshot.current.map((relay) => ({ ...relay, connected: true, lastError: '' }))
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(false))
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('Market listing feed loading', () => {
  it('does not show an empty market until the listing fetch settles', async () => {
    let finish: ((events: NostrEvent[]) => void) | undefined
    fetchListings.mockImplementation(
      () =>
        new Promise<NostrEvent[]>((resolve) => {
          finish = resolve
        }),
    )
    renderMarket()

    expect(await screen.findByText(/Loading listings from relays…/)).toBeTruthy()
    expect(document.querySelector('[data-listing-skeletons="true"]')).toBeTruthy()
    expect(screen.queryByText('No listings yet')).toBeNull()
    expect(screen.queryByText(/The market is quiet/)).toBeNull()

    finish?.([])
    expect(await screen.findByText('No listings yet')).toBeTruthy()
    expect(document.querySelector('[data-listing-skeletons="true"]')).toBeNull()
  })

  it('renders listings as soon as a relay event arrives, before the fetch finishes', async () => {
    const live = liveListing()
    let observer: ListingFetchObserver | undefined
    let finish: ((events: NostrEvent[]) => void) | undefined
    fetchListings.mockImplementation((...args: unknown[]) => {
      observer = args[3] as ListingFetchObserver | undefined
      return new Promise<NostrEvent[]>((resolve) => {
        finish = resolve
      })
    })
    renderMarket()

    await waitFor(() => expect(observer).toBeTruthy())
    observer?.onAnswered?.(2, 5)
    expect(await screen.findByText('Loading listings from relays… 2 of 5')).toBeTruthy()
    expect(screen.queryByText('No listings yet')).toBeNull()

    observer?.onEvent?.(live.event)
    expect(await screen.findByText('Live hot sauce')).toBeTruthy()
    expect(screen.getByText('Loading listings from relays… 2 of 5')).toBeTruthy()
    expect(screen.queryByText('No listings yet')).toBeNull()

    observer?.onSettled?.({ timedOut: false, eventCount: 1, answered: 5, total: 5 })
    finish?.([live.event])
    await waitFor(() => expect(screen.queryByText(/Loading listings from relays/)).toBeNull())
    expect(screen.getByText('Live hot sauce')).toBeTruthy()
  })

  it('shows the retry state when relays are unreachable and return no listings', async () => {
    relaySnapshot.current = relaySnapshot.current.map((relay) => ({ ...relay, connected: false, lastError: 'disconnected' }))
    fetchListings.mockImplementation(async () => [])
    renderMarket()

    expect(await screen.findByText("Couldn't reach the relays, retrying")).toBeTruthy()
    expect(document.querySelector('[data-listing-skeletons="true"]')).toBeTruthy()
    expect(screen.queryByText('No listings yet')).toBeNull()
  })

  it('shows the retry state when relays time out with no listings', async () => {
    fetchListings.mockImplementation(async (...args: unknown[]) => {
      const observer = args[3] as ListingFetchObserver | undefined
      observer?.onSettled?.({ timedOut: true, eventCount: 0, answered: 0, total: 5 })
      return []
    })
    renderMarket()

    expect(await screen.findByText("Couldn't reach the relays, retrying")).toBeTruthy()
    expect(document.querySelector('[data-listing-skeletons="true"]')).toBeTruthy()
    expect(screen.queryByText('No listings yet')).toBeNull()
  })
})
