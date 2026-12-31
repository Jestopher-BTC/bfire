/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import type { Event as NostrEvent } from 'nostr-tools'
import { bytesToHex } from '../../src/lib/bytes'
import { npubFromPubkey } from '../../src/nostr/keys'
import { listingSharePath } from '../../src/lib/lightning'
import { unsignedListingForPublish } from '../../src/lib/v03ListingPublish'
import { listingFromEvent } from '../../src/protocol/listing'
import { applyLocalAction, createOfferTrade, offerBodyFor } from '../../src/protocol/tradeRuntime'
import { AppStateProvider, useAppState } from '../../src/state/AppState'
import { MarketPage } from '../../src/pages/Market'
import { ItemPage } from '../../src/pages/Item'
import type { Listing, Session, StoredTrade } from '../../src/types'

const fetchListings = vi.fn(async () => [] as NostrEvent[])
const publishEvent = vi.fn(async (event: NostrEvent) => ({
  ok: ['wss://relay.example'],
  failed: [],
  reasons: {},
  event,
}))
const fetchListingByShareId = vi.fn(async () => null)
const onRelayReconnect = vi.fn(() => () => {})

vi.mock('../../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/nostr/relays')>()
  return {
    ...actual,
    fetchListings: (...args: unknown[]) => fetchListings(...args),
    publishEvent: (...args: unknown[]) => publishEvent(...args),
    fetchListingByShareId: (...args: unknown[]) => fetchListingByShareId(...args),
    queryEvents: async () => [],
    onRelayReconnect: (...args: unknown[]) => onRelayReconnect(...args),
  }
})

vi.mock('../../src/ark/tradeKeys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/ark/tradeKeys')>()),
  ensureTradeArkKeypair: vi.fn(async () => undefined),
}))

const sellerSecret = generateSecretKey()
const sellerPubkey = getPublicKey(sellerSecret)
const LISTING_TITLE = 'Dual tag restock camera'

function dualListing(restock = true): Listing {
  const tradeKey = getPublicKey(generateSecretKey())
  const unsigned = unsignedListingForPublish(
    {
      d: 'dual-restock-camera',
      title: LISTING_TITLE,
      summary: LISTING_TITLE,
      description: 'A camera with both tag sets',
      priceSats: 42000,
      geohash: '9q8yy',
      location: 'San Francisco',
      bondRatio: 1,
      timeoutSec: 14 * 24 * 60 * 60,
      forfeit: 'opensats@npub.cash',
      expirationHours: 24,
      image: '/listings/camera.svg',
      category: 'goods',
      restock,
      tradePubkey: tradeKey,
    },
    sellerPubkey,
    { v03: true, relays: ['wss://relay.example'], network: 'mutinynet', arkSecretHex: bytesToHex(sellerSecret), coinLifetimeSec: 7 * 24 * 60 * 60 },
  )
  const event = finalizeEvent(unsigned, sellerSecret)
  const listing = listingFromEvent(event, false)
  if (!listing) throw new Error('dual-tagged listing failed the v0.2 parser')
  return listing
}

function localSession(secret = sellerSecret, pubkey = sellerPubkey): Session {
  const tradeSecret = generateSecretKey()
  return {
    method: 'local',
    pubkey,
    npub: npubFromPubkey(pubkey),
    secretHex: bytesToHex(secret),
    lud16: 'seller@strike.me',
    arkSecretHex: bytesToHex(generateSecretKey()),
    arkPubkey: getPublicKey(generateSecretKey()),
    tradeSecretHex: bytesToHex(tradeSecret),
    tradePubkey: getPublicKey(tradeSecret),
    vaultUnlocked: true,
  }
}

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function offeredTrade(listing: Listing, id: string): StoredTrade {
  const buyer = keys()
  const seller = keys()
  const draft = createOfferTrade({
    listing,
    tradeId: id,
    session: null,
    demo: false,
    userRole: 'buyer',
    actors: {
      buyerSecret: buyer.secret,
      sellerSecret: seller.secret,
      buyerPubkey: buyer.pubkey,
      sellerPubkey: listing.pubkey,
      buyerArkSecret: bytesToHex(generateSecretKey()),
      sellerArkSecret: bytesToHex(generateSecretKey()),
      buyerArkPk: getPublicKey(generateSecretKey()),
      sellerArkPk: getPublicKey(generateSecretKey()),
      buyerTradePubkey: buyer.pubkey,
      sellerTradePubkey: listing.tradePubkey || seller.pubkey,
      buyerTradeSecret: buyer.secret,
      sellerTradeSecret: seller.secret,
    },
    buyerLud16: 'first-buyer@wallet.com',
    sellerLud16: 'seller@strike.me',
  })
  return applyLocalAction(draft, null, 'buyer', 'trade.offer', offerBodyFor(draft, null)).stored
}

function liveTrade(listing: Listing, stage: StoredTrade['trade']['stage'], id: string): StoredTrade {
  const stored = offeredTrade(listing, id)
  return { ...stored, userRole: 'seller', trade: { ...stored.trade, stage } }
}

function seedState(options: { session: Session; listing: Listing; trades?: StoredTrade[] }) {
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(false))
  localStorage.setItem('bfire:session', JSON.stringify(options.session))
  localStorage.setItem('bfire:onboarding', JSON.stringify({ complete: true, pubkey: options.session.pubkey, completedAt: 1 }))
  localStorage.setItem('bfire:listings', JSON.stringify([options.listing]))
  localStorage.setItem('bfire:trades', JSON.stringify(options.trades ?? []))
}

function AppRoutes({ path }: { path: string }) {
  return (
    <AppStateProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/" element={<MarketPage />} />
          <Route path="/listings" element={<MarketPage />} />
          <Route path="/l/:pubkey/:dTag" element={<ItemPage />} />
        </Routes>
      </MemoryRouter>
    </AppStateProvider>
  )
}

function StartOffer({ listing }: { listing: Listing }) {
  const { startTrade, trades } = useAppState()
  return (
    <>
      <p data-testid="open-trades">{trades.map((item) => `${item.id}:${item.trade.stage}`).join(',')}</p>
      <button
        type="button"
        onClick={() => {
          void startTrade(listing)
            .then((stored) => {
              document.body.setAttribute('data-started-trade', stored.id)
            })
            .catch((error: unknown) => {
              document.body.setAttribute('data-started-trade', error instanceof Error ? error.message : 'failed')
            })
        }}
      >
        Start offer
      </button>
    </>
  )
}

beforeEach(() => {
  localStorage.clear()
  fetchListings.mockReset()
  publishEvent.mockClear()
  fetchListingByShareId.mockReset()
  fetchListings.mockImplementation(async () => [])
  fetchListingByShareId.mockImplementation(async () => null)
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  document.body.removeAttribute('data-started-trade')
})

describe('package 5 dual-tagged listings on v0.2 screens', () => {
  it('turns the v03Trades switch on and off from storage', async () => {
    const { setV03TradesEnabled, v03TradesEnabled } = await import('../../src/lib/v03Trades')
    expect(v03TradesEnabled()).toBe(false)
    setV03TradesEnabled(true)
    expect(v03TradesEnabled()).toBe(true)
    setV03TradesEnabled(false)
    expect(v03TradesEnabled()).toBe(false)
  })

  it('shows a dual-tagged listing on Market', async () => {
    const listing = dualListing(true)
    fetchListings.mockImplementation(async () => [listing.event])
    seedState({ session: localSession(), listing })
    render(<AppRoutes path="/listings" />)
    expect(await screen.findByText(LISTING_TITLE)).toBeTruthy()
    expect(screen.getByText('More available')).toBeTruthy()
  })

  it('lets a buyer open the dual-tagged listing and make a v0.2 offer', async () => {
    const listing = dualListing(false)
    const buyerSecret = generateSecretKey()
    const buyer = localSession(buyerSecret, getPublicKey(buyerSecret))
    fetchListingByShareId.mockImplementation(async () => listing)
    seedState({ session: buyer, listing })
    render(
      <AppStateProvider>
        <MemoryRouter initialEntries={[listingSharePath(listing)]}>
          <Routes>
            <Route path="/l/:pubkey/:dTag" element={<ItemPage />} />
          </Routes>
        </MemoryRouter>
        <StartOffer listing={listing} />
      </AppStateProvider>,
    )
    expect(await screen.findByText(LISTING_TITLE)).toBeTruthy()
    expect(await screen.findByRole('button', { name: 'Make an offer' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Start offer' }))
    await waitFor(() => expect(document.body.getAttribute('data-started-trade')).toMatch(/^trade_/))
  })

  it('keeps the live restock checkbox on a dual-tagged multi-unit listing', async () => {
    const listing = dualListing(true)
    const buyerSecret = generateSecretKey()
    const buyer = localSession(buyerSecret, getPublicKey(buyerSecret))
    fetchListingByShareId.mockImplementation(async () => listing)
    seedState({
      session: buyer,
      listing,
      trades: [offeredTrade(listing, 'trade_first_buyer')],
    })
    render(
      <AppStateProvider>
        <MemoryRouter initialEntries={[listingSharePath(listing)]}>
          <Routes>
            <Route path="/l/:pubkey/:dTag" element={<ItemPage />} />
          </Routes>
        </MemoryRouter>
        <StartOffer listing={listing} />
      </AppStateProvider>,
    )
    expect(await screen.findByText('More available')).toBeTruthy()
    expect(await screen.findByRole('button', { name: 'Make an offer' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Start offer' }))
    await waitFor(() => expect(document.body.getAttribute('data-started-trade')).toMatch(/^trade_/))
    const secondId = document.body.getAttribute('data-started-trade')
    expect(secondId).not.toBe('trade_first_buyer')
    await waitFor(() => {
      const open = screen.getByTestId('open-trades').textContent ?? ''
      expect(open).toContain('trade_first_buyer:')
      expect(open).toContain(`${secondId}:idle`)
    })
  })

  it('lets the seller use the restock checkbox on a dual-tagged listing', async () => {
    const listing = dualListing(true)
    seedState({ session: localSession(), listing })
    render(<AppRoutes path={listingSharePath(listing)} />)
    const box = await screen.findByLabelText("I have more of this item; don't remove this listing")
    expect(box).toHaveProperty('checked', true)
    await userEvent.click(box)
    await waitFor(() => {
      const restockEvents = publishEvent.mock.calls
        .map((call) => call[0] as NostrEvent)
        .filter((event) => event.kind === 30402)
      expect(restockEvents.some((event) => !event.tags.some((tag) => tag[0] === 'restock'))).toBe(true)
      expect(restockEvents.some((event) => event.tags.some((tag) => tag[0] === 'bf' && tag[1] === '0.3'))).toBe(true)
    })
  })

  it('keeps a restock dual-tagged listing on Market after a trade locks', async () => {
    const listing = dualListing(true)
    fetchListings.mockImplementation(async () => [listing.event])
    seedState({
      session: localSession(),
      listing,
      trades: [liveTrade(listing, 'locked', 'trade_locked_dual')],
    })
    render(<AppRoutes path="/listings" />)
    expect(await screen.findByText(LISTING_TITLE)).toBeTruthy()
    expect(screen.getByText('More available')).toBeTruthy()
  })

  it('relists from the item screen without dropping an open v0.2 trade', async () => {
    const listing = dualListing(true)
    const open = offeredTrade(listing, 'trade_open_relist')
    seedState({ session: localSession(), listing, trades: [open] })
    render(<AppRoutes path={listingSharePath(listing)} />)
    expect(await screen.findByRole('heading', { level: 1, name: LISTING_TITLE })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'List again for 7 days' }))
    await waitFor(() => {
      const published = publishEvent.mock.calls.map((call) => call[0] as NostrEvent).filter((event) => event.kind === 30402)
      expect(published.length).toBeGreaterThan(0)
      const latest = published[published.length - 1]!
      expect(latest.tags.some((tag) => tag[0] === 'bf' && tag[1] === '0.3')).toBe(true)
      expect(Number(latest.tags.find((tag) => tag[0] === 'expiration')?.[1])).toBeGreaterThan(listing.expiration)
    })
    const stored = JSON.parse(localStorage.getItem('bfire:trades') ?? '[]') as StoredTrade[]
    expect(stored.some((item) => item.id === 'trade_open_relist')).toBe(true)
    expect(stored.find((item) => item.id === 'trade_open_relist')?.trade.listing.event.id).toBe(listing.event.id)
  })
})
