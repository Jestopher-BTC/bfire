/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { BtcPriceProvider } from '../../src/state/BtcPrice'
import { V03TradeScreen } from '../../src/components/v03/TradeScreen'
import { addFundsHelpWords, amendOverCapWords, TOP_UP_UPDATE_REQUIRED, topUpPreviewWords } from '../../src/components/v03/words'
import { setV03TradesEnabled } from '../../src/lib/v03Trades'
import { OPERATOR_PINS } from '../../src/ark/bondEscrow1/pins'
import { BOND_ESCROW_1, bondEscrow1 } from '../../src/ark/bondEscrow1/terms'
import type { TradeSummary } from '../../src/state/v03/desk'
import type { Event as NostrEvent } from 'nostr-tools/pure'

const desk = {
  get: vi.fn(),
  propose: vi.fn(),
  approve: vi.fn(),
  previewTopUp: vi.fn(),
  completeTopUp: vi.fn(),
  withdrawTopUp: vi.fn(),
  reject: vi.fn(),
  release: vi.fn(),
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
      live: async () => ({ operator: { unilateralExitDelay: 2048, signerPubkey: OPERATOR_PINS.mutinynet[0]!.operatorKey, network: 'mutinynet', dust: 330 }, now: Math.floor(Date.now() / 1000) }),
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

function lockedSummary(role: 'buyer' | 'seller', topUpSupported: boolean): TradeSummary {
  return {
    topUpSupported,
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
        amendError: bondEscrow1.amendError.bind(bondEscrow1),
        liveAmendError: () => null,
        allocationError: () => null,
        release: () => ({ buyer: 1000, seller: 6000 }),
        refund: () => ({ buyer: 6000, seller: 1000 }),
        deadline: () => params.deadline,
        lastLockTime: () => params.deadline - 86_400,
      },
      agreement: {
        bf: '0.3',
        offer: 'aa'.repeat(32),
        listing: { id: 'ab'.repeat(32), address: `30402:${'33'.repeat(32)}:v03-camera` },
        price: 5000,
        contract: BOND_ESCROW_1,
        params,
        buyer: { key: '77'.repeat(32), contract: {} },
        seller: { key: '66'.repeat(32), contract: {} },
        ext: {},
      },
      hash: 'cc'.repeat(32),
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
  desk.propose.mockReset()
  desk.previewTopUp.mockReset()
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('top-up trade screen', () => {
  it('asks for an update when the other app has not advertised add funds', async () => {
    desk.get.mockResolvedValue(lockedSummary('buyer', false))
    renderTrade()
    expect(await screen.findByText(TOP_UP_UPDATE_REQUIRED)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Review add funds' })).toBeNull()
  })

  it('offers Add funds when both apps support a top-up, and shows the preview before proposing', async () => {
    const user = userEvent.setup()
    desk.get.mockResolvedValue(lockedSummary('buyer', true))
    desk.previewTopUp.mockResolvedValue({ topUp: 2000, newPrice: 7000, newTotal: 9000, fee: 0, change: 0 })
    desk.propose.mockResolvedValue(undefined)
    renderTrade()
    expect(await screen.findByRole('button', { name: 'Review add funds' })).toBeTruthy()
    expect(screen.queryByText(TOP_UP_UPDATE_REQUIRED)).toBeNull()
    await user.type(screen.getByLabelText('Amount to add in sats'), '2000')
    await user.click(screen.getByRole('button', { name: 'Review add funds' }))
    expect(await screen.findByText(/You add 2000 sats. New price: 7000 sats. New total locked: 9000 sats. Fee: 0 sats. Change: 0 sats./)).toBeTruthy()
    expect(desk.propose).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Add funds' }))
    expect(desk.propose).toHaveBeenCalledWith('aa'.repeat(32), { amend: { price: 7000, topUp: 2000 } })
  })

  it('offers Add funds from the over-cap line when both apps support a top-up', async () => {
    const user = userEvent.setup()
    desk.get.mockResolvedValue(lockedSummary('seller', true))
    renderTrade()
    expect(await screen.findByText('Change the terms')).toBeTruthy()
    await user.type(screen.getByLabelText('New price in sats'), '7000')
    await user.click(screen.getByRole('button', { name: 'Review this change' }))
    expect(await screen.findByText(/That's more than the deposit can cover. Add funds to raise the price/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add funds' })).toBeTruthy()
  })

  it('uses the update notice on the over-cap line when the other app cannot add funds', async () => {
    const user = userEvent.setup()
    desk.get.mockResolvedValue(lockedSummary('buyer', false))
    renderTrade()
    expect(await screen.findByText('Change the terms')).toBeTruthy()
    await user.type(screen.getByLabelText('New price in sats'), '7000')
    await user.click(screen.getByRole('button', { name: 'Review this change' }))
    expect((await screen.findAllByText(TOP_UP_UPDATE_REQUIRED)).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: 'Add funds' })).toBeNull()
  })
})

describe('top-up copy', () => {
  it('names Add funds and the update notice', () => {
    expect(TOP_UP_UPDATE_REQUIRED).toBe("The other side's app needs an update to add funds")
    expect(amendOverCapWords({ role: 'buyer', maxMove: 670, canAddFunds: true })).toMatch(/Add funds/)
    expect(amendOverCapWords({ role: 'seller', maxMove: 670, canAddFunds: false })).toBe(TOP_UP_UPDATE_REQUIRED)
    expect(addFundsHelpWords('buyer')).toMatch(/You add/)
    expect(topUpPreviewWords({ role: 'seller', topUp: 2000, newPrice: 7000, newTotal: 9000, fee: 0, change: null })).toMatch(/The buyer adds 2000/)
  })
})
