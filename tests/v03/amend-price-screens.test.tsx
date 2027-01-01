/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { BtcPriceProvider } from '../../src/state/BtcPrice'
import { V03TradeScreen } from '../../src/components/v03/TradeScreen'
import { setV03TradesEnabled } from '../../src/lib/v03Trades'
import { OPERATOR_PINS } from '../../src/ark/bondEscrow1/pins'
import { BOND_ESCROW_1, bondEscrow1 } from '../../src/ark/bondEscrow1/terms'
import { amendOverCapWords, amendPreviewWords, TOP_UP_UPDATE_REQUIRED } from '../../src/components/v03/words'
import type { TradeSummary } from '../../src/state/v03/desk'
import type { Event as NostrEvent } from 'nostr-tools/pure'
import type { Agreement } from '../../src/protocol/v03/types'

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
const PRICE = 40_694
const DEPOSIT = 40_694

function params(buyerDeposit = DEPOSIT) {
  return {
    network: 'mutinynet' as const,
    operator: pin.operator,
    operatorKey: pin.operatorKey,
    exitDelay: 2048,
    buyerDeposit,
    sellerDeposit: 40_694,
    deadline: now + 7 * 86_400,
    advance: 0,
    fallback: pin.fallback,
  }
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
      ['price', String(PRICE), 'sats'],
      ['expiration', String(now + 86_400)],
      ['bf', '0.3', '44'.repeat(32)],
      ['relays', 'wss://relay.example'],
      ['contract', BOND_ESCROW_1, JSON.stringify({
        network: 'mutinynet',
        operator: pin.operator,
        buyerDeposit: DEPOSIT,
        sellerDeposit: 40_694,
        window: 7 * 86_400,
        fallback: pin.fallback,
      })],
    ],
    content: '',
    sig: '55'.repeat(64),
  }
}

function agreement(price = PRICE, buyerDeposit = DEPOSIT): Agreement {
  return {
    bf: '0.3',
    offer: 'aa'.repeat(32),
    listing: { id: 'ab'.repeat(32), address: `30402:${'33'.repeat(32)}:v03-camera` },
    price,
    contract: BOND_ESCROW_1,
    params: params(buyerDeposit),
    buyer: { key: '77'.repeat(32), contract: {} },
    seller: { key: '66'.repeat(32), contract: {} },
    ext: {},
  }
}

function summary(role: 'buyer' | 'seller', extra: { incoming?: boolean; price?: number; deposit?: number } = {}): TradeSummary {
  const price = extra.price ?? PRICE
  const deposit = extra.deposit ?? DEPOSIT
  const current = agreement(price, deposit)
  const next = agreement(price + 5_000, deposit - 5_000)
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
      terms: agreement(),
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
        price: PRICE,
        contract: BOND_ESCROW_1,
        params: params(),
        buyer: { key: '77'.repeat(32), contract: {} },
        ext: {},
        expires: now + 3600,
        relays: ['wss://relay.example'],
      },
      profile: {
        ...bondEscrow1,
        termsError: () => null,
      },
      agreement: current,
      hash: null,
      baseId: 'aa'.repeat(32),
      conflict: false,
      unknownTerms: false,
      proposals: extra.incoming ? [{
        id: 'bb'.repeat(32),
        from: role === 'buyer' ? 'seller' : 'buyer',
        action: { kind: 'amend', next, nextHash: 'ee'.repeat(32) },
        approved: false,
        rejected: false,
        message: { id: 'bb'.repeat(32), author: '66'.repeat(32), recipient: '77'.repeat(32), createdAt: now, type: 'propose', trade: 'aa'.repeat(32), re: 'aa'.repeat(32), body: {} },
      }] : [],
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
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('locked price amendment form', () => {
  it('fills the deposit from the price and shows the buyer preview', async () => {
    const user = userEvent.setup()
    desk.get.mockResolvedValue(summary('buyer'))
    renderTrade()
    expect(await screen.findByRole('heading', { name: 'Change the terms' })).toBeTruthy()
    await user.type(screen.getByLabelText('New price in sats'), '45694')
    expect((screen.getByLabelText('New deposit in sats') as HTMLInputElement).value).toBe('35694')
    expect(screen.getByText(amendPreviewWords('buyer', 45_694, 35_694))).toBeTruthy()
    expect(screen.getByText(/To add shipping, raise the price/)).toBeTruthy()
  })

  it('shows the seller preview and the incoming proposal values', async () => {
    const user = userEvent.setup()
    desk.get.mockResolvedValue(summary('seller', { incoming: true }))
    renderTrade()
    expect(await screen.findByText(new RegExp(amendPreviewWords('seller', 45_694, 35_694)))).toBeTruthy()
    await user.type(screen.getByLabelText('New price in sats'), '35694')
    expect((screen.getByLabelText('New buyer deposit in sats') as HTMLInputElement).value).toBe('45694')
    expect(screen.getByText(amendPreviewWords('seller', 35_694, 45_694))).toBeTruthy()
  })

  it('shows the over-cap error and does not propose', async () => {
    const user = userEvent.setup()
    desk.get.mockResolvedValue(summary('buyer'))
    renderTrade()
    expect(await screen.findByLabelText('New price in sats')).toBeTruthy()
    await user.type(screen.getByLabelText('New price in sats'), '61042')
    await user.click(screen.getByRole('button', { name: 'Review this change' }))
    expect(screen.getAllByText(TOP_UP_UPDATE_REQUIRED).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: 'Add funds' })).toBeNull()
    expect(desk.propose).not.toHaveBeenCalled()
  })

  it('offers Add funds from the over-cap line when both apps support a top-up', async () => {
    const user = userEvent.setup()
    desk.get.mockResolvedValue({ ...summary('buyer'), topUpSupported: true })
    renderTrade()
    expect(await screen.findByLabelText('New price in sats')).toBeTruthy()
    await user.type(screen.getByLabelText('New price in sats'), '61042')
    await user.click(screen.getByRole('button', { name: 'Review this change' }))
    expect(screen.getByText(amendOverCapWords({ role: 'buyer', maxMove: 20_347, canAddFunds: true }))).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add funds' })).toBeTruthy()
    expect(desk.propose).not.toHaveBeenCalled()
  })

  it('lets a matched raise at the cap open the confirm dialog', async () => {
    const user = userEvent.setup()
    desk.get.mockResolvedValue(summary('buyer'))
    renderTrade()
    expect(await screen.findByLabelText('New price in sats')).toBeTruthy()
    await user.type(screen.getByLabelText('New price in sats'), '61041')
    expect(screen.getByText(amendPreviewWords('buyer', 61_041, 20_347))).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Review this change' }))
    expect(screen.getByText('Propose this change')).toBeTruthy()
    expect(screen.queryByText(amendOverCapWords({ role: 'buyer', maxMove: 20_347, canAddFunds: true }))).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add funds' })).toBeNull()
  })
})
