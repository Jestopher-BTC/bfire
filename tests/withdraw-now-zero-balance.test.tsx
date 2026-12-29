/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { sampleListings } from '../src/sandbox/samples'
import { WithdrawNowPrompt } from '../src/components/WithdrawNowPrompt'
import type { StoredTrade } from '../src/types'

vi.mock('../src/state/AppState', () => ({
  useAppState: () => mockAppState,
}))

let mockAppState: Record<string, unknown> = {}

const listing = sampleListings()[0]
const buyerPubkey = getPublicKey(generateSecretKey())
const sellerPubkey = listing.pubkey

function closedLiveTrade(): StoredTrade {
  return {
    id: 'trade_withdraw_zero',
    demo: false,
    userRole: 'buyer',
    trade: {
      tradeId: 'trade_withdraw_zero',
      listing,
      stage: 'closed',
      sandbox: false,
      buyerLud16: 'buyer@wallet.com',
      sellerLud16: 'seller@wallet.com',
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
      sellerPubkey,
      buyerArkSecret: '',
      sellerArkSecret: '',
      buyerArkPk: '',
      sellerArkPk: '',
    },
  }
}

function liveAppState(balanceSats: number | null | undefined) {
  const stored = closedLiveTrade()
  return {
    sandbox: false,
    trades: [stored],
    listings: [listing],
    upsertTrade: vi.fn(),
    getStoredTrade: () => stored,
    setTrade: vi.fn(),
    session: {
      method: 'local',
      pubkey: buyerPubkey,
      lud16: 'buyer@wallet.com',
      arkSecretHex: bytesToHex(generateSecretKey()),
      arkPubkey: getPublicKey(generateSecretKey()),
    },
    markTradesRead: vi.fn(),
    republishUnackedTrade: vi.fn(async () => undefined),
    retryTradeDelivery: vi.fn(async () => undefined),
    outboxEpoch: 0,
    tradeSyncStatus: '',
    setListingStatus: vi.fn(),
    customRelays: [],
    arkWallet: null,
    arkStatus: balanceSats === undefined ? null : { connected: true, network: 'bitcoin', operator: '', balanceSats },
    arkOpening: balanceSats == null,
    refreshArkWallet: vi.fn(),
  }
}

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('WithdrawNowPrompt wallet balance gating', () => {
  it('renders nothing when the wallet balance is 0', () => {
    mockAppState = { sandbox: false, arkStatus: { balanceSats: 0 } }
    const { container } = render(
      <MemoryRouter>
        <WithdrawNowPrompt />
      </MemoryRouter>,
    )
    expect(container.querySelector('[data-withdraw-now="true"]')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Withdraw now' })).toBeNull()
  })

  it('renders nothing while the wallet balance is still loading', () => {
    mockAppState = { sandbox: false, arkStatus: { balanceSats: null } }
    const { container } = render(
      <MemoryRouter>
        <WithdrawNowPrompt />
      </MemoryRouter>,
    )
    expect(container.querySelector('[data-withdraw-now="true"]')).toBeNull()
    expect(screen.queryByText(/Withdraw now/)).toBeNull()
  })

  it('renders the withdraw prompt when the wallet has a positive balance', () => {
    mockAppState = { sandbox: false, arkStatus: { balanceSats: 2_500 } }
    render(
      <MemoryRouter>
        <WithdrawNowPrompt />
      </MemoryRouter>,
    )
    expect(screen.getByRole('heading', { name: 'Withdraw now' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Withdraw now' }).getAttribute('href')).toBe('/wallet')
  })
})

describe('finished trade withdraw nag', () => {
  async function renderFinishedTrade(balanceSats: number | null | undefined) {
    mockAppState = liveAppState(balanceSats)
    const { TradePage } = await import('../src/pages/Trade')
    return render(
      <MemoryRouter initialEntries={['/trades/trade_withdraw_zero']}>
        <Routes>
          <Route path="/trades/:id" element={<TradePage />} />
        </Routes>
      </MemoryRouter>,
    )
  }

  it('hides the withdraw nag once the wallet balance is 0', async () => {
    await renderFinishedTrade(0)
    expect(screen.getAllByText('Trade complete').length).toBeGreaterThan(0)
    expect(screen.getByText('This trade is settled.')).toBeTruthy()
    expect(screen.queryByText(/Withdraw settled funds now/)).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Withdraw now' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Withdraw in Wallet' })).toBeNull()
    expect(document.querySelector('[data-lightning-payout="true"]')).toBeNull()
  })

  it('hides the finished-trade withdraw prompt while the wallet is still loading', async () => {
    await renderFinishedTrade(null)
    expect(screen.getAllByText('Trade complete').length).toBeGreaterThan(0)
    expect(screen.queryByRole('heading', { name: 'Withdraw now' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Withdraw in Wallet' })).toBeNull()
  })

  it('shows a compact Withdraw in Wallet prompt when the wallet still has sats', async () => {
    await renderFinishedTrade(4_200)
    expect(screen.getByText(/This trade is settled. Withdraw now to your Lightning Address/)).toBeTruthy()
    expect(screen.getAllByRole('link', { name: 'Withdraw in Wallet' })).toHaveLength(1)
    expect(screen.queryByText(/Withdraw settled funds now/)).toBeNull()
    expect(document.querySelector('[data-lightning-payout="true"]')).toBeNull()
  })
})
