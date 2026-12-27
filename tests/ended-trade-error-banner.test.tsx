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
import { sampleListings } from '../src/sandbox/samples'
import { wrapTradePayload } from '../src/nostr/messages'
import { applyLocalAction, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { AppStateProvider } from '../src/state/AppState'
import { TradePage } from '../src/pages/Trade'
import type { Session, StoredTrade } from '../src/types'

const subscribeTradeWraps = vi.fn(() => ({ close: vi.fn() }))

vi.mock('../src/nostr/tradeSync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/tradeSync')>()
  return {
    ...actual,
    publishLiveTrade: async () => ({ wraps: [], results: [], live: true, message: '' }),
    fetchTradeWraps: async () => [],
    subscribeTradeWraps: (...args: unknown[]) => subscribeTradeWraps(...args),
  }
})

vi.mock('../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/relays')>()
  return {
    ...actual,
    fetchListings: async () => [],
    queryEvents: async () => [],
  }
})

vi.mock('../src/ark/liveTrade', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/ark/liveTrade')>()
  return {
    ...actual,
    collectLiveFundingShare: async () => {
      throw new Error('The Arkade operator does not show every funding coin as spendable. No sats moved. Try again soon.')
    },
  }
})

vi.mock('../src/ark/wallet', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/ark/wallet')>()
  return {
    ...actual,
    ensureArkWallet: async () => ({
      refresh: async () => ({ address: 'tark1test', boardingAddress: 'tb1test', balanceSats: 100_000_000 }),
    }),
    disposeArkWallet: vi.fn(async () => undefined),
    getActiveArkWallet: () => null,
  }
})

const listing = sampleListings()[0]!

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function sessionFor(main: { pubkey: string }, trade: { secret: string; pubkey: string }): Session {
  return {
    method: 'local',
    pubkey: main.pubkey,
    npub: 'npub1test',
    lud16: 'seller@strike.me',
    arkSecretHex: bytesToHex(generateSecretKey()),
    arkPubkey: getPublicKey(generateSecretKey()),
    tradeSecretHex: trade.secret,
    tradePubkey: trade.pubkey,
    vaultUnlocked: true,
  }
}

async function seedAcceptedSellerTrade(tradeId: string) {
  const sellerMain = keys()
  const sellerTrade = keys()
  const buyerMain = keys()
  const buyerTrade = keys()
  const session = sessionFor(sellerMain, sellerTrade)
  let stored = createOfferTrade({
    listing: { ...listing, tradePubkey: sellerTrade.pubkey },
    tradeId,
    session,
    demo: false,
    userRole: 'seller',
    actors: {
      buyerSecret: '',
      sellerSecret: '',
      buyerPubkey: buyerMain.pubkey,
      sellerPubkey: listing.pubkey,
      buyerArkSecret: '',
      sellerArkSecret: session.arkSecretHex,
      buyerArkPk: '',
      sellerArkPk: session.arkPubkey,
      buyerTradePubkey: buyerTrade.pubkey,
      sellerTradePubkey: sellerTrade.pubkey,
    },
    buyerLud16: 'buyer@strike.me',
    sellerLud16: 'seller@strike.me',
  })
  const buyerSession: Session = {
    ...session,
    pubkey: buyerMain.pubkey,
    tradeSecretHex: buyerTrade.secret,
    tradePubkey: buyerTrade.pubkey,
    lud16: 'buyer@strike.me',
  }
  stored = applyLocalAction(stored, buyerSession, 'buyer', 'trade.offer', offerBodyFor(stored, buyerSession)).stored
  stored = applyLocalAction(stored, session, 'seller', 'trade.accept', {
    sellerArkPk: session.arkPubkey,
    sellerLud16: 'seller@strike.me',
  }).stored
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(false))
  localStorage.setItem('bfire:session', JSON.stringify(session))
  localStorage.setItem('bfire:trades', JSON.stringify([stored]))
  return { session, buyerSession, stored }
}

async function deliver(sender: Session, recipientTradePubkey: string, envelope: Parameters<typeof wrapTradePayload>[2]) {
  const onWrap = subscribeTradeWraps.mock.calls.at(-1)?.[2] as (wrap: NostrEvent) => void
  onWrap(await wrapTradePayload(sender, recipientTradePubkey, envelope))
}

function renderTrade(id: string) {
  render(
    <AppStateProvider>
      <MemoryRouter initialEntries={[`/trades/${id}`]}>
        <Routes>
          <Route path="/trades/:id" element={<TradePage />} />
        </Routes>
      </MemoryRouter>
    </AppStateProvider>,
  )
}

beforeEach(() => {
  localStorage.clear()
  subscribeTradeWraps.mockClear()
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('stale error banner on ended trades', () => {
  it('clears a pre-end error once the other side ends the trade', async () => {
    const user = userEvent.setup()
    const { session, buyerSession, stored } = await seedAcceptedSellerTrade('trade_stale_error')
    renderTrade(stored.id)
    await waitFor(() => expect(subscribeTradeWraps).toHaveBeenCalled())

    await user.click(await screen.findByRole('button', { name: /^(Pay and lock|Lock) / }))
    await user.click(await screen.findByRole('button', { name: /^Confirm (lock deposit|and pay)$/ }))
    const alert = await screen.findByRole('alert')
    const message = alert.textContent ?? ''
    expect(message.length).toBeGreaterThan(0)

    const withdraw = applyLocalAction(stored, buyerSession, 'buyer', 'trade.withdraw', {})
    expect(withdraw.stored.trade.stage).toBe('canceled')
    await deliver(buyerSession, session.tradePubkey!, withdraw.event.envelope)

    await screen.findByText('This trade ended. No sats moved.')
    await waitFor(() => {
      expect(screen.queryByText(message)).toBeNull()
    })
  })
})
