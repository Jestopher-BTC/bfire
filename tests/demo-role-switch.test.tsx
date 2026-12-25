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
import { createOfferTrade } from '../src/protocol/tradeRuntime'
import { sampleListings } from '../src/sandbox/samples'
import { AppStateProvider } from '../src/state/AppState'
import { TradePage } from '../src/pages/Trade'
import type { Listing, Role, StoredTrade } from '../src/types'

const fetchListings = vi.fn(async () => [] as NostrEvent[])
const onRelayReconnect = vi.fn(() => () => {})

vi.mock('../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/relays')>()
  return {
    ...actual,
    fetchListings: (...args: unknown[]) => fetchListings(...args),
    queryEvents: async () => [],
    onRelayReconnect: (...args: unknown[]) => onRelayReconnect(...args),
  }
})

const PRACTICE_TICK_MS = 600

function practiceTrade(listing: Listing, userRole: Role, tradeId: string): StoredTrade {
  const buyer = generateSecretKey()
  const seller = generateSecretKey()
  return createOfferTrade({
    listing,
    tradeId,
    session: null,
    demo: true,
    userRole,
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
    },
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@wallet.com',
  })
}

function seedDemoTrade(stored: StoredTrade) {
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(true))
  localStorage.setItem('bfire:listings', JSON.stringify([stored.trade.listing]))
  localStorage.setItem('bfire:trades', JSON.stringify([stored]))
}

function readStoredTrade(id: string): StoredTrade {
  const trades = JSON.parse(localStorage.getItem('bfire:trades') ?? '[]') as StoredTrade[]
  const stored = trades.find((item) => item.id === id)
  if (!stored) throw new Error(`missing trade ${id}`)
  return stored
}

function tradeSnapshot(stored: StoredTrade) {
  return {
    stage: stored.trade.stage,
    buyerBoarded: stored.trade.buyerBoarded,
    sellerBoarded: stored.trade.sellerBoarded,
    deliveryReady: stored.trade.deliveryReady ?? false,
    shipped: stored.trade.shipped ?? false,
    log: stored.trade.log,
    events: stored.events.length,
    updatedAt: stored.updatedAt,
  }
}

async function waitForPracticeTick() {
  await new Promise((resolve) => setTimeout(resolve, PRACTICE_TICK_MS))
}

function AppRoutes({ path }: { path: string }) {
  return (
    <AppStateProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/trades/:id" element={<TradePage />} />
        </Routes>
      </MemoryRouter>
    </AppStateProvider>
  )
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

describe('demo Buyer/Seller view switch', () => {
  it('does not advance a buyer-started practice trade when toggling views', async () => {
    const listing = sampleListings()[0]
    const stored = practiceTrade(listing, 'buyer', 'trade_demo_buyer_view')
    seedDemoTrade(stored)
    const user = userEvent.setup()
    render(<AppRoutes path={`/trades/${stored.id}`} />)

    expect(await screen.findByRole('button', { name: 'Send offer' })).toBeTruthy()
    await waitForPracticeTick()
    const before = tradeSnapshot(readStoredTrade(stored.id))
    expect(before.stage).toBe('idle')

    await user.click(screen.getByRole('button', { name: 'Seller' }))
    expect(await screen.findByText('Waiting on buyer to send an offer.')).toBeTruthy()
    await waitForPracticeTick()
    expect(tradeSnapshot(readStoredTrade(stored.id))).toEqual(before)

    await user.click(screen.getByRole('button', { name: 'Buyer' }))
    expect(await screen.findByRole('button', { name: 'Send offer' })).toBeTruthy()
    await waitForPracticeTick()
    expect(tradeSnapshot(readStoredTrade(stored.id))).toEqual(before)
  })

  it('does not let a seller-started practice trade accept just because the view changed', async () => {
    const listing = sampleListings()[1]
    const stored = practiceTrade(listing, 'seller', 'trade_demo_seller_view')
    seedDemoTrade(stored)
    const user = userEvent.setup()
    render(<AppRoutes path={`/trades/${stored.id}`} />)

    expect(await screen.findByText('Waiting on buyer to send an offer.')).toBeTruthy()
    await waitFor(() => {
      expect(readStoredTrade(stored.id).trade.stage).toBe('offered')
    })
    await waitForPracticeTick()
    const before = tradeSnapshot(readStoredTrade(stored.id))
    expect(before.stage).toBe('offered')

    await user.click(screen.getByRole('button', { name: 'Buyer' }))
    expect(await screen.findByRole('button', { name: 'Withdraw offer' })).toBeTruthy()
    await waitForPracticeTick()
    expect(tradeSnapshot(readStoredTrade(stored.id))).toEqual(before)

    await user.click(screen.getByRole('button', { name: 'Seller' }))
    expect(await screen.findByRole('button', { name: 'Accept' })).toBeTruthy()
    await waitForPracticeTick()
    expect(tradeSnapshot(readStoredTrade(stored.id))).toEqual(before)
  })

  it('still advances the practice trade when the viewed role clicks the step button', async () => {
    const listing = sampleListings()[0]
    const stored = practiceTrade(listing, 'buyer', 'trade_demo_action_button')
    seedDemoTrade(stored)
    const user = userEvent.setup()
    render(<AppRoutes path={`/trades/${stored.id}`} />)

    await user.click(await screen.findByRole('button', { name: 'Send offer' }))
    await waitFor(() => {
      expect(readStoredTrade(stored.id).trade.stage).not.toBe('idle')
    })
    expect(['offered', 'accepted', 'boarding', 'boarded', 'locked']).toContain(readStoredTrade(stored.id).trade.stage)
  })
})
