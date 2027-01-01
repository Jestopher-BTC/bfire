/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import type { Event as NostrEvent } from 'nostr-tools'
import { bytesToHex } from '../src/lib/bytes'
import { npubFromPubkey } from '../src/nostr/keys'
import { buildListingEvent, listingFromEvent } from '../src/protocol/listing'
import { sampleListings } from '../src/sandbox/samples'
import { AppStateProvider } from '../src/state/AppState'
import { TradePage } from '../src/pages/Trade'
import { TradesPage } from '../src/pages/Trades'
import { ItemPage } from '../src/pages/Item'
import { readHiddenTradeIds } from '../src/lib/storage'
import type { Listing, Session, StoredTrade, TradeStage } from '../src/types'

const fetchListings = vi.fn(async () => [] as NostrEvent[])

vi.mock('../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/relays')>()
  return {
    ...actual,
    fetchListings: (...args: unknown[]) => fetchListings(...args),
    publishEvent: async (event: NostrEvent) => ({ ok: ['wss://relay.example'], failed: [], reasons: {}, event }),
    fetchListingByShareId: async () => null,
    queryEvents: async () => [],
    onRelayReconnect: () => () => {},
  }
})

const listing = sampleListings()[0]
const sellerSecret = generateSecretKey()
const sellerPubkey = getPublicKey(sellerSecret)
const buyerPubkey = getPublicKey(generateSecretKey())

function signedListing(): Listing {
  const event = buildListingEvent(
    {
      d: 'escrow-camera',
      title: 'Escrow film camera',
      summary: 'Escrow film camera',
      description: 'A camera',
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
    bytesToHex(sellerSecret),
  )
  const parsed = listingFromEvent(event, false)
  if (!parsed) throw new Error('signed listing failed to parse')
  return parsed
}

function sellerSession(): Session {
  return {
    method: 'nip07',
    pubkey: sellerPubkey,
    npub: npubFromPubkey(sellerPubkey),
    lud16: 'seller@strike.me',
    arkSecretHex: bytesToHex(generateSecretKey()),
    arkPubkey: getPublicKey(generateSecretKey()),
  }
}

function tradeAt(id: string, title: string, stage: TradeStage): StoredTrade {
  const listingItem = { ...signedListing(), title }
  return {
    id,
    demo: false,
    userRole: 'seller',
    trade: {
      tradeId: id,
      listing: listingItem,
      stage,
      sandbox: false,
      buyerLud16: 'buyer@wallet.com',
      sellerLud16: 'seller@strike.me',
      buyerArkPk: '',
      sellerArkPk: '',
      buyerBoarded: false,
      sellerBoarded: false,
      flakeDeadline: null,
      timeoutAt: null,
      handoffMode: 'meetup',
      handoffDetails: '',
      deliveryMode: 'ship',
      deliveryDetails: '',
      deliveryReady: false,
      partialDelta: 0,
      escrow: null,
      payoff: {
        priceSats: listingItem.priceSats,
        bondRatio: 1,
        sellerBond: listingItem.priceSats,
        buyerBond: listingItem.priceSats,
        buyerLock: listingItem.priceSats * 2,
        totalLocked: listingItem.priceSats * 3,
        happy: { seller: listingItem.priceSats * 2, buyer: listingItem.priceSats },
        cancel: { seller: listingItem.priceSats, buyer: listingItem.priceSats * 2 },
        forfeit: { donation: listingItem.priceSats * 3, seller: 0, buyer: 0 },
      },
      handshake: [],
      log: [],
      invoices: {},
      payouts: stage === 'closed' ? { buyer: 'buyer@wallet.com', seller: 'seller@strike.me' } : {},
      clock: 0,
      shipped: stage === 'closed',
      detailsReady: stage === 'closed',
    },
    actors: {
      buyerSecret: '',
      sellerSecret: '',
      buyerPubkey,
      sellerPubkey: listingItem.pubkey,
      buyerArkSecret: '',
      sellerArkSecret: '',
      buyerArkPk: '',
      sellerArkPk: '',
    },
  }
}

function seed(trades: StoredTrade[]) {
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(false))
  localStorage.setItem('bfire:session', JSON.stringify(sellerSession()))
  localStorage.setItem('bfire:listings', JSON.stringify([signedListing()]))
  localStorage.setItem('bfire:trades', JSON.stringify(trades))
}

function AppRoutes({ path }: { path: string }) {
  return (
    <AppStateProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/trades" element={<TradesPage />} />
          <Route path="/trades/:id" element={<TradePage />} />
          <Route path="/item/:id" element={<ItemPage />} />
        </Routes>
      </MemoryRouter>
    </AppStateProvider>
  )
}

async function expandCompleted(user: ReturnType<typeof userEvent.setup>) {
  const details = document.querySelector('[data-completed-trades]') as HTMLDetailsElement | null
  if (details && !details.open) await user.click(details.querySelector('summary') as HTMLElement)
}

function finishedSection(): HTMLElement {
  return document.querySelector('[data-completed-trades]') as HTMLElement
}

beforeEach(() => {
  localStorage.clear()
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [])
  void listing
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('hiding finished trades on /trades', () => {
  it('also hides hidden finished trades from Buyer trades on the listing page', () => {
    const failed = tradeAt('trade_failed', 'Failed lamp', 'canceled')
    const done = tradeAt('trade_done', 'Settled camera', 'closed')
    seed([done, failed])
    localStorage.setItem('bfire:hiddenTrades', JSON.stringify(['trade_failed']))
    render(<AppRoutes path={`/item/${encodeURIComponent(signedListing().id)}`} />)
    const section = screen.getByRole('heading', { name: 'Offers' }).closest('section') as HTMLElement
    expect(within(section).getByText('Settled camera')).toBeTruthy()
    expect(within(section).queryByText('Failed lamp')).toBeNull()
  })

  it('hides one finished trade, persists it, and keeps it hidden after reload and a Nostr-style trades rewrite', async () => {
    const user = userEvent.setup()
    seed([
      tradeAt('trade_done', 'Settled camera', 'closed'),
      tradeAt('trade_failed', 'Failed lamp', 'canceled'),
      tradeAt('trade_open', 'Open radio', 'offered'),
    ])
    const view = render(<AppRoutes path="/trades" />)

    // Open trades never get a Hide control.
    expect(screen.queryByRole('button', { name: 'Hide Open radio' })).toBeNull()
    expect(screen.getByText(/Open radio/)).toBeTruthy()
    expect(screen.queryByText('Failed lamp')).toBeNull()

    await expandCompleted(user)
    await user.click(screen.getByRole('button', { name: 'Hide Failed lamp' }))
    expect(screen.queryByText('Failed lamp')).toBeNull()
    expect(screen.getByText('Settled camera')).toBeTruthy()
    expect(readHiddenTradeIds()).toEqual(['trade_failed'])
    expect(JSON.parse(localStorage.getItem('bfire:hiddenTrades') ?? '[]')).toEqual(['trade_failed'])

    // Simulate Nostr sync rewriting the trades list, then a reload.
    const stored = JSON.parse(localStorage.getItem('bfire:trades') ?? '[]') as StoredTrade[]
    localStorage.setItem('bfire:trades', JSON.stringify([...stored].reverse()))
    view.unmount()
    render(<AppRoutes path="/trades" />)
    expect(screen.queryByText('Failed lamp')).toBeNull()
    await expandCompleted(user)
    expect(screen.getByText('Settled camera')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Show hidden (1)' })).toBeTruthy()
  })

  it('keeps a hidden trade reachable by its direct /trades/:id URL', () => {
    seed([tradeAt('trade_failed', 'Failed lamp', 'canceled')])
    localStorage.setItem('bfire:hiddenTrades', JSON.stringify(['trade_failed']))
    render(<AppRoutes path="/trades/trade_failed" />)
    expect(screen.queryByText('Trade not found')).toBeNull()
    expect(screen.getAllByText(/Failed lamp/).length).toBeGreaterThan(0)
  })

  it('Clear failed hides failed trades and keeps settled trades visible', async () => {
    const user = userEvent.setup()
    seed([
      tradeAt('trade_done', 'Settled camera', 'closed'),
      tradeAt('trade_split', 'Split guitar', 'partial'),
      tradeAt('trade_canceled', 'Canceled lamp', 'canceled'),
      tradeAt('trade_declined', 'Declined radio', 'declined'),
      tradeAt('trade_withdrawn', 'Withdrawn bike', 'withdrawn'),
      tradeAt('trade_swept', 'Ended clock', 'flake_swept'),
    ])
    render(<AppRoutes path="/trades" />)
    await expandCompleted(user)
    await user.click(screen.getByRole('button', { name: 'Clear failed' }))

    const finished = finishedSection()
    expect(within(finished).getByText('Settled camera')).toBeTruthy()
    expect(within(finished).getByText('Split guitar')).toBeTruthy()
    for (const title of ['Canceled lamp', 'Declined radio', 'Withdrawn bike', 'Ended clock']) {
      expect(screen.queryByText(title)).toBeNull()
    }
    expect(readHiddenTradeIds().sort()).toEqual(['trade_canceled', 'trade_declined', 'trade_swept', 'trade_withdrawn'])
    expect(screen.queryByRole('button', { name: 'Clear failed' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Show hidden (4)' })).toBeTruthy()
  })

  it('does not offer Clear failed when every visible finished trade completed', async () => {
    const user = userEvent.setup()
    seed([tradeAt('trade_done', 'Settled camera', 'closed')])
    render(<AppRoutes path="/trades" />)
    await expandCompleted(user)
    expect(screen.queryByRole('button', { name: 'Clear failed' })).toBeNull()
  })

  it('Show hidden restores hidden trades', async () => {
    const user = userEvent.setup()
    seed([tradeAt('trade_done', 'Settled camera', 'closed'), tradeAt('trade_failed', 'Failed lamp', 'canceled')])
    localStorage.setItem('bfire:hiddenTrades', JSON.stringify(['trade_failed', 'trade_done']))
    render(<AppRoutes path="/trades" />)
    expect(document.querySelector('[data-completed-trades]')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Show hidden (2)' }))
    await expandCompleted(user)
    expect(screen.getByText('Failed lamp')).toBeTruthy()
    expect(screen.getByText('Settled camera')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Show hidden/ })).toBeNull()
    expect(readHiddenTradeIds()).toEqual([])
  })
})
