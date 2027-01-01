/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { BtcPriceProvider } from '../../src/state/BtcPrice'
import { V03TradeScreen } from '../../src/components/v03/TradeScreen'
import { V03TradesList } from '../../src/components/v03/TradesList'
import { viewerCopy, viewerStateOf } from '../../src/components/v03/words'
import { maySignWithoutAsking } from '../../src/protocol/v03/consent'
import { setV03TradesEnabled } from '../../src/lib/v03Trades'
import { OPERATOR_PINS } from '../../src/ark/bondEscrow1/pins'
import { BOND_ESCROW_1 } from '../../src/ark/bondEscrow1/terms'
import type { TradeSummary } from '../../src/state/v03/desk'
import type { Role } from '../../src/protocol/v03/types'
import type { Event as NostrEvent } from 'nostr-tools/pure'

const desk = {
  get: vi.fn(),
  offer: vi.fn(),
  accept: vi.fn(),
  approveLock: vi.fn(),
  reject: vi.fn(),
  release: vi.fn(),
  propose: vi.fn(),
  approve: vi.fn(),
  send: vi.fn(),
  open: vi.fn(async () => {}),
  restore: vi.fn(),
  endRestore: vi.fn(),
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
  clearBackupNeeded: vi.fn(),
  saveBackup: vi.fn(async () => '{}'),
  restoreBackup: vi.fn(async () => {}),
  restoreFromSeed: vi.fn(async () => {}),
  finishRestore: vi.fn(async () => {}),
  cancelRestore: vi.fn(async () => {}),
}

/** The live price decides between dollars and sats. Fix it, so that the result does not depend on the network. */
vi.mock('../../src/state/BtcPrice', async (original) => ({
  ...(await original<typeof import('../../src/state/BtcPrice')>()),
  useBtcPrice: () => ({ usdPerBtc: null }),
  BtcPriceProvider: ({ children }: { children: unknown }) => children,
}))

vi.mock('../../src/components/v03/runtime', () => ({
  useV03: () => runtime,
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

const refund = { buyer: 6000, seller: 1000 }
const release = { buyer: 1000, seller: 6000 }
const split = { buyer: 4000, seller: 3000 }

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

function agreement() {
  return {
    bf: '0.3' as const,
    offer: 'aa'.repeat(32),
    listing: { id: 'ab'.repeat(32), address: `30402:${'33'.repeat(32)}:v03-camera` },
    price: 5000,
    contract: BOND_ESCROW_1,
    params,
    buyer: { key: '77'.repeat(32), contract: {} },
    seller: { key: '66'.repeat(32), contract: {} },
    ext: {},
  }
}

function summary(input: {
  role: Role
  from: Role
  allocation: { buyer: number; seller: number }
  approved?: boolean
}): TradeSummary {
  return {
    record: {
      v: 1,
      id: 'aa'.repeat(32),
      role: input.role,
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
      place: { kind: 'locked', agreementHash: 'cc'.repeat(32), txid: 'dd'.repeat(32) },
      fees: {},
      lookAt: 0,
      slowAt: 0,
      opened: true,
    },
    trade: {
      id: 'aa'.repeat(32),
      state: 'locked',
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
        release: () => release,
        refund: () => refund,
        deadline: () => params.deadline,
        lastLockTime: () => params.deadline - 86_400,
      },
      agreement: agreement(),
      hash: null,
      baseId: 'aa'.repeat(32),
      conflict: false,
      unknownTerms: false,
      proposals: [{
        id: 'bb'.repeat(32),
        from: input.from,
        action: { kind: 'settle', allocation: input.allocation },
        approved: input.approved ?? false,
        rejected: false,
        message: { id: 'bb'.repeat(32), author: '66'.repeat(32), recipient: '77'.repeat(32), createdAt: now, type: 'propose', trade: 'aa'.repeat(32), re: 'aa'.repeat(32), body: {} },
      }],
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
  runtime.trades = []
  desk.get.mockReset()
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('v0.3 buyer copy for an auto full refund', () => {
  it('uses the consent predicate for a seller full refund to the buyer', () => {
    const next = summary({ role: 'buyer', from: 'seller', allocation: refund })
    expect(maySignWithoutAsking({
      trade: next.trade,
      proposal: next.trade.proposals[0]!,
      role: 'buyer',
      live: { now, fundsExpireAt: now + 30 * 86_400 },
    })).toBe(true)
    const partial = summary({ role: 'buyer', from: 'seller', allocation: split })
    expect(maySignWithoutAsking({
      trade: partial.trade,
      proposal: partial.trade.proposals[0]!,
      role: 'buyer',
      live: { now, fundsExpireAt: now + 30 * 86_400 },
    })).toBe(false)
  })

  it('shows no-action copy and no buttons for a full refund, including before approval', async () => {
    const next = summary({ role: 'buyer', from: 'seller', allocation: refund })
    desk.get.mockResolvedValue(next)
    runtime.trades = [next]
    const copy = viewerCopy('buyer', viewerStateOf(next))
    expect(copy.status).toBe('The seller refunded you in full. No action needed.')
    expect(copy.stage.turn).toBe('none')
    renderTrade()
    expect((await screen.findAllByText('The seller refunded you in full. No action needed.')).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: /agree/i })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Say no' })).toBeNull()
    expect(screen.queryByText(/Review and approve/)).toBeNull()
    cleanup()
    render(
      <BtcPriceProvider>
        <MemoryRouter>
          <V03TradesList />
        </MemoryRouter>
      </BtcPriceProvider>,
    )
    expect(await screen.findByText(/The seller refunded you in full. No action needed./)).toBeTruthy()
    expect(screen.queryByText(/Review and approve/)).toBeNull()
  })

  it('does not say the buyer approved after the auto co-sign', async () => {
    const next = summary({ role: 'buyer', from: 'seller', allocation: refund, approved: true })
    desk.get.mockResolvedValue(next)
    const copy = viewerCopy('buyer', viewerStateOf(next))
    expect(copy.status).toBe('Full refund on its way. No action needed.')
    expect(copy.status).not.toMatch(/approved/i)
    renderTrade()
    expect((await screen.findAllByText('Full refund on its way. No action needed.')).length).toBeGreaterThan(0)
    expect(screen.queryByText('Approved. Waiting for the contract.')).toBeNull()
    expect(screen.queryByRole('button', { name: /agree/i })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Say no' })).toBeNull()
  })

  it('keeps the approve or reject prompt for a partial split', async () => {
    const next = summary({ role: 'buyer', from: 'seller', allocation: split })
    desk.get.mockResolvedValue(next)
    const copy = viewerCopy('buyer', viewerStateOf(next))
    expect(copy.status).toBe('The seller asks to split the money')
    renderTrade()
    expect(await screen.findByText('The seller asks to split the money')).toBeTruthy()
    expect(screen.getByRole('button', { name: /agree/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Say no' })).toBeTruthy()
  })

  it('leaves seller copy unchanged when the buyer asks for a refund', () => {
    const next = summary({ role: 'seller', from: 'buyer', allocation: refund })
    const copy = viewerCopy('seller', viewerStateOf(next))
    expect(copy.status).toBe('The buyer asks to cancel')
  })
})
