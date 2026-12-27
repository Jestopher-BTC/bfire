/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import type { Event as NostrEvent } from 'nostr-tools'
import { bytesToHex } from '../src/lib/bytes'
import { npubFromPubkey } from '../src/nostr/keys'
import { buildListingEvent, listingFromEvent } from '../src/protocol/listing'
import { unsignedReceiptEvent, unsignedReviewEvent } from '../src/protocol/reputation'
import { resetPublishedTradeReceiptsForTests } from '../src/lib/tradeReceiptPublish'
import { AppStateProvider } from '../src/state/AppState'
import { ItemPage } from '../src/pages/Item'
import { SellPage } from '../src/pages/Sell'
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
const queryEvents = vi.fn(async () => [] as NostrEvent[])

vi.mock('../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/relays')>()
  return {
    ...actual,
    fetchListings: (...args: unknown[]) => fetchListings(...args),
    publishEvent: (...args: unknown[]) => publishEvent(...args),
    fetchListingByShareId: (...args: unknown[]) => fetchListingByShareId(...args),
    queryEvents: (...args: unknown[]) => queryEvents(...args),
    onRelayReconnect: (...args: unknown[]) => onRelayReconnect(...args),
  }
})

const sellerSecret = generateSecretKey()
const sellerSecretHex = bytesToHex(sellerSecret)
const sellerPubkey = getPublicKey(sellerSecret)
const buyerSecret = generateSecretKey()
const buyerPubkey = getPublicKey(buyerSecret)
const TERMS = '11'.repeat(32)

function sellerSession(): Session {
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

function signedListing(bondRatio = 1, reputation: 'on' | 'off' = 'on'): Listing {
  const event = buildListingEvent(
    {
      d: 'reputation-camera',
      title: 'Reputation camera',
      summary: 'A camera',
      description: 'A listing used for reputation checks',
      priceSats: 42000,
      geohash: '9q8yy',
      location: 'San Francisco',
      bondRatio,
      timeoutSec: 3600,
      forfeit: 'opensats@npub.cash',
      expirationHours: 24,
      image: '/listings/camera.svg',
      category: 'goods',
      reputationAttached: reputation === 'on',
    },
    sellerSecretHex,
  )
  const listing = listingFromEvent(event, false)
  if (!listing) throw new Error('signed listing failed to parse')
  return listing
}

function receipt(authorSecret: Uint8Array, author: string, counterparty: string, role: 'buyer' | 'seller', tradeId: string) {
  return finalizeEvent(
    unsignedReceiptEvent({
      tradeId,
      termsHash: TERMS,
      authorPubkey: author,
      counterpartyPubkey: counterparty,
      role,
      outcome: 'closed',
      createdAt: 50,
    }),
    authorSecret,
  )
}

function liveTrade(
  listing: Listing,
  stage: StoredTrade['trade']['stage'],
  role: StoredTrade['userRole'] = 'buyer',
  settleArkTxid?: string,
): StoredTrade {
  return {
    id: 'trade_reputation',
    demo: false,
    userRole: role,
    trade: {
      tradeId: 'trade_reputation',
      listing,
      stage,
      settleArkTxid,
      sandbox: false,
      buyerLud16: 'buyer@wallet.com',
      sellerLud16: 'seller@strike.me',
      buyerArkPk: '',
      sellerArkPk: '',
      buyerBoarded: stage !== 'idle' && stage !== 'offered',
      sellerBoarded: stage !== 'idle' && stage !== 'offered',
      flakeDeadline: null,
      timeoutAt: null,
      handoffMode: 'meetup',
      handoffDetails: '',
      partialDelta: 0,
      escrow: null,
      payoff: {
        priceSats: listing.priceSats,
        bondRatio: listing.bondRatio,
        sellerBond: listing.priceSats * listing.bondRatio,
        buyerBond: listing.priceSats * listing.bondRatio,
        buyerLock: listing.priceSats * (1 + listing.bondRatio),
        totalLocked: listing.priceSats * (1 + listing.bondRatio * 2),
        happy: { seller: listing.priceSats * (1 + listing.bondRatio), buyer: listing.priceSats * listing.bondRatio },
        cancel: { seller: listing.priceSats * listing.bondRatio, buyer: listing.priceSats * (1 + listing.bondRatio) },
        forfeit: { donation: listing.priceSats * (1 + listing.bondRatio * 2), seller: 0, buyer: 0 },
      },
      handshake: [],
      log: [],
      invoices: {},
      payouts: {},
      clock: 0,
      termsHash: TERMS,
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

function seed(options: { session?: Session; listing?: Listing; trade?: StoredTrade }) {
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(false))
  if (options.session) localStorage.setItem('bfire:session', JSON.stringify(options.session))
  if (options.listing) localStorage.setItem('bfire:listings', JSON.stringify([options.listing]))
  if (options.trade) localStorage.setItem('bfire:trades', JSON.stringify([options.trade]))
}

beforeEach(() => {
  localStorage.clear()
  resetPublishedTradeReceiptsForTests()
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [])
  queryEvents.mockReset()
  queryEvents.mockImplementation(async () => [])
  publishEvent.mockClear()
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('Sell reputation opt-in', () => {
  it('defaults reputation on for a signed-in seller and locks bond tiers to the verified history', async () => {
    seed({ session: sellerSession() })
    const user = userEvent.setup()
    render(
      <AppStateProvider>
        <MemoryRouter>
          <SellPage />
        </MemoryRouter>
      </AppStateProvider>,
    )

    await user.click(screen.getByText('More options'))

    expect(await screen.findByText('Attach my Nostr reputation to this listing')).toBeTruthy()
    expect((screen.getByLabelText('Attach my Nostr reputation to this listing') as HTMLInputElement).checked).toBe(true)
    expect(screen.getByText('New / Anonymous · 100% bond')).toBeTruthy()
    expect(screen.getByText('Complete 3 more unique verified trades to unlock a 50% bond.')).toBeTruthy()
    expect((screen.getByRole('button', { name: '50% bond' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '25% bond' }) as HTMLButtonElement).disabled).toBe(true)

    await user.click(screen.getByLabelText('Attach my Nostr reputation to this listing'))
    expect(screen.getByText('Anonymous listings use a 100% bond.')).toBeTruthy()
  })
})

describe('Listing detail reputation', () => {
  it('shows the seller badge, unique-trade count, and expandable reviews', async () => {
    const listing = signedListing()
    const peerA = generateSecretKey()
    const peerB = generateSecretKey()
    const peerAPub = getPublicKey(peerA)
    const peerBPub = getPublicKey(peerB)
    const events = [
      receipt(sellerSecret, sellerPubkey, buyerPubkey, 'seller', 'trade_ui'),
      receipt(buyerSecret, buyerPubkey, sellerPubkey, 'buyer', 'trade_ui'),
      receipt(buyerSecret, buyerPubkey, peerAPub, 'buyer', 'trade_peer_a'),
      receipt(peerA, peerAPub, buyerPubkey, 'seller', 'trade_peer_a'),
      receipt(buyerSecret, buyerPubkey, peerBPub, 'buyer', 'trade_peer_b'),
      receipt(peerB, peerBPub, buyerPubkey, 'seller', 'trade_peer_b'),
      finalizeEvent(
        unsignedReviewEvent({
          tradeId: 'trade_ui',
          termsHash: TERMS,
          authorPubkey: buyerPubkey,
          targetPubkey: sellerPubkey,
          rating: 'positive',
          content: 'Easy meetup.',
          createdAt: 80,
        }),
        buyerSecret,
      ),
    ]
    queryEvents.mockImplementation(async (filter: { kinds?: number[] }) => {
      if (filter.kinds?.includes(30404)) return events.filter((event) => event.kind === 30404)
      return events.filter((event) => event.kind === 30403)
    })
    seed({ listing })
    const user = userEvent.setup()
    render(
      <AppStateProvider>
        <MemoryRouter initialEntries={[`/item/${listing.d}`]}>
          <Routes>
            <Route path="/item/:id" element={<ItemPage />} />
          </Routes>
        </MemoryRouter>
      </AppStateProvider>,
    )

    expect(await screen.findByText('Reputation camera')).toBeTruthy()
    expect(await screen.findByText('New / Anonymous · 100% bond')).toBeTruthy()
    expect(await screen.findByText(/1 finished trade ·/)).toBeTruthy()
    await user.click(await screen.findByRole('button', { name: 'Show recent reviews (1)' }))
    expect(screen.getByText('Verified trader')).toBeTruthy()
    expect(screen.getByText('Easy meetup.')).toBeTruthy()
  })

  it('warns the buyer when the listing bond is lower than the verified tier allows', async () => {
    const listing = signedListing(0.5)
    seed({ listing })
    render(
      <AppStateProvider>
        <MemoryRouter initialEntries={[`/item/${listing.d}`]}>
          <Routes>
            <Route path="/item/:id" element={<ItemPage />} />
          </Routes>
        </MemoryRouter>
      </AppStateProvider>,
    )
    expect(await screen.findByText('Reputation camera')).toBeTruthy()
    expect(
      await screen.findByText(/This listing asks for a 50% bond, which is lower than this seller’s verified tier allows/),
    ).toBeTruthy()
  })
})

describe('Trade reputation and receipts', () => {
  it('shows the seller badge on trade steps 1–2', async () => {
    const listing = signedListing()
    seed({ session: buyerSession(), listing, trade: liveTrade(listing, 'offered', 'buyer') })
    const user = userEvent.setup()
    render(
      <AppStateProvider>
        <MemoryRouter initialEntries={['/trades/trade_reputation']}>
          <Routes>
            <Route path="/trades/:id" element={<TradePage />} />
          </Routes>
        </MemoryRouter>
      </AppStateProvider>,
    )
    await user.click(await screen.findByText('Money, safety and history'))
    expect(await screen.findByText('New seller')).toBeTruthy()
  })

  it('lets a completed live trade publish a receipt on tap and does not prompt the signer in the background', async () => {
    const listing = signedListing()
    const signEvent = vi.fn(async (event: { kind: number; created_at: number; tags: string[][]; content: string }) =>
      finalizeEvent(event, buyerSecret),
    )
    window.nostr = {
      getPublicKey: async () => buyerPubkey,
      signEvent,
    }
    seed({
      session: {
        method: 'nip07',
        pubkey: buyerPubkey,
        npub: npubFromPubkey(buyerPubkey),
        lud16: 'buyer@wallet.com',
        arkSecretHex: bytesToHex(generateSecretKey()),
        arkPubkey: getPublicKey(generateSecretKey()),
      },
      listing,
      trade: liveTrade(listing, 'closed', 'buyer', 'ab'.repeat(32)),
    })
    const user = userEvent.setup()
    render(
      <AppStateProvider>
        <MemoryRouter initialEntries={['/trades/trade_reputation']}>
          <Routes>
            <Route path="/trades/:id" element={<TradePage />} />
          </Routes>
        </MemoryRouter>
      </AppStateProvider>,
    )

    expect(await screen.findByText('Publish a trade receipt')).toBeTruthy()
    expect(signEvent).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Publish trade receipt' }))
    await waitFor(() => {
      expect(signEvent).toHaveBeenCalled()
    })
    expect(signEvent.mock.calls[0]?.[0]?.kind).toBe(30403)
    expect(await screen.findByRole('button', { name: 'Positive' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Negative' })).toBeTruthy()
  })

  it('does not publish a local-key trade receipt until the person taps Publish', async () => {
    const listing = signedListing()
    seed({
      session: buyerSession(),
      listing,
      trade: liveTrade(listing, 'closed', 'buyer', 'ab'.repeat(32)),
    })
    const user = userEvent.setup()
    render(
      <AppStateProvider>
        <MemoryRouter initialEntries={['/trades/trade_reputation']}>
          <Routes>
            <Route path="/trades/:id" element={<TradePage />} />
          </Routes>
        </MemoryRouter>
      </AppStateProvider>,
    )

    expect(await screen.findByRole('button', { name: 'Publish trade receipt' })).toBeTruthy()
    await waitFor(() => {
      expect(publishEvent.mock.calls.some((call) => (call[0] as NostrEvent | undefined)?.kind === 30403)).toBe(false)
    })
    await user.click(screen.getByRole('button', { name: 'Publish trade receipt' }))
    await waitFor(() => {
      expect(publishEvent.mock.calls.some((call) => (call[0] as NostrEvent | undefined)?.kind === 30403)).toBe(true)
    })
  })
})
