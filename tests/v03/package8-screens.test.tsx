/**
 * @vitest-environment jsdom
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { BtcPriceProvider } from '../../src/state/BtcPrice'
import { V03TradeScreen } from '../../src/components/v03/TradeScreen'
import { V03TradesList } from '../../src/components/v03/TradesList'
import { BitcoinPayoutHook } from '../../src/components/v03/BitcoinPayoutHook'
import { setV03TradesEnabled } from '../../src/lib/v03Trades'
import { OPERATOR_PINS } from '../../src/ark/bondEscrow1/pins'
import { BOND_ESCROW_1 } from '../../src/ark/bondEscrow1/terms'
import type { TradeSummary } from '../../src/state/v03/desk'
import type { Event as NostrEvent } from 'nostr-tools/pure'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')

const desk = {
  get: vi.fn(),
  list: vi.fn(async () => []),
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
  feeWallet: vi.fn(),
  payoutDeadline: vi.fn(),
  feeStatus: vi.fn(),
  canDefend: vi.fn(),
  leaveArkade: vi.fn(),
  raiseFeeCap: vi.fn(),
  sendFeeCoins: vi.fn(),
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

function summary(partial: Partial<TradeSummary['record']> & { state?: TradeSummary['trade']['state'] }): TradeSummary {
  return {
    record: {
      v: 1,
      id: 'aa'.repeat(32),
      role: 'buyer',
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
      place: partial.place ?? { kind: 'locked', agreementHash: 'cc'.repeat(32), txid: 'dd'.repeat(32) },
      fees: {},
      lookAt: 0,
      slowAt: 0,
      fault: partial.fault,
      operatorAway: partial.operatorAway,
      feeAsk: partial.feeAsk,
      opened: true,
      terms: {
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
    },
    trade: {
      id: 'aa'.repeat(32),
      state: partial.state ?? 'locked',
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
  runtime.trades = []
  desk.get.mockReset()
  desk.feeWallet.mockReset()
  desk.payoutDeadline.mockReset()
  desk.feeStatus.mockReset()
  desk.leaveArkade.mockReset()
  desk.raiseFeeCap.mockReset()
  desk.sendFeeCoins.mockReset()
  desk.feeWallet.mockResolvedValue({ address: 'tb1qfee', balance: 20_000, confirmed: 20_000 })
  desk.payoutDeadline.mockResolvedValue({ kind: 'ready', at: now + 3600, fallbackOpen: false, text: 'Sign the payout before later' })
  desk.feeStatus.mockResolvedValue({ limit: 3_500, cap: null, total: 7_000 })
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('package 8 screens', () => {
  it('break: the trade screen hides Change the terms when the output is on Bitcoin', async () => {
    desk.get.mockResolvedValue(summary({ place: { kind: 'published', agreementHash: 'cc'.repeat(32), txid: 'dd'.repeat(32) } }))
    renderTrade()
    expect(await screen.findByText(/The funds are on Bitcoin. The terms cannot change/)).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Change the terms' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Release' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ask for a refund' })).toBeTruthy()
  })

  it('break: a payout signature shows both amounts, the last safe time, and that it is final', async () => {
    const user = userEvent.setup()
    desk.get.mockResolvedValue(summary({ place: { kind: 'published', agreementHash: 'cc'.repeat(32), txid: 'dd'.repeat(32) } }))
    renderTrade()
    const release = await screen.findByRole('button', { name: 'Release' })
    await waitFor(() => expect(release).toHaveProperty('disabled', false))
    await user.click(release)
    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toMatch(/This signature is final/)
    expect(dialog.textContent).toMatch(/You get/)
    expect(dialog.textContent).toMatch(/The seller gets/)
    expect(dialog.textContent).toMatch(/Last safe time/)
  })

  it('break: Leave Arkade stays off until the fee wallet has confirmed coins', async () => {
    desk.feeWallet.mockResolvedValue({ address: 'tb1qfee', balance: 9_000, confirmed: 0 })
    const locked = summary({ place: { kind: 'locked', agreementHash: 'cc'.repeat(32), txid: 'dd'.repeat(32) }, operatorAway: now - 3_601 })
    render(
      <BtcPriceProvider>
        <BitcoinPayoutHook record={locked.record} />
      </BtcPriceProvider>,
    )
    const button = await screen.findByRole('button', { name: 'Leave Arkade' })
    expect(button).toHaveProperty('disabled', true)
    expect(screen.getByText(/cannot be undone/)).toBeTruthy()
    expect(screen.getByText(/ends all settlements inside Arkade/)).toBeTruthy()
    expect(screen.getByText(/The operator is gone/)).toBeTruthy()
  })

  it('break: the fee wallet asks for 20,000 sats in three payments, and refuses to empty while a trade is locked', async () => {
    const locked = summary({ place: { kind: 'locked', agreementHash: 'cc'.repeat(32), txid: 'dd'.repeat(32) } })
    runtime.trades = [locked]
    render(
      <BtcPriceProvider>
        <MemoryRouter>
          <V03TradesList />
        </MemoryRouter>
      </BtcPriceProvider>,
    )
    expect(await screen.findByText(/20,000 sats or more in total, in three separate payments/)).toBeTruthy()
    expect(screen.getByText(/only confirmed coins can pay/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Empty the fee wallet' })).toHaveProperty('disabled', true)
    expect(desk.sendFeeCoins).not.toHaveBeenCalled()
  })

  it('break: the 3-second trade load does not ask the explorer', () => {
    const source = readFileSync(join(root, 'src/components/v03/TradeScreen.tsx'), 'utf8')
    const load = source.slice(source.indexOf('async function load()'), source.indexOf('const timer = window.setInterval(() => void load(), 3_000)'))
    expect(load).toMatch(/desk\.get/)
    expect(load).not.toMatch(/feeWallet|payoutDeadline/)
    expect(source).toMatch(/FEE_WALLET_REFRESH_MS/)
  })
})
