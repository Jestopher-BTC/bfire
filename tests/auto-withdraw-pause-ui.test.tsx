/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { LightningPayoutPanel } from '../src/components/LightningPayoutPanel'
import { AUTO_WITHDRAW_PAUSED_NOTE } from '../src/lib/autoWithdraw'
import { sampleListings } from '../src/sandbox/samples'
import type { StoredTrade } from '../src/types'

vi.mock('../src/state/AppState', () => ({
  useAppState: () => mockAppState,
}))

vi.mock('../src/ark/swap', () => ({
  createSwapAdapter: vi.fn(async () => ({
    mode: 'live',
    network: 'bitcoin',
    payLightning: async () => ({ txid: 'swap-out', mode: 'live' }),
    listSwaps: async () => [],
    recoverSwap: async (id: string) => ({ id, status: 'pending' }),
    dispose: async () => {},
  })),
}))

let mockAppState: Record<string, unknown> = {}
const listing = sampleListings()[0]!

function waitingBuyerTrade(): StoredTrade {
  return {
    id: 'trade_wait_lock',
    demo: false,
    userRole: 'buyer',
    actors: {
      buyerSecret: '',
      sellerSecret: '',
      buyerPubkey: 'buyer',
      sellerPubkey: 'seller',
      buyerArkSecret: '',
      sellerArkSecret: '',
      buyerArkPk: '',
      sellerArkPk: '',
    },
    trade: {
      tradeId: 'trade_wait_lock',
      listing,
      stage: 'accepted',
      sandbox: false,
      buyerLud16: 'buyer@strike.me',
      sellerLud16: 'seller@strike.me',
      buyerArkPk: '',
      sellerArkPk: '',
      buyerBoarded: false,
      sellerBoarded: false,
      flakeDeadline: null,
      timeoutAt: null,
      handoffMode: 'meetup',
      handoffDetails: '',
      partialDelta: 0,
      escrow: null,
      payoff: {
        priceSats: listing.priceSats,
        bondRatio: listing.bondRatio,
        sellerBond: 1_000,
        buyerBond: 1_000,
        buyerLock: listing.priceSats + 1_000,
        totalLocked: listing.priceSats + 2_000,
        happy: { seller: listing.priceSats, buyer: 1_000 },
        cancel: { seller: 1_000, buyer: listing.priceSats + 1_000 },
        forfeit: { donation: 2_000, seller: 0, buyer: listing.priceSats },
      },
      handshake: [],
      log: [],
      invoices: {},
      payouts: {},
      clock: 1,
    },
  }
}

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('Auto-withdraw pause note', () => {
  it('explains that auto-withdraw is paused while a trade waits for the deposit', () => {
    localStorage.setItem('bfire:autoWithdraw', JSON.stringify(true))
    mockAppState = {
      sandbox: false,
      session: { lud16: 'buyer@strike.me' },
      arkWallet: null,
      arkStatus: { balanceSats: 3_044 },
      arkOpening: false,
      refreshArkWallet: vi.fn(),
      trades: [waitingBuyerTrade()],
    }
    render(<LightningPayoutPanel />)
    expect(screen.getByText(AUTO_WITHDRAW_PAUSED_NOTE)).toBeTruthy()
  })
})
