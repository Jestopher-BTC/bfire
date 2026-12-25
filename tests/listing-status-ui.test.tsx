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
import { buildListingEvent, listingFromEvent } from '../src/protocol/listing'
import { AppStateProvider, useAppState } from '../src/state/AppState'
import { MarketPage } from '../src/pages/Market'
import { ItemPage } from '../src/pages/Item'
import { TradePage } from '../src/pages/Trade'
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

const sellerSecret = generateSecretKey()
const sellerSecretHex = bytesToHex(sellerSecret)
const sellerPubkey = getPublicKey(sellerSecret)
const buyerPubkey = getPublicKey(generateSecretKey())
const LISTING_TITLE = 'Escrow film camera'

function signedListing(): Listing {
  const event = buildListingEvent(
    {
      d: 'escrow-camera',
      title: LISTING_TITLE,
      summary: LISTING_TITLE,
      description: 'A camera that should leave the market during escrow',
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

function localSession(): Session {
  return {
    method: 'local',
    pubkey: sellerPubkey,
    npub: npubFromPubkey(sellerPubkey),
    secretHex: sellerSecretHex,
    lud16: 'seller@strike.me',
    arkSecretHex: bytesToHex(generateSecretKey()),
    arkPubkey: getPublicKey(generateSecretKey()),
  }
}

function nip07Session(): Session {
  return {
    method: 'nip07',
    pubkey: sellerPubkey,
    npub: npubFromPubkey(sellerPubkey),
    lud16: 'seller@strike.me',
    arkSecretHex: bytesToHex(generateSecretKey()),
    arkPubkey: getPublicKey(generateSecretKey()),
  }
}

function liveTrade(listing: Listing, stage: StoredTrade['trade']['stage'], id = 'trade_escrow'): StoredTrade {
  return {
    id,
    demo: false,
    userRole: 'seller',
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
    },
    actors: {
      buyerSecret: '',
      sellerSecret: '',
      buyerPubkey,
      sellerPubkey: listing.pubkey,
      buyerArkSecret: '',
      sellerArkSecret: '',
      buyerArkPk: '',
      sellerArkPk: '',
    },
  }
}

function seedState(options: {
  session: Session
  listing: Listing
  trade?: StoredTrade
}) {
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(false))
  localStorage.setItem('bfire:session', JSON.stringify(options.session))
  localStorage.setItem('bfire:listings', JSON.stringify([options.listing]))
  localStorage.setItem('bfire:trades', JSON.stringify(options.trade ? [options.trade] : []))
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
          <Route path="/item/:id" element={<ItemPage />} />
          <Route path="/trades/:id" element={<TradePage />} />
        </Routes>
      </MemoryRouter>
    </AppStateProvider>
  )
}

function TransitionHarness({ listing }: { listing: Listing }) {
  const { trades, upsertTrade } = useAppState()
  const stored = trades[0]
  return (
    <div>
      <button
        type="button"
        onClick={() => {
          if (!stored) return
          upsertTrade({ ...stored, trade: { ...stored.trade, listing, stage: 'closed' } })
        }}
      >
        Complete trade
      </button>
      <button
        type="button"
        onClick={() => {
          if (!stored) return
          upsertTrade({ ...stored, trade: { ...stored.trade, listing, stage: 'canceled' } })
        }}
      >
        Cancel trade
      </button>
      <MarketPage />
    </div>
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
})

describe('local-key seller listing lifecycle', () => {
  it('hides the listing as pending when a live trade locks, then marks it sold when the trade closes', async () => {
    const listing = signedListing()
    fetchListings.mockImplementation(async () => [listing.event])
    seedState({ session: localSession(), listing, trade: liveTrade(listing, 'locked') })

    render(
      <AppStateProvider>
        <MemoryRouter>
          <TransitionHarness listing={listing} />
        </MemoryRouter>
      </AppStateProvider>,
    )

    await waitFor(() => {
      expect(publishedStatuses()).toContain('pending')
    })
    await waitFor(() => {
      expect(screen.queryAllByText(LISTING_TITLE)).toHaveLength(0)
    })

    await userEvent.click(screen.getByRole('button', { name: 'Complete trade' }))
    await waitFor(() => {
      expect(publishedStatuses()).toContain('sold')
    })
    expect(screen.queryAllByText(LISTING_TITLE)).toHaveLength(0)
    const soldEvent = publishEvent.mock.calls
      .map((call) => call[0] as NostrEvent)
      .find((event) => event.tags.some((tag) => tag[0] === 'status' && tag[1] === 'sold'))
    expect(soldEvent?.tags.find((tag) => tag[0] === 'd')?.[1]).toBe('escrow-camera')
  })

  it('relists the item as active when a bonded trade is canceled', async () => {
    const listing = signedListing()
    fetchListings.mockImplementation(async () => [listing.event])
    seedState({ session: localSession(), listing, trade: liveTrade(listing, 'locked') })

    render(
      <AppStateProvider>
        <MemoryRouter>
          <TransitionHarness listing={listing} />
        </MemoryRouter>
      </AppStateProvider>,
    )

    await waitFor(() => {
      expect(publishedStatuses()).toContain('pending')
    })
    await waitFor(() => {
      expect(screen.queryAllByText(LISTING_TITLE)).toHaveLength(0)
    })

    await userEvent.click(screen.getByRole('button', { name: 'Cancel trade' }))
    await waitFor(() => {
      expect(publishedStatuses()).toContain('active')
    })
    await waitFor(() => {
      expect(screen.getAllByText(LISTING_TITLE).length).toBeGreaterThan(0)
    })
  })

  it('lets the seller manually mark their own listing as sold', async () => {
    const listing = signedListing()
    seedState({ session: localSession(), listing })

    render(<AppRoutes path={`/item/${encodeURIComponent(listing.naddr)}`} />)

    await screen.findByRole('button', { name: 'Mark as sold / Remove listing' })
    await userEvent.click(screen.getByRole('button', { name: 'Mark as sold / Remove listing' }))
    await waitFor(() => {
      expect(publishedStatuses()).toContain('sold')
    })
    expect(await screen.findByText('This listing is marked sold and is off the market.')).toBeTruthy()
  })
})

describe('external-signer seller listing lifecycle', () => {
  it('does not prompt the signer on lock or close, and shows the one-tap status buttons', async () => {
    const listing = signedListing()
    const signEvent = vi.fn(async () => listing.event)
    window.nostr = {
      getPublicKey: async () => sellerPubkey,
      signEvent,
    }
    seedState({ session: nip07Session(), listing, trade: liveTrade(listing, 'locked') })

    const locked = render(<AppRoutes path="/trades/trade_escrow" />)
    await screen.findByRole('button', { name: 'Hide listing on relays' })
    expect(signEvent).not.toHaveBeenCalled()
    locked.unmount()

    seedState({ session: nip07Session(), listing, trade: liveTrade(listing, 'closed') })
    const closed = render(<AppRoutes path="/trades/trade_escrow" />)
    await screen.findByRole('button', { name: 'Mark listing sold on relays' })
    expect(signEvent).not.toHaveBeenCalled()
    closed.unmount()

    const pendingEvent = {
      ...listing.event,
      created_at: listing.event.created_at + 1,
      tags: listing.event.tags.map((tag) => (tag[0] === 'status' ? ['status', 'pending'] : tag)),
    }
    const pendingListing = listingFromEvent(pendingEvent, false)
    if (!pendingListing) throw new Error('pending listing failed to parse')
    seedState({
      session: nip07Session(),
      listing: pendingListing,
      trade: liveTrade(pendingListing, 'canceled'),
    })
    render(<AppRoutes path="/trades/trade_escrow" />)
    await screen.findByRole('button', { name: 'Relist on relays' })
    expect(signEvent).not.toHaveBeenCalled()
  })
})
