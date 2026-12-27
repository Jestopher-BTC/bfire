/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import type { Event as NostrEvent } from 'nostr-tools'
import { bytesToHex } from '../src/lib/bytes'
import { npubFromPubkey } from '../src/nostr/keys'
import { listingSharePath } from '../src/lib/lightning'
import { buildListingEvent, listingFromEvent } from '../src/protocol/listing'
import { sampleListings } from '../src/sandbox/samples'
import { AppStateProvider, useAppState } from '../src/state/AppState'
import { ItemPage } from '../src/pages/Item'
import { WelcomePage } from '../src/pages/Welcome'
import { TradePage } from '../src/pages/Trade'
import { LIVE_LISTING_DEMO_OFFER_MESSAGE } from '../src/lib/liveOfferGate'
import type { Listing, Session } from '../src/types'

const fetchListings = vi.fn(async () => [] as NostrEvent[])
const fetchListingByShareId = vi.fn(async () => null)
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

vi.mock('../src/nostr/identity', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nostr/identity')>()),
  fetchBfireIdentity: vi.fn(async () => null),
}))

const sellerSecret = generateSecretKey()
const sellerSecretHex = bytesToHex(sellerSecret)

function liveListing(): Listing {
  const event = buildListingEvent(
    {
      d: 'live-mainnet-camera',
      title: 'Live mainnet camera',
      summary: 'A real listing',
      description: 'A live Nostr listing that must not take a practice offer',
      priceSats: 42000,
      geohash: '9q8yy',
      location: 'San Francisco',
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

function readyBuyer(): Session {
  const secret = generateSecretKey()
  const pubkey = getPublicKey(secret)
  const tradeSecret = generateSecretKey()
  return {
    method: 'local',
    pubkey,
    npub: npubFromPubkey(pubkey),
    secretHex: bytesToHex(secret),
    lud16: 'buyer@strike.me',
    arkSecretHex: bytesToHex(generateSecretKey()),
    arkPubkey: getPublicKey(generateSecretKey()),
    tradeSecretHex: bytesToHex(tradeSecret),
    tradePubkey: getPublicKey(tradeSecret),
    vaultUnlocked: true,
  }
}

function LocationProbe() {
  const location = useLocation()
  return <p data-testid="path">{`${location.pathname}${location.search}`}</p>
}

function StartTradeProbe({ listing }: { listing: Listing }) {
  const { startTrade } = useAppState()
  return (
    <button
      type="button"
      onClick={() => {
        void startTrade(listing).catch((error: unknown) => {
          const message = error instanceof Error ? error.message : 'failed'
          document.body.setAttribute('data-start-error', message)
        })
      }}
    >
      Start trade
    </button>
  )
}

function seedRemoteListing(listing: Listing) {
  fetchListingByShareId.mockImplementation(async () => listing)
}

function storedTrades(): unknown[] {
  return JSON.parse(localStorage.getItem('bfire:trades') || '[]') as unknown[]
}

function renderItem(listing: Listing) {
  return render(
    <AppStateProvider>
      <MemoryRouter initialEntries={[listingSharePath(listing)]}>
        <LocationProbe />
        <Routes>
          <Route path="/item/:id" element={<ItemPage />} />
          <Route path="/welcome" element={<WelcomePage />} />
          <Route path="/trades/:id" element={<TradePage />} />
        </Routes>
      </MemoryRouter>
    </AppStateProvider>,
  )
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(true))
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [])
  fetchListingByShareId.mockReset()
  fetchListingByShareId.mockImplementation(async () => null)
  document.body.removeAttribute('data-start-error')
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
})

describe('live listings in Practice mode', () => {
  it('does not allow a demo offer and shows the Live-mode switch prompt', async () => {
    const listing = liveListing()
    seedRemoteListing(listing)
    renderItem(listing)

    expect(await screen.findByText('Live mainnet camera')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Make an offer' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Send offer' })).toBeNull()
    expect(document.querySelector('[data-live-offer-gate="true"]')).toBeTruthy()
    expect(screen.getByText(/currently in Practice mode/i)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Create live account & make offer' })).toBeTruthy()
    expect(storedTrades()).toHaveLength(0)
  })

  it('switches to Live mode and starts a local account while staying on the listing', async () => {
    const listing = liveListing()
    seedRemoteListing(listing)
    const user = userEvent.setup()
    renderItem(listing)

    await user.click(await screen.findByRole('button', { name: 'Create live account & make offer' }))

    await waitFor(() => expect(localStorage.getItem('bfire:sandbox')).toBe('false'))
    expect(screen.getByTestId('path').textContent).toBe(listingSharePath(listing))
    expect(localStorage.getItem('bfire:session')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Send offer' })).toBeNull()
    expect(await screen.findByRole('button', { name: 'Finish live account setup' })).toBeTruthy()
    expect(storedTrades()).toHaveLength(0)
  })

  it('lets a vault-ready visitor switch to Live and stay on the listing ready to offer', async () => {
    const listing = liveListing()
    const session = readyBuyer()
    seedRemoteListing(listing)
    localStorage.setItem('bfire:session', JSON.stringify(session))
    localStorage.setItem(
      'bfire:onboarding',
      JSON.stringify({ complete: true, pubkey: session.pubkey, completedAt: 1 }),
    )
    const user = userEvent.setup()
    renderItem(listing)

    await user.click(await screen.findByRole('button', { name: 'Switch to Live & make offer' }))

    await waitFor(() => expect(localStorage.getItem('bfire:sandbox')).toBe('false'))
    expect(screen.getByTestId('path').textContent).toBe(listingSharePath(listing))
    expect(await screen.findByRole('button', { name: 'Make an offer' })).toBeTruthy()
  })

  it('refuses startTrade for a live listing while Practice mode is on', async () => {
    const listing = liveListing()
    const user = userEvent.setup()
    render(
      <AppStateProvider>
        <StartTradeProbe listing={listing} />
      </AppStateProvider>,
    )

    await user.click(screen.getByRole('button', { name: 'Start trade' }))
    await waitFor(() => expect(document.body.getAttribute('data-start-error')).toBe(LIVE_LISTING_DEMO_OFFER_MESSAGE))
    expect(storedTrades()).toHaveLength(0)
  })
})

describe('sample demo listings', () => {
  it('still allows a practice offer in Practice mode', async () => {
    const listing = sampleListings()[0]!
    const user = userEvent.setup()
    renderItem(listing)

    await user.click(await screen.findByRole('button', { name: 'Make an offer' }))
    expect(await screen.findByRole('button', { name: 'Send offer' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Create live account & make offer' })).toBeNull()
    const trades = JSON.parse(localStorage.getItem('bfire:trades') || '[]') as { demo?: boolean }[]
    expect(trades).toHaveLength(1)
    expect(trades[0]?.demo).toBe(true)
  })
})
