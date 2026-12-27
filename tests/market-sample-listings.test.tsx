/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { Event as NostrEvent } from 'nostr-tools'
import { AppStateProvider } from '../src/state/AppState'
import { MarketPage } from '../src/pages/Market'
import { sampleListings } from '../src/sandbox/samples'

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

const SAMPLE_TITLE = sampleListings()[0]?.title ?? 'Leica M6 TTL, black chrome'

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
  it('hides sample listings in live Market mode and shows a post-listing empty state', async () => {
    localStorage.setItem('bfire:sandbox', JSON.stringify(false))
    renderMarket()

    expect(await screen.findByText('Nothing is for sale yet. Be the first.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Sell something' })).toBeTruthy()
    expect(screen.queryByText(SAMPLE_TITLE)).toBeNull()
  })

  it('keeps sample listings visible in Practice mode', async () => {
    localStorage.setItem('bfire:sandbox', JSON.stringify(true))
    renderMarket()

    expect(await screen.findByText(SAMPLE_TITLE)).toBeTruthy()
    expect(screen.queryByText('Nothing is for sale yet. Be the first.')).toBeNull()
  })
})
