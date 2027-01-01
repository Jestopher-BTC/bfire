/**
 * @vitest-environment jsdom
 * Proof tests for PR #173 at 2301348. These fail on that commit and should pass after the findings are fixed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { BtcPriceProvider } from '../../src/state/BtcPrice'
import { V03TradeScreen } from '../../src/components/v03/TradeScreen'
import { OPERATOR_PINS } from '../../src/ark/bondEscrow1/pins'
import { BOND_ESCROW_1 } from '../../src/ark/bondEscrow1/terms'
import type { TradeSummary } from '../../src/state/v03/desk'
import type { Event as NostrEvent } from 'nostr-tools/pure'

const desk = {
  get: vi.fn(), offer: vi.fn(), accept: vi.fn(), approveLock: vi.fn(), reject: vi.fn(),
  release: vi.fn(), propose: vi.fn(), approve: vi.fn(), send: vi.fn(), open: vi.fn(async () => {}),
}
const runtime = {
  desk, trades: [] as TradeSummary[], fault: '', restoring: false, backupNeeded: false,
  user: '11'.repeat(32), seedHex: '22'.repeat(32), relays: ['wss://relay.example'],
  refresh: vi.fn(async () => {}), markBackupNeeded: vi.fn(), clearBackupNeeded: vi.fn(),
  saveBackup: vi.fn(async () => '{}'), restoreBackup: vi.fn(async () => {}), restoreFromSeed: vi.fn(async () => {}),
  finishRestore: vi.fn(async () => {}), cancelRestore: vi.fn(async () => {}),
}
/** The live price decides between dollars and sats. Fix it, so that the result does not depend on the network. */
vi.mock('../../src/state/BtcPrice', async (original) => ({
  ...(await original<typeof import('../../src/state/BtcPrice')>()),
  useBtcPrice: () => ({ usdPerBtc: null }),
  BtcPriceProvider: ({ children }: { children: unknown }) => children,
}))

vi.mock('../../src/components/v03/runtime', () => ({ useV03: () => runtime }))
vi.mock('../../src/nostr/relays', async (original) => ({
  ...(await original<typeof import('../../src/nostr/relays')>()),
  currentRelayPool: () => ({ listConnectionStatus: () => new Map([['wss://relay.example', true]]) }),
}))

const pin = OPERATOR_PINS.mutinynet[0]!
const now = Math.floor(Date.now() / 1000)
const params = {
  network: 'mutinynet', operator: pin.operator, operatorKey: pin.operatorKey, exitDelay: 2048,
  buyerDeposit: 50_000, sellerDeposit: 100_000, deadline: now + 7 * 86_400, advance: 0, fallback: pin.fallback,
}

function listingEvent(): NostrEvent {
  return {
    id: 'ab'.repeat(32), pubkey: '33'.repeat(32), created_at: now, kind: 30402,
    tags: [['d', 'v03-camera'], ['title', 'Secret camera'], ['price', '100000', 'sat']],
    content: '', sig: '55'.repeat(64),
  }
}

function publishedBuyer(): TradeSummary {
  return {
    record: {
      v: 1, id: 'aa'.repeat(32), role: 'buyer', peer: '66'.repeat(32), relays: ['wss://relay.example'],
      tradeKeyName: 'trade', contractKeyName: 'contract', listing: listingEvent(), sent: [], received: [],
      lockApproved: true, attempts: [], fallbacks: {},
      place: { kind: 'published', agreementHash: 'cc'.repeat(32), txid: 'dd'.repeat(32) },
      fees: {}, lookAt: 0, slowAt: 0, opened: true,
    },
    trade: {
      id: 'aa'.repeat(32), state: 'locked', reason: null,
      offer: {
        listing: { id: 'ab'.repeat(32), address: `30402:${'33'.repeat(32)}:v03-camera` },
        price: 100_000, contract: BOND_ESCROW_1, params, buyer: { key: '77'.repeat(32), contract: {} },
        ext: {}, expires: now + 3600, relays: ['wss://relay.example'],
      },
      profile: {
        id: BOND_ESCROW_1, amendableParams: ['buyerDeposit', 'deadline', 'advance'],
        termsError: () => null, offerError: () => null, amendError: () => null, liveAmendError: () => null, allocationError: () => null,
        release: () => ({ buyer: 50_000, seller: 200_000 }), refund: () => ({ buyer: 150_000, seller: 100_000 }),
        deadline: () => params.deadline, lastLockTime: () => params.deadline - 86_400,
      },
      agreement: {
        bf: '0.3', offer: 'aa'.repeat(32), listing: { id: 'ab'.repeat(32), address: `30402:${'33'.repeat(32)}:v03-camera` },
        price: 100_000, contract: BOND_ESCROW_1, params,
        buyer: { key: '77'.repeat(32), contract: {} }, seller: { key: '66'.repeat(32), contract: {} }, ext: {},
      },
      hash: null, baseId: 'aa'.repeat(32), conflict: false, unknownTerms: false, proposals: [], locks: [],
    },
  } as unknown as TradeSummary
}

function lockedBuyerPlace(): TradeSummary {
  const base = publishedBuyer()
  return {
    ...base,
    record: { ...base.record, place: { kind: 'locked', agreementHash: 'cc'.repeat(32), txid: 'dd'.repeat(32) } },
    trade: {
      ...base.trade,
      agreement: { ...base.trade.agreement!, ext: { 'delivery/1': { method: 'meetup' } } },
      offer: { ...base.trade.offer, ext: { 'delivery/1': { method: 'meetup' } } },
    },
  }
}

beforeEach(() => {
  localStorage.clear()
  desk.get.mockReset()
  desk.release.mockReset()
})
afterEach(() => cleanup())

describe('PR 173 claim 1 on-bitcoin pay', () => {
  it('shows no pay or release button until the buyer says they have the item', async () => {
    const summary = publishedBuyer()
    runtime.trades = [summary]
    desk.get.mockResolvedValue(summary)
    render(
      <BtcPriceProvider>
        <MemoryRouter initialEntries={['/v03/' + 'aa'.repeat(32)]}>
          <Routes><Route path="/v03/:id" element={<V03TradeScreen />} /></Routes>
        </MemoryRouter>
      </BtcPriceProvider>,
    )
    await screen.findByRole('heading', { level: 1 })
    expect(screen.queryByRole('button', { name: /pay the seller/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /release/i })).toBeNull()
    expect(desk.release).not.toHaveBeenCalled()
  })
})

describe('PR 173 sticky action on the place step', () => {
  it('keeps the place send button in the trade action bar that the stylesheet sticks', async () => {
    const user = userEvent.setup()
    const summary = lockedBuyerPlace()
    runtime.trades = [summary]
    desk.get.mockResolvedValue(summary)
    render(
      <BtcPriceProvider>
        <MemoryRouter initialEntries={['/v03/' + 'aa'.repeat(32)]}>
          <Routes><Route path="/v03/:id" element={<V03TradeScreen />} /></Routes>
        </MemoryRouter>
      </BtcPriceProvider>,
    )
    await screen.findByRole('heading', { level: 1 })
    await user.type(screen.getByLabelText('Place and time'), 'Library')
    const send = screen.getByRole('button', { name: 'Send the place' })
    expect(send.closest('.v03-trade > .v03-actions')).toBeTruthy()
  })
})
