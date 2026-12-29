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
import { pruneGhostTrades, shouldPersistLiveTrade } from '../src/lib/tradeVisibility'
import { gavinListing, sampleListings } from '../src/sandbox/samples'
import { AppStateProvider, useAppState } from '../src/state/AppState'
import { ItemPage } from '../src/pages/Item'
import { PracticePage } from '../src/pages/Practice'
import { TradePage } from '../src/pages/Trade'
import { TradesPage } from '../src/pages/Trades'
import type { Listing, Session, StoredTrade } from '../src/types'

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
    publishEvent: async (event: NostrEvent) => ({ ok: ['wss://relay.example'], failed: [], reasons: {}, event }),
  }
})

vi.mock('../src/nostr/identity', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nostr/identity')>()),
  fetchBfireIdentity: vi.fn(async () => null),
}))

vi.mock('../src/ark/tradeKeys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/ark/tradeKeys')>()),
  ensureTradeArkKeypair: vi.fn(async () => undefined),
}))

const sellerSecret = generateSecretKey()
const sellerSecretHex = bytesToHex(sellerSecret)
const sellerTradePubkey = getPublicKey(generateSecretKey())

function liveListing(): Listing {
  const event = buildListingEvent(
    {
      d: 'live-rocoto-sauce',
      title: 'Peruvian Rocoto Hot Sauce',
      summary: 'A real listing',
      description: 'A live Nostr listing',
      priceSats: 16000,
      geohash: 'dnq8',
      location: 'Charlotte, North Carolina',
      bondRatio: 1,
      timeoutSec: 14 * 24 * 60 * 60,
      forfeit: 'bfire@ambosspay.com',
      expirationHours: 24,
      image: '/listings/camera.svg',
      category: 'goods',
      tradePubkey: sellerTradePubkey,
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

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function draftTrade(listing: Listing, tradeId: string, demo = false): StoredTrade {
  const buyer = keys()
  const seller = keys()
  return createOfferTrade({
    listing: { ...listing, tradePubkey: listing.tradePubkey || seller.pubkey },
    tradeId,
    session: null,
    demo,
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
      sellerTradePubkey: seller.pubkey,
    },
    buyerLud16: 'buyer@strike.me',
    sellerLud16: 'seller@strike.me',
  })
}

function offeredTrade(listing: Listing, tradeId: string): StoredTrade {
  const stored = draftTrade(listing, tradeId, false)
  return applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
}

function storedTrades(): StoredTrade[] {
  return JSON.parse(localStorage.getItem('bfire:trades') || '[]') as StoredTrade[]
}

function StartTwice({ listing }: { listing: Listing }) {
  const { startTrade } = useAppState()
  return (
    <button
      type="button"
      onClick={() => {
        void (async () => {
          try {
            const first = await startTrade(listing)
            const second = await startTrade(listing)
            document.body.setAttribute('data-draft-ids', `${first.id}|${second.id}`)
          } catch (error) {
            document.body.setAttribute('data-draft-ids', error instanceof Error ? error.message : 'failed')
          }
        })()
      }}
    >
      Start twice
    </button>
  )
}

function renderApp(path: string) {
  return render(
    <AppStateProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/listings" element={<TradesPage />} />
          <Route path="/practice" element={<PracticePage />} />
          <Route path="/trades" element={<TradesPage />} />
          <Route path="/trades/:id" element={<TradePage />} />
          <Route path="/l/:pubkey/:dTag" element={<ItemPage />} />
          <Route path="/item/:id" element={<ItemPage />} />
        </Routes>
      </MemoryRouter>
    </AppStateProvider>,
  )
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(false))
  fetchListings.mockReset()
  fetchListingByShareId.mockReset()
  fetchListings.mockImplementation(async () => [])
  fetchListingByShareId.mockImplementation(async () => null)
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
})

describe('ghost trade cleanup', () => {
  it('does not add a trade to Trades when a listing or offer screen is only opened', async () => {
    const listing = liveListing()
    const session = readyBuyer()
    localStorage.setItem('bfire:session', JSON.stringify(session))
    localStorage.setItem('bfire:onboarding', JSON.stringify({ complete: true, pubkey: session.pubkey, completedAt: 1 }))
    fetchListingByShareId.mockImplementation(async () => listing)
    const user = userEvent.setup()
    renderApp(listingSharePath(listing))

    await user.click(await screen.findByRole('button', { name: 'Make an offer' }))
    expect(await screen.findByRole('button', { name: 'Send offer' })).toBeTruthy()
    expect(storedTrades()).toHaveLength(0)

    cleanup()
    renderApp('/trades')
    expect(await screen.findByRole('heading', { name: 'Trades' })).toBeTruthy()
    expect(screen.queryByText('Peruvian Rocoto Hot Sauce')).toBeNull()
    expect(screen.queryByText('Make your offer')).toBeNull()
  })

  it('reuses one draft when Make an offer is opened twice for the same listing', async () => {
    const listing = liveListing()
    const session = readyBuyer()
    localStorage.setItem('bfire:session', JSON.stringify(session))
    localStorage.setItem('bfire:onboarding', JSON.stringify({ complete: true, pubkey: session.pubkey, completedAt: 1 }))
    const user = userEvent.setup()
    render(
      <AppStateProvider>
        <StartTwice listing={listing} />
      </AppStateProvider>,
    )

    await user.click(screen.getByRole('button', { name: 'Start twice' }))
    await waitFor(() => expect(document.body.getAttribute('data-draft-ids')).toMatch(/^trade_/))
    const [first, second] = (document.body.getAttribute('data-draft-ids') ?? '').split('|')
    expect(first).toBeTruthy()
    expect(second).toBe(first)
    expect(storedTrades()).toHaveLength(0)
    document.body.removeAttribute('data-draft-ids')
  })

  it('keeps /practice trades off the live Trades tab and out of live trade storage', async () => {
    const user = userEvent.setup()
    renderApp('/practice')

    await user.click(await screen.findByRole('button', { name: 'I want to buy' }))
    expect(await screen.findByText('Wagon wheel')).toBeTruthy()
    expect(storedTrades()).toHaveLength(0)

    cleanup()
    renderApp('/trades')
    expect(await screen.findByRole('heading', { name: 'Trades' })).toBeTruthy()
    expect(screen.queryByText('Wagon wheel')).toBeNull()
    expect(screen.queryByText('Make your offer')).toBeNull()
  })

  it('prunes legacy unsubmitted drafts and practice trades on load', async () => {
    const live = liveListing()
    const idle = draftTrade(live, 'trade_idle_draft')
    const duplicate = draftTrade(live, 'trade_idle_duplicate')
    const practice = draftTrade(gavinListing(), 'trade_gavin_practice', true)
    const submitted = offeredTrade(live, 'trade_submitted_offer')
    localStorage.setItem('bfire:trades', JSON.stringify([idle, duplicate, practice, submitted]))

    expect(pruneGhostTrades([idle, duplicate, practice, submitted]).map((item) => item.id)).toEqual(['trade_submitted_offer'])
    expect(shouldPersistLiveTrade(idle)).toBe(false)
    expect(shouldPersistLiveTrade(practice)).toBe(false)
    expect(shouldPersistLiveTrade(submitted)).toBe(true)

    renderApp('/trades')
    expect(await screen.findByText('Peruvian Rocoto Hot Sauce')).toBeTruthy()
    expect(screen.queryByText('Wagon wheel')).toBeNull()
    expect(screen.queryByText('Make your offer')).toBeNull()
    await waitFor(() => {
      const saved = storedTrades()
      expect(saved.map((item) => item.id)).toEqual(['trade_submitted_offer'])
    })
  })

  it('still lets a sample practice listing open an offer screen', async () => {
    const listing = sampleListings()[0]!
    localStorage.setItem('bfire:sandbox', JSON.stringify(true))
    fetchListingByShareId.mockImplementation(async () => listing)
    const user = userEvent.setup()
    renderApp(listingSharePath(listing))

    await user.click(await screen.findByRole('button', { name: 'Make an offer' }))
    expect(await screen.findByRole('button', { name: 'Send offer' })).toBeTruthy()
    expect(storedTrades()).toHaveLength(0)
  })
})
