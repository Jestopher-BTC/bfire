/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import type { Event as NostrEvent } from 'nostr-tools'
import { bytesToHex } from '../src/lib/bytes'
import { npubFromPubkey } from '../src/nostr/keys'
import { listingSharePath } from '../src/lib/lightning'
import { buildListingEvent, listingFromEvent } from '../src/protocol/listing'
import { applyLocalAction, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { AppStateProvider, useAppState } from '../src/state/AppState'
import { MarketPage } from '../src/pages/Market'
import { ItemPage } from '../src/pages/Item'
import { SellPage } from '../src/pages/Sell'
import type { Listing, Session, StoredTrade } from '../src/types'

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

vi.mock('../src/ark/tradeKeys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/ark/tradeKeys')>()),
  ensureTradeArkKeypair: vi.fn(async () => undefined),
}))

const sellerSecret = generateSecretKey()
const sellerSecretHex = bytesToHex(sellerSecret)
const sellerPubkey = getPublicKey(sellerSecret)
const LISTING_TITLE = 'Restock film camera'

function signedListing(restock = false): Listing {
  const event = buildListingEvent(
    {
      d: 'restock-camera',
      title: LISTING_TITLE,
      summary: LISTING_TITLE,
      description: 'A camera the seller still has more of',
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
      tradePubkey: getPublicKey(generateSecretKey()),
    },
    sellerSecretHex,
  )
  const listing = listingFromEvent(event, false)
  if (!listing) throw new Error('signed listing failed to parse')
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

function liveTrade(listing: Listing, stage: StoredTrade['trade']['stage'], id: string, role: StoredTrade['userRole'] = 'seller'): StoredTrade {
  return {
    id,
    demo: false,
    userRole: role,
    trade: {
      tradeId: id,
      listing,
      stage,
      sandbox: false,
      buyerLud16: 'buyer@wallet.com',
      sellerLud16: 'seller@strike.me',
      buyerArkPk: '',
      sellerArkPk: '',
      buyerBoarded: true,
      sellerBoarded: true,
      flakeDeadline: null,
      timeoutAt: null,
      handoffMode: 'meetup',
      handoffDetails: '',
      partialDelta: 0,
      escrow: null,
      payoff: {
        priceSats: listing.priceSats,
        bondRatio: 1,
        sellerBond: listing.priceSats,
        buyerBond: listing.priceSats,
        buyerLock: listing.priceSats * 2,
        totalLocked: listing.priceSats * 3,
        happy: { seller: listing.priceSats * 2, buyer: listing.priceSats },
        cancel: { seller: listing.priceSats, buyer: listing.priceSats * 2 },
        forfeit: { donation: listing.priceSats * 3, seller: 0, buyer: 0 },
      },
      handshake: [],
      log: [],
      invoices: {},
      payouts: {},
      clock: 0,
      chat: [],
    },
    actors: {
      buyerSecret: '',
      sellerSecret: '',
      buyerPubkey: getPublicKey(generateSecretKey()),
      sellerPubkey: listing.pubkey,
      buyerArkSecret: '',
      sellerArkSecret: '',
      buyerArkPk: '',
      sellerArkPk: '',
    },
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

function seedState(options: { session: Session; listing: Listing; trades?: StoredTrade[] }) {
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(false))
  localStorage.setItem('bfire:session', JSON.stringify(options.session))
  localStorage.setItem('bfire:onboarding', JSON.stringify({ complete: true, pubkey: options.session.pubkey, completedAt: 1 }))
  localStorage.setItem('bfire:listings', JSON.stringify([options.listing]))
  localStorage.setItem('bfire:trades', JSON.stringify(options.trades ?? []))
}

function publishedStatuses(): string[] {
  return publishEvent.mock.calls
    .map((call) => call[0] as NostrEvent)
    .filter((event) => event.kind === 30402)
    .map((event) => event.tags.find((tag) => tag[0] === 'status')?.[1] ?? '')
}

function AppRoutes({ path }: { path: string }) {
  return (
    <AppStateProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/" element={<MarketPage />} />
          <Route path="/listings" element={<MarketPage />} />
          <Route path="/sell" element={<SellPage />} />
          <Route path="/item/:id" element={<ItemPage />} />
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

describe('restock listing UI', () => {
  it('shows the restock checkbox on the create-listing form', async () => {
    render(<AppRoutes path="/sell" />)
    expect(await screen.findByLabelText("I have more of this item; don't remove this listing")).toBeTruthy()
  })

  it('keeps a flagged listing on Market after a trade locks and shows More available', async () => {
    const listing = signedListing(true)
    fetchListings.mockImplementation(async () => [listing.event])
    seedState({
      session: localSession(),
      listing,
      trades: [liveTrade(listing, 'locked', 'trade_locked_one')],
    })
    render(<AppRoutes path="/listings" />)
    expect(await screen.findByText(LISTING_TITLE)).toBeTruthy()
    expect(screen.getByText('More available')).toBeTruthy()
    await waitFor(() => {
      expect(publishedStatuses()).not.toContain('pending')
      expect(publishedStatuses()).not.toContain('sold')
    })
  })

  it('still hides an unflagged listing after a trade locks', async () => {
    const listing = signedListing(false)
    fetchListings.mockImplementation(async () => [listing.event])
    seedState({
      session: localSession(),
      listing,
      trades: [liveTrade(listing, 'locked', 'trade_locked_plain')],
    })
    render(<AppRoutes path="/listings" />)
    await waitFor(() => {
      expect(publishedStatuses()).toContain('pending')
    })
    await waitFor(() => {
      expect(screen.queryAllByText(LISTING_TITLE)).toHaveLength(0)
    })
  })

  it('lets a second buyer open a separate offer on a flagged listing that already has a locked trade', async () => {
    const listing = signedListing(true)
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
    expect(screen.getByTestId('open-trades').textContent).toContain('trade_first_buyer:')
    await userEvent.click(screen.getByRole('button', { name: 'Start offer' }))
    await waitFor(() => expect(document.body.getAttribute('data-started-trade')).toMatch(/^trade_/))
    const secondId = document.body.getAttribute('data-started-trade')
    expect(secondId).toBeTruthy()
    expect(secondId).not.toBe('trade_first_buyer')
    await waitFor(() => {
      const open = screen.getByTestId('open-trades').textContent ?? ''
      expect(open).toContain('trade_first_buyer:')
      expect(open).toContain(`${secondId}:idle`)
    })
    expect(await screen.findByRole('button', { name: 'Make an offer' })).toBeTruthy()
    expect(screen.getByText('More available')).toBeTruthy()
  })

  it('lets the seller uncheck restock and still take the listing off the market by hand', async () => {
    const listing = signedListing(true)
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
    })
    await userEvent.click(screen.getByRole('button', { name: 'Take it off the market' }))
    await waitFor(() => {
      expect(publishedStatuses()).toContain('sold')
    })
  })
})
