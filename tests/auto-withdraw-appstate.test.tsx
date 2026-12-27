/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { PROTOCOL_VERSION } from '../src/protocol/constants'
import { sampleListings } from '../src/sandbox/samples'
import { applyLocalAction, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import type { Session, StoredTrade } from '../src/types'

const startPayoutSweep = vi.fn(async () => ({
  id: 'sweep-test',
  destination: 'buyer@strike.me',
  drain: true,
  chunks: [],
  createdAt: 1,
  updatedAt: 1,
}))
const runPayoutSweep = vi.fn(async () => undefined)
const payoutSweepInFlight = vi.fn(() => false)
const createSwapAdapter = vi.fn(async () => ({
  mode: 'live',
  network: 'bitcoin',
  dispose: async () => undefined,
}))
const ensureArkWallet = vi.fn(async () => ({
  wallet: {},
  network: 'bitcoin',
  refresh: async () => ({
    connected: true,
    network: 'bitcoin',
    operator: 'https://arkade.sh',
    balanceSats: 3_044,
  }),
}))

vi.mock('../src/nostr/tradeSync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nostr/tradeSync')>()),
  publishLiveTrade: vi.fn(async () => ({ wraps: [], results: [], live: true, message: '' })),
  fetchTradeWraps: vi.fn(async () => []),
  subscribeTradeWraps: vi.fn(() => ({ close: vi.fn() })),
}))
vi.mock('../src/nostr/relays', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nostr/relays')>()),
  fetchListings: vi.fn(async () => []),
}))
vi.mock('../src/ark/wallet', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/ark/wallet')>()),
  ensureArkWallet: (...args: unknown[]) => ensureArkWallet(...args),
  disposeArkWallet: vi.fn(async () => undefined),
  getActiveArkWallet: () => null,
}))
vi.mock('../src/ark/swap', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/ark/swap')>()),
  createSwapAdapter: (...args: unknown[]) => createSwapAdapter(...args),
}))
vi.mock('../src/ark/payoutSweep', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/ark/payoutSweep')>()),
  startPayoutSweep: (...args: unknown[]) => startPayoutSweep(...args),
  runPayoutSweep: (...args: unknown[]) => runPayoutSweep(...args),
  payoutSweepInFlight: (...args: unknown[]) => payoutSweepInFlight(...args),
}))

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
    lud16: 'buyer@strike.me',
    arkSecretHex: bytesToHex(generateSecretKey()),
    arkPubkey: getPublicKey(generateSecretKey()),
    tradeSecretHex: trade.secret,
    tradePubkey: trade.pubkey,
    vaultUnlocked: true,
  }
}

function seedApp(session: Session, trades: StoredTrade[]) {
  localStorage.setItem('bfire:schemaVersion', JSON.stringify(PROTOCOL_VERSION))
  localStorage.setItem('bfire:sandbox', JSON.stringify(false))
  localStorage.setItem('bfire:autoWithdraw', JSON.stringify(true))
  localStorage.setItem('bfire:session', JSON.stringify(session))
  localStorage.setItem('bfire:trades', JSON.stringify(trades))
}

async function acceptedBuyerTrade(tradeId: string) {
  const buyerMain = keys()
  const buyerTrade = keys()
  const sellerMain = keys()
  const sellerTrade = keys()
  const session = sessionFor(buyerMain, buyerTrade)
  const listingWithTrade = { ...listing, pubkey: sellerMain.pubkey, tradePubkey: sellerTrade.pubkey }
  let stored = createOfferTrade({
    listing: listingWithTrade,
    tradeId,
    session,
    demo: false,
    userRole: 'buyer',
    actors: {
      buyerSecret: '',
      sellerSecret: '',
      buyerPubkey: buyerMain.pubkey,
      sellerPubkey: sellerMain.pubkey,
      buyerArkSecret: session.arkSecretHex,
      sellerArkSecret: '',
      buyerArkPk: session.arkPubkey,
      sellerArkPk: '',
      buyerTradePubkey: buyerTrade.pubkey,
      sellerTradePubkey: sellerTrade.pubkey,
    },
    buyerLud16: 'buyer@strike.me',
    sellerLud16: 'seller@strike.me',
  })
  stored = applyLocalAction(stored, session, 'buyer', 'trade.offer', offerBodyFor(stored, session)).stored
  const sellerSession: Session = {
    ...session,
    pubkey: sellerMain.pubkey,
    tradeSecretHex: sellerTrade.secret,
    tradePubkey: sellerTrade.pubkey,
    lud16: 'seller@strike.me',
  }
  stored = applyLocalAction(stored, sellerSession, 'seller', 'trade.accept', {
    sellerArkPk: sellerSession.arkPubkey,
    sellerLud16: 'seller@strike.me',
  }).stored
  return { session, stored }
}

async function renderApp() {
  const { AppStateProvider } = await import('../src/state/AppState')
  render(
    <AppStateProvider>
      <div>live</div>
    </AppStateProvider>,
  )
}

beforeEach(() => {
  localStorage.clear()
  startPayoutSweep.mockClear()
  runPayoutSweep.mockClear()
  payoutSweepInFlight.mockClear()
  createSwapAdapter.mockClear()
  ensureArkWallet.mockClear()
})

afterEach(() => {
  cleanup()
})

describe('AppState auto-withdraw pause', () => {
  it('does not sweep while a live trade is waiting for this user to lock a deposit', async () => {
    const { session, stored } = await acceptedBuyerTrade('trade_autowithdraw_wait')
    expect(stored.trade.stage).toBe('accepted')
    expect(stored.trade.buyerBoarded).toBe(false)
    seedApp(session, [stored])
    await renderApp()

    await waitFor(() => expect(ensureArkWallet).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(startPayoutSweep).not.toHaveBeenCalled()
    expect(createSwapAdapter).not.toHaveBeenCalled()
  })

  it('sweeps once no live trade is waiting for this user to lock a deposit', async () => {
    const buyerMain = keys()
    const buyerTrade = keys()
    const session = sessionFor(buyerMain, buyerTrade)
    seedApp(session, [])
    await renderApp()

    await waitFor(() => expect(startPayoutSweep).toHaveBeenCalled())
    expect(startPayoutSweep.mock.calls[0]?.[0]).toMatchObject({
      destination: 'buyer@strike.me',
      balanceSats: 3_044,
      drain: true,
    })
  })
})
