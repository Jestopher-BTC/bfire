/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import type { Event as NostrEvent } from 'nostr-tools'
import { bytesToHex } from '../src/lib/bytes'
import { npubFromPubkey } from '../src/nostr/keys'
import { buildListingEvent, listingFromEvent } from '../src/protocol/listing'
import { applyLocalAction, applyVerifiedEvent, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { sampleListings } from '../src/sandbox/samples'
import { AppStateProvider } from '../src/state/AppState'
import { TradeStepper } from '../src/components/TradeStepper'
import { MarketPage } from '../src/pages/Market'
import { TradePage } from '../src/pages/Trade'
import { TradesPage } from '../src/pages/Trades'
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

const listing = sampleListings()[0]
const sellerSecret = generateSecretKey()
const sellerSecretHex = bytesToHex(sellerSecret)
const sellerPubkey = getPublicKey(sellerSecret)
const buyerSecret = generateSecretKey()
const buyerPubkey = getPublicKey(buyerSecret)
const LISTING_TITLE = 'Escrow film camera'

function practiceTrade(): StoredTrade {
  const buyer = generateSecretKey()
  const seller = generateSecretKey()
  return createOfferTrade({
    listing: { ...listing, tradePubkey: getPublicKey(seller) },
    tradeId: 'trade_delivery_history',
    session: null,
    demo: true,
    userRole: 'buyer',
    actors: {
      buyerSecret: bytesToHex(buyer),
      sellerSecret: bytesToHex(seller),
      buyerPubkey: getPublicKey(buyer),
      sellerPubkey: listing.pubkey,
      buyerArkSecret: bytesToHex(generateSecretKey()),
      sellerArkSecret: bytesToHex(generateSecretKey()),
      buyerArkPk: getPublicKey(generateSecretKey()),
      sellerArkPk: getPublicKey(generateSecretKey()),
      buyerTradePubkey: getPublicKey(buyer),
      sellerTradePubkey: getPublicKey(seller),
      buyerTradeSecret: bytesToHex(buyer),
      sellerTradeSecret: bytesToHex(seller),
    },
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@wallet.com',
  })
}

function lockTrade(stored: StoredTrade): StoredTrade {
  let next = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
  next = applyLocalAction(next, null, 'seller', 'trade.accept', { sellerArkPk: next.actors.sellerArkPk }).stored
  next = applyLocalAction(next, null, 'buyer', 'trade.fund_psbt', { role: 'buyer', sats: next.trade.payoff.buyerLock }).stored
  next = applyLocalAction(next, null, 'seller', 'trade.fund_psbt', { role: 'seller', sats: next.trade.payoff.sellerBond }).stored
  const timeoutAt = (next.trade.acceptedAt ?? 1) + next.trade.listing.timeoutSec
  return applyLocalAction(next, null, 'seller', 'trade.fund_finalize', { timeoutAt }).stored
}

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
  const parsed = listingFromEvent(event, false)
  if (!parsed) throw new Error('signed listing failed to parse')
  return parsed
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

function buyerSession(): Session {
  return {
    method: 'local',
    pubkey: buyerPubkey,
    npub: npubFromPubkey(buyerPubkey),
    secretHex: bytesToHex(buyerSecret),
    lud16: 'buyer@wallet.com',
    arkSecretHex: bytesToHex(generateSecretKey()),
    arkPubkey: getPublicKey(generateSecretKey()),
  }
}

function liveTrade(
  listingItem: Listing,
  stage: StoredTrade['trade']['stage'],
  role: StoredTrade['userRole'] = 'seller',
  id = 'trade_escrow',
): StoredTrade {
  return {
    id,
    demo: false,
    userRole: role,
    trade: {
      tradeId: id,
      listing: listingItem,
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
      deliveryMode: 'ship',
      deliveryDetails: '14 Market Street',
      deliveryReady: true,
      deliveryHistory: [
        {
          id: 'rumor_original',
          mode: 'ship',
          details: '12 Market Street',
          createdAt: 1_700_000_000,
          seq: 4,
        },
        {
          id: 'rumor_updated',
          mode: 'ship',
          details: '14 Market Street',
          createdAt: 1_700_000_100,
          seq: 5,
        },
      ],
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
      shipped: stage === 'handoff' || stage === 'closed',
      detailsReady: stage === 'handoff' || stage === 'closed',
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

function seedState(options: { session: Session; listing: Listing; trade?: StoredTrade }) {
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(false))
  localStorage.setItem('bfire:session', JSON.stringify(options.session))
  localStorage.setItem('bfire:listings', JSON.stringify([options.listing]))
  localStorage.setItem('bfire:trades', JSON.stringify(options.trade ? [options.trade] : []))
}

function AppRoutes({ path }: { path: string }) {
  return (
    <AppStateProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/" element={<MarketPage />} />
          <Route path="/trades" element={<TradesPage />} />
          <Route path="/trades/:id" element={<TradePage />} />
        </Routes>
      </MemoryRouter>
    </AppStateProvider>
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

describe('immutable delivery history', () => {
  it('keeps every delivery_info revision in order and deduplicates by rumor id', () => {
    let stored = lockTrade(practiceTrade())
    stored = applyLocalAction(stored, null, 'buyer', 'trade.delivery_info', {
      mode: 'ship',
      details: '12 Market Street, leave with concierge',
    }).stored
    stored = applyLocalAction(stored, null, 'buyer', 'trade.delivery_info', {
      mode: 'meetup',
      details: 'Saturday noon at the cafe',
    }).stored
    stored = applyLocalAction(stored, null, 'buyer', 'trade.delivery_info', {
      mode: 'ship',
      details: '14 Market Street, ring twice',
    }).stored

    expect(stored.trade.deliveryMode).toBe('ship')
    expect(stored.trade.deliveryDetails).toBe('14 Market Street, ring twice')
    expect(stored.trade.deliveryHistory?.map((item) => item.details)).toEqual([
      '12 Market Street, leave with concierge',
      'Saturday noon at the cafe',
      '14 Market Street, ring twice',
    ])
    expect(stored.trade.deliveryHistory?.map((item) => item.mode)).toEqual(['ship', 'meetup', 'ship'])

    const replay = stored.events!.at(-1)!
    const duplicate = applyVerifiedEvent(stored, {
      rumorId: replay.rumorId,
      authorTradePubkey: replay.authorTradePubkey,
      createdAt: replay.createdAt,
      envelope: replay.envelope,
    })
    expect(duplicate.duplicate).toBe(true)
    expect(duplicate.stored.trade.deliveryHistory).toHaveLength(3)
  })

  it('renders the delivery update history to both buyer and seller in step 3', () => {
    let stored = lockTrade(practiceTrade())
    stored = applyLocalAction(stored, null, 'buyer', 'trade.delivery_info', {
      mode: 'ship',
      details: '12 Market Street, leave with concierge',
    }).stored
    stored = applyLocalAction(stored, null, 'buyer', 'trade.delivery_info', {
      mode: 'ship',
      details: '14 Market Street, ring twice',
    }).stored

    const buyer = render(
      <MemoryRouter>
        <TradeStepper trade={stored.trade} role="buyer" actions={{}} />
      </MemoryRouter>,
    )
    expect(screen.getByLabelText('Delivery update history')).toBeTruthy()
    expect(screen.getAllByText('12 Market Street, leave with concierge').length).toBeGreaterThan(0)
    expect(screen.getAllByText('14 Market Street, ring twice').length).toBeGreaterThan(0)
    expect(screen.getByText(/Original/)).toBeTruthy()
    buyer.unmount()

    render(
      <MemoryRouter>
        <TradeStepper trade={stored.trade} role="seller" actions={{}} />
      </MemoryRouter>,
    )
    expect(screen.getByLabelText('Delivery update history')).toBeTruthy()
    expect(screen.getAllByText('12 Market Street, leave with concierge').length).toBeGreaterThan(0)
    expect(screen.getAllByText('14 Market Street, ring twice').length).toBeGreaterThan(0)
  })
})

describe('closed trades and listing takedown', () => {
  it('closes the trade on both sides after trade.release and moves it to Past trades', async () => {
    let buyerStored = lockTrade(practiceTrade())
    buyerStored = applyLocalAction(buyerStored, null, 'buyer', 'trade.delivery_info', {
      mode: 'meetup',
      details: 'Front desk',
    }).stored
    buyerStored = applyLocalAction(buyerStored, null, 'seller', 'trade.fulfill', {
      mode: 'meetup',
      details: 'Front desk',
    }).stored
    const sellerStored = { ...buyerStored, userRole: 'seller' as const }
    const released = applyLocalAction(buyerStored, null, 'buyer', 'trade.release')
    expect(released.stored.trade.stage).toBe('closed')

    const sellerApplied = applyVerifiedEvent(sellerStored, released.event)
    expect(sellerApplied.applied).toBe(true)
    expect(sellerApplied.stored.trade.stage).toBe('closed')

    const listingItem = signedListing()
    seedState({
      session: nip07Session(),
      listing: listingItem,
      trade: liveTrade(listingItem, 'closed', 'seller'),
    })
    render(<AppRoutes path="/trades" />)
    expect(await screen.findByText('No active trades')).toBeTruthy()
    expect((document.querySelector('[data-completed-trades] > summary') as HTMLElement).textContent).toBe('Completed trades (1)')
    expect(screen.queryByText(LISTING_TITLE)).toBeNull()
    await userEvent.setup().click(document.querySelector('[data-completed-trades] > summary') as HTMLElement)
    expect(screen.getByText(LISTING_TITLE)).toBeTruthy()
    expect(screen.getByText('Completed')).toBeTruthy()
    expect(screen.queryByText(/Step \d of 4/)).toBeNull()
  })

  it('shows the seller listing-status banner above chat for an external signer', async () => {
    const listingItem = signedListing()
    window.nostr = {
      getPublicKey: async () => sellerPubkey,
      signEvent: async () => listingItem.event,
    }
    seedState({
      session: nip07Session(),
      listing: listingItem,
      trade: liveTrade(listingItem, 'closed', 'seller'),
    })
    render(<AppRoutes path="/trades/trade_escrow" />)

    const bannerButton = await screen.findByRole('button', { name: 'Mark listing sold on relays' })
    const chat = await screen.findByLabelText('Private trade chat')
    expect(bannerButton.compareDocumentPosition(chat) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getAllByText('Trade complete').length).toBeGreaterThan(0)
    expect(screen.getAllByRole('link', { name: 'Back to Your Trades' }).length).toBeGreaterThan(0)
    expect(screen.getByLabelText('Delivery update history')).toBeTruthy()
  })

  it('hides a still-active listing from Market when the buyer or seller already has a live closed trade', async () => {
    const listingItem = signedListing()
    fetchListings.mockImplementation(async () => [listingItem.event])

    seedState({
      session: buyerSession(),
      listing: listingItem,
      trade: liveTrade(listingItem, 'closed', 'buyer'),
    })
    const buyerMarket = render(<AppRoutes path="/" />)
    await screen.findByRole('heading', { name: 'Market' })
    expect(screen.queryByText(LISTING_TITLE)).toBeNull()
    buyerMarket.unmount()

    seedState({
      session: nip07Session(),
      listing: listingItem,
      trade: liveTrade(listingItem, 'locked', 'seller'),
    })
    render(<AppRoutes path="/" />)
    await screen.findByRole('heading', { name: 'Market' })
    expect(screen.queryByText(LISTING_TITLE)).toBeNull()
  })
})
