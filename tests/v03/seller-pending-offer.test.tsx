/**
 * @vitest-environment jsdom
 *
 * Live seller phone: the trade showed as seller with terms, but the status said
 * the seller was still waiting, and Accept was not on screen. Role and state
 * were already seller/offered. The actions were hidden behind Review and placed
 * under the terms card.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { BtcPriceProvider } from '../../src/state/BtcPrice'
import { V03TradeScreen } from '../../src/components/v03/TradeScreen'
import { setV03TradesEnabled } from '../../src/lib/v03Trades'
import { OPERATOR_PINS } from '../../src/ark/bondEscrow1/pins'
import { BOND_ESCROW_1 } from '../../src/ark/bondEscrow1/terms'
import type { TradeSummary } from '../../src/state/v03/desk'
import type { Event as NostrEvent } from 'nostr-tools/pure'

const desk = {
  get: vi.fn(),
  accept: vi.fn(),
  reject: vi.fn(),
  open: vi.fn(async () => {}),
}

const runtime = {
  desk,
  trades: [] as TradeSummary[],
  fault: '',
  restoring: false,
  backupNeeded: false,
  user: '11'.repeat(32),
  seedHex: '22'.repeat(32),
  relays: ['wss://relay.example'],
  refresh: vi.fn(async () => {}),
  markBackupNeeded: vi.fn(),
}

vi.mock('../../src/components/v03/runtime', () => ({
  useV03: () => runtime,
}))

vi.mock('../../src/state/AppState', () => ({
  useAppState: () => ({
    session: { pubkey: '11'.repeat(32), arkSecretHex: '22'.repeat(32), vaultUnlocked: true },
    customRelays: [],
    arkWallet: { network: 'mutinynet' },
  }),
}))

vi.mock('../../src/ark/bondEscrow1/service', () => ({
  BondService: {
    connect: () => ({
      live: async () => ({
        operator: {
          unilateralExitDelay: 2048,
          signerPubkey: OPERATOR_PINS.mutinynet[0]!.operatorKey,
          network: 'mutinynet',
          dust: 330,
        },
        now: Math.floor(Date.now() / 1000),
      }),
    }),
  },
}))

vi.mock('../../src/nostr/relayList', () => ({
  activeRelays: () => ['wss://relay.example'],
}))

const pin = OPERATOR_PINS.mutinynet[0]!
const now = Math.floor(Date.now() / 1000)
const params = {
  network: 'mutinynet',
  operator: pin.operator,
  operatorKey: pin.operatorKey,
  exitDelay: 2048,
  buyerDeposit: 1000,
  sellerDeposit: 1000,
  deadline: now + 7 * 86_400,
  advance: 0,
  fallback: pin.fallback,
}

function listingEvent(): NostrEvent {
  return {
    id: 'ab'.repeat(32),
    pubkey: '33'.repeat(32),
    created_at: now,
    kind: 30402,
    tags: [
      ['d', 'v03-camera'],
      ['title', 'v0.3 camera'],
      ['price', '5000', 'sats'],
      ['expiration', String(now + 86_400)],
      ['bf', '0.3', '44'.repeat(32)],
      ['relays', 'wss://relay.example'],
      ['contract', BOND_ESCROW_1, JSON.stringify({
        network: 'mutinynet',
        operator: pin.operator,
        buyerDeposit: 1000,
        sellerDeposit: 1000,
        window: 7 * 86_400,
        fallback: pin.fallback,
      })],
    ],
    content: '',
    sig: '55'.repeat(64),
  }
}

function summary(role: 'buyer' | 'seller'): TradeSummary {
  return {
    record: {
      v: 1,
      id: 'aa'.repeat(32),
      role,
      peer: '66'.repeat(32),
      relays: ['wss://relay.example'],
      tradeKeyName: 'trade',
      contractKeyName: 'contract',
      listing: listingEvent(),
      sent: [],
      received: [],
      lockApproved: true,
      attempts: [],
      fallbacks: {},
      place: { kind: 'none' },
      fees: {},
      lookAt: 0,
      slowAt: 0,
      opened: true,
    },
    trade: {
      id: 'aa'.repeat(32),
      state: 'offered',
      reason: null,
      offer: {
        listing: { id: 'ab'.repeat(32), address: `30402:${'33'.repeat(32)}:v03-camera` },
        price: 5000,
        contract: BOND_ESCROW_1,
        params,
        buyer: { key: '77'.repeat(32), contract: {} },
        ext: {},
        expires: now + 3600,
        relays: ['wss://relay.example'],
      },
      profile: {
        id: BOND_ESCROW_1,
        amendableParams: ['buyerDeposit', 'deadline', 'advance'],
        termsError: () => null,
        offerError: () => null,
        amendError: () => null,
        liveAmendError: () => null,
        allocationError: () => null,
        release: () => ({ buyer: 1000, seller: 6000 }),
        refund: () => ({ buyer: 6000, seller: 1000 }),
        deadline: () => params.deadline,
        lastLockTime: () => params.deadline - 86_400,
      },
      agreement: null,
      hash: null,
      baseId: 'aa'.repeat(32),
      conflict: false,
      unknownTerms: false,
      proposals: [],
      locks: [],
    },
  }
}

function renderTrade() {
  return render(
    <BtcPriceProvider>
      <MemoryRouter initialEntries={['/v03/' + 'aa'.repeat(32)]}>
        <Routes>
          <Route path="/v03/:id" element={<V03TradeScreen />} />
        </Routes>
      </MemoryRouter>
    </BtcPriceProvider>,
  )
}

beforeEach(() => {
  localStorage.clear()
  setV03TradesEnabled(true)
  desk.get.mockReset()
  desk.accept.mockReset()
  desk.reject.mockReset()
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('seller pending offer', () => {
  it('keeps a received offer on the seller role and offered state', async () => {
    desk.get.mockResolvedValue(summary('seller'))
    renderTrade()
    expect(await screen.findByText('v0.3 trade · seller')).toBeTruthy()
    expect(desk.get).toHaveBeenCalled()
  })

  it('shows Accept and Reject before the terms, without a review step', async () => {
    desk.get.mockResolvedValue(summary('seller'))
    renderTrade()
    const accept = await screen.findByRole('button', { name: 'Accept' })
    const reject = screen.getByRole('button', { name: 'Reject' })
    const terms = screen.getByRole('heading', { name: 'Terms' })
    expect(accept.compareDocumentPosition(terms) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(reject.compareDocumentPosition(terms) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Review the terms' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Decline' })).toBeNull()
  })

  it('does not tell the seller they are waiting for the seller', async () => {
    desk.get.mockResolvedValue(summary('seller'))
    renderTrade()
    expect(await screen.findByRole('button', { name: 'Accept' })).toBeTruthy()
    expect(screen.queryByText(/Waiting for the seller/)).toBeNull()
    expect(screen.getByText(/Accept or reject/)).toBeTruthy()
  })

  it('does not show seller Accept or Reject on the buyer offer screen', async () => {
    desk.get.mockResolvedValue(summary('buyer'))
    renderTrade()
    expect(await screen.findByRole('button', { name: 'Withdraw this offer' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull()
  })
})
