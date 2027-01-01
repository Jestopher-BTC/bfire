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
import { AppStateProvider } from '../src/state/AppState'
import { TradesPage } from '../src/pages/Trades'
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

function tradeAt(id: string, title: string, stage: TradeStage, at: number): StoredTrade {
  const listingItem = { ...signedListing(), title }
  return {
    id,
    demo: false,
    userRole: 'seller',
    updatedAt: at,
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
      handshake: [{ type: 'trade.offer', createdAt: at } as StoredTrade['trade']['handshake'][number]],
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

function renderTrades() {
  return render(
    <AppStateProvider>
      <MemoryRouter initialEntries={['/trades']}>
        <Routes>
          <Route path="/trades" element={<TradesPage />} />
        </Routes>
      </MemoryRouter>
    </AppStateProvider>,
  )
}

function activeText(): string {
  return document.querySelector('[data-active-trades]')?.textContent ?? ''
}

beforeEach(() => {
  localStorage.clear()
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [])
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('v0.2 trades list order', () => {
  it('lists active trades newest first, including one that needs the seller', () => {
    seed([
      tradeAt('trade_old', 'Older offered radio', 'offered', 10),
      tradeAt('trade_new', 'Newer offered lamp', 'offered', 40),
      tradeAt('trade_mid', 'Middle offered bike', 'accepted', 20),
    ])
    renderTrades()
    const titles = activeText()
    expect(titles.indexOf('Newer offered lamp')).toBeLessThan(titles.indexOf('Middle offered bike'))
    expect(titles.indexOf('Middle offered bike')).toBeLessThan(titles.indexOf('Older offered radio'))
    expect(activeText()).toContain('Newer offered lamp')
  })

  it('hides finished trades in Completed trades until expanded', async () => {
    const user = userEvent.setup()
    seed([
      tradeAt('trade_open', 'Open radio', 'offered', 30),
      tradeAt('trade_done_old', 'Older settled camera', 'closed', 10),
      tradeAt('trade_done_new', 'Newer settled guitar', 'closed', 20),
    ])
    renderTrades()
    expect(activeText()).toContain('Open radio')
    const completedSummary = document.querySelector('[data-completed-trades] > summary') as HTMLElement
    expect(completedSummary.textContent).toMatch(/Completed trades/)
    expect(completedSummary.querySelector('.disclosure-count')?.textContent).toBe('2')
    expect(screen.queryByText('Newer settled guitar')).toBeNull()
    await user.click(completedSummary)
    const completed = document.querySelector('[data-completed-trades]') as HTMLElement
    const text = completed.textContent ?? ''
    expect(text.indexOf('Newer settled guitar')).toBeLessThan(text.indexOf('Older settled camera'))
  })

  it('shows No active trades above Completed when every trade is finished', () => {
    seed([tradeAt('trade_done', 'Settled camera', 'closed', 9)])
    renderTrades()
    expect(screen.getByText('No active trades')).toBeTruthy()
    expect((document.querySelector('[data-completed-trades] .disclosure-count') as HTMLElement).textContent).toBe('1')
    expect(screen.queryByText('Settled camera')).toBeNull()
    expect(screen.queryByText('No trades yet')).toBeNull()
  })
})
