/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { Event as NostrEvent } from 'nostr-tools'
import { AppStateProvider } from '../src/state/AppState'
import { BtcMarketPage } from '../src/pages/BtcMarket'
import { MarketPage } from '../src/pages/Market'
import { sampleBtcOffers, sampleListings } from '../src/sandbox/samples'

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

beforeEach(() => {
  localStorage.clear()
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [])
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(true))
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('Buy/Sell BTC market', () => {
  it('shows sample Zelle BTC offers in Practice mode', async () => {
    render(
      <AppStateProvider>
        <MemoryRouter>
          <BtcMarketPage />
        </MemoryRouter>
      </AppStateProvider>,
    )

    expect(await screen.findByRole('heading', { name: 'Bitcoin offers' })).toBeTruthy()
    expect(screen.getByText(sampleBtcOffers()[0]!.summary)).toBeTruthy()
    expect(screen.getAllByText(/Zelle/).length).toBeGreaterThan(0)
  })

  it('keeps BTC offers off the physical goods listings page', async () => {
    render(
      <AppStateProvider>
        <MemoryRouter>
          <MarketPage />
        </MemoryRouter>
      </AppStateProvider>,
    )

    expect(await screen.findByText('No listings yet')).toBeTruthy()
    expect(screen.queryByText(sampleListings()[0]!.title)).toBeNull()
    expect(screen.queryByText(sampleBtcOffers()[0]!.summary)).toBeNull()
  })
})
