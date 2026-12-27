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
import { sampleBtcOffers, sampleListings } from '../src/sandbox/samples'
import { AppStateProvider, useAppState } from '../src/state/AppState'
import { ActionFeedbackProvider } from '../src/state/ActionFeedback'
import { ItemPage } from '../src/pages/Item'
import { WelcomePage } from '../src/pages/Welcome'
import { TradePage } from '../src/pages/Trade'
import {
  DIAG_ACCOUNT_REMOTE_LABEL,
  DIAG_SETTINGS_KEY,
  diagLog,
  flushDiagnosticLog,
  getDiagSettings,
  resetDiagLogForTests,
} from '../src/lib/diagLog'
import { LIVE_OFFER_ACCOUNT_MESSAGE } from '../src/lib/liveOfferGate'
import type { Listing, Session } from '../src/types'

const fetchListings = vi.fn(async () => [] as NostrEvent[])
const fetchListingByShareId = vi.fn(async () => null)
const onRelayReconnect = vi.fn(() => () => {})
const fetchMock = vi.fn()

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
  publishBfireIdentity: vi.fn(async () => ({ ok: [], failed: [], reasons: {} })),
}))

const sellerSecret = generateSecretKey()
const sellerSecretHex = bytesToHex(sellerSecret)

function liveGoodsListing(): Listing {
  const event = buildListingEvent(
    {
      d: 'live-privacy-camera',
      title: 'Live privacy camera',
      summary: 'A real listing',
      description: 'A live Nostr listing that must not take an offer without an account',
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

function liveBtcListing(): Listing {
  const event = buildListingEvent(
    {
      d: 'live-privacy-btc',
      title: 'Sell BTC · 0.01 BTC · Zelle',
      summary: 'A real Bitcoin offer',
      description: 'A live Bitcoin P2P listing that must not take an offer without an account',
      priceSats: 1_000_000,
      geohash: '9q8yy',
      location: 'Zelle',
      bondRatio: 0.15,
      timeoutSec: 3600,
      forfeit: 'bfire@ambosspay.com',
      expirationHours: 24,
      image: '/listings/btc.svg',
      category: 'btc',
      market: 'btc',
      btcSide: 'sell',
      paymentRail: 'zelle',
      premiumPct: 2,
    },
    sellerSecretHex,
  )
  const listing = listingFromEvent(event, false)
  if (!listing) throw new Error('signed BTC listing failed to parse')
  return listing
}

function incompleteBuyer(): Session {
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

function storedTrades(): unknown[] {
  return JSON.parse(localStorage.getItem('bfire:trades') || '[]') as unknown[]
}

function renderApp(path: string) {
  return render(
    <AppStateProvider>
      <ActionFeedbackProvider>
        <MemoryRouter initialEntries={[path]}>
          <LocationProbe />
          <Routes>
            <Route path="/" element={<p>Market home</p>} />
            <Route path="/listings" element={<p>Listings</p>} />
            <Route path="/item/:id" element={<ItemPage />} />
            <Route path="/l/:pubkey/:dTag" element={<ItemPage />} />
            <Route path="/welcome" element={<WelcomePage />} />
            <Route path="/trades/:id" element={<TradePage />} />
          </Routes>
        </MemoryRouter>
      </ActionFeedbackProvider>
    </AppStateProvider>,
  )
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  resetDiagLogForTests()
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [])
  fetchListingByShareId.mockReset()
  fetchListingByShareId.mockImplementation(async () => null)
  fetchMock.mockReset()
  fetchMock.mockResolvedValue({ ok: true })
  vi.stubGlobal('fetch', fetchMock)
  document.body.removeAttribute('data-start-error')
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
  resetDiagLogForTests()
  vi.unstubAllGlobals()
})

describe('anonymous debug logging', () => {
  it('does not POST to /api/debug-log on a fresh visit with no account', async () => {
    renderApp('/welcome')
    expect(await screen.findByRole('heading', { name: 'Create your account' })).toBeTruthy()
    expect(getDiagSettings().remoteEnabled).toBe(false)
    diagLog('ui', 'first-visit', { path: '/welcome' })
    await flushDiagnosticLog()
    expect(fetchMock.mock.calls.filter((call) => call[0] === '/api/debug-log')).toHaveLength(0)
  })
})

describe('account creation debug log sharing', () => {
  it('checks the beta debug logs box by default and enables remote logging on submit', async () => {
    const user = userEvent.setup()
    renderApp('/welcome')

    const box = await screen.findByLabelText(DIAG_ACCOUNT_REMOTE_LABEL)
    expect(box).toHaveProperty('checked', true)

    await user.click(screen.getByRole('button', { name: 'Create account' }))
    expect(await screen.findByRole('heading', { name: 'Save your recovery key' })).toBeTruthy()
    expect(screen.getByLabelText(DIAG_ACCOUNT_REMOTE_LABEL)).toHaveProperty('checked', true)
    await user.click(screen.getByRole('button', { name: 'Continue to Market' }))

    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem(DIAG_SETTINGS_KEY) ?? '{}')).toMatchObject({
        enabled: true,
        remoteEnabled: true,
      }),
    )
  })

  it('persists opt-out when the beta debug logs box is unchecked before submit', async () => {
    const user = userEvent.setup()
    renderApp('/welcome')

    const box = await screen.findByLabelText(DIAG_ACCOUNT_REMOTE_LABEL)
    await user.click(box)
    expect(box).toHaveProperty('checked', false)

    await user.click(screen.getByRole('button', { name: 'Create account' }))
    expect(await screen.findByRole('heading', { name: 'Save your recovery key' })).toBeTruthy()
    expect(screen.getByLabelText(DIAG_ACCOUNT_REMOTE_LABEL)).toHaveProperty('checked', false)
    await user.click(screen.getByRole('button', { name: 'Continue to Market' }))

    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem(DIAG_SETTINGS_KEY) ?? '{}')).toMatchObject({
        enabled: true,
        remoteEnabled: false,
      }),
    )
  })
})

describe('live offers require an account', () => {
  it('blocks a Live-mode goods listing opened by direct URL until an account exists', async () => {
    const listing = liveGoodsListing()
    fetchListingByShareId.mockImplementation(async () => listing)
    localStorage.setItem('bfire:sandbox', JSON.stringify(false))
    renderApp(listingSharePath(listing))

    expect(await screen.findByText('Live privacy camera')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Make an offer' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Send offer' })).toBeNull()
    expect(document.querySelector('[data-live-offer-gate="true"]')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Create live account & make offer' })).toBeTruthy()
    expect(storedTrades()).toHaveLength(0)
  })

  it('blocks a Live-mode Bitcoin listing until an account exists', async () => {
    const listing = liveBtcListing()
    fetchListingByShareId.mockImplementation(async () => listing)
    localStorage.setItem('bfire:sandbox', JSON.stringify(false))
    renderApp(listingSharePath(listing))

    expect(await screen.findByText('Sell BTC · 0.01 BTC · Zelle')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Buy this BTC' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Send offer' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Create live account & make offer' })).toBeTruthy()
    expect(storedTrades()).toHaveLength(0)
  })

  it('blocks a live offer when the vault is ready but onboarding is unfinished', async () => {
    const listing = liveGoodsListing()
    const session = incompleteBuyer()
    fetchListingByShareId.mockImplementation(async () => listing)
    localStorage.setItem('bfire:sandbox', JSON.stringify(false))
    localStorage.setItem('bfire:session', JSON.stringify(session))
    renderApp(listingSharePath(listing))

    expect(await screen.findByText('Live privacy camera')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Make an offer' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Finish live account setup' })).toBeTruthy()
    expect(storedTrades()).toHaveLength(0)
  })

  it('refuses startTrade for a live listing with no account', async () => {
    const listing = liveGoodsListing()
    localStorage.setItem('bfire:sandbox', JSON.stringify(false))
    const user = userEvent.setup()
    render(
      <AppStateProvider>
        <StartTradeProbe listing={listing} />
      </AppStateProvider>,
    )

    await user.click(screen.getByRole('button', { name: 'Start trade' }))
    await waitFor(() => expect(document.body.getAttribute('data-start-error')).toBe(LIVE_OFFER_ACCOUNT_MESSAGE))
    expect(storedTrades()).toHaveLength(0)
  })

  it('returns to the listing after creating an account from the offer CTA', async () => {
    const listing = liveGoodsListing()
    fetchListingByShareId.mockImplementation(async () => listing)
    localStorage.setItem('bfire:sandbox', JSON.stringify(false))
    const user = userEvent.setup()
    renderApp(listingSharePath(listing))

    await user.click(await screen.findByRole('button', { name: 'Create live account & make offer' }))
    expect(sessionStorage.getItem('bfire:onboardingReturn')).toBe(listingSharePath(listing))
    expect(await screen.findByRole('heading', { name: 'Create your account' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Already have a Nostr account?' })).toHaveProperty('ariaExpanded', 'false')
    expect(screen.queryByRole('button', { name: 'Connect browser extension' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Create account' }))
    expect(await screen.findByRole('heading', { name: 'Save your recovery key' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Continue to Market' }))

    await waitFor(() => expect(screen.getByTestId('path').textContent).toBe(listingSharePath(listing)))
    expect(await screen.findByRole('button', { name: 'Make an offer' })).toBeTruthy()
  })

  it('still allows a practice offer on a sample listing with no account', async () => {
    const listing = sampleListings()[0]!
    localStorage.setItem('bfire:sandbox', JSON.stringify(true))
    const user = userEvent.setup()
    renderApp(listingSharePath(listing))

    await user.click(await screen.findByRole('button', { name: 'Make an offer' }))
    expect(await screen.findByRole('button', { name: 'Send offer' })).toBeTruthy()
    expect(localStorage.getItem('bfire:session')).toBeNull()
  })

  it('still allows a practice Bitcoin offer with no account', async () => {
    const listing = sampleBtcOffers()[0]!
    localStorage.setItem('bfire:sandbox', JSON.stringify(true))
    const user = userEvent.setup()
    renderApp(listingSharePath(listing))

    const action = listing.btcSide === 'buy' ? 'Sell BTC to this buyer' : 'Buy this BTC'
    await user.click(await screen.findByRole('button', { name: action }))
    expect(storedTrades()).toHaveLength(1)
    expect(localStorage.getItem('bfire:session')).toBeNull()
  })
})
