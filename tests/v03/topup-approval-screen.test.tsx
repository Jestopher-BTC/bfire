/**
 * @vitest-environment jsdom
 * Seller screen while a top-up approval is outstanding.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { BtcPriceProvider } from '../../src/state/BtcPrice'
import { V03TradeScreen } from '../../src/components/v03/TradeScreen'
import { whenWords } from '../../src/components/v03/words'
import { setV03TradesEnabled } from '../../src/lib/v03Trades'
import { OPERATOR_PINS } from '../../src/ark/bondEscrow1/pins'
import { BOND_ESCROW_1, bondEscrow1, bondParams } from '../../src/ark/bondEscrow1/terms'
import { topUpExpiresAt } from '../../src/ark/bondEscrow1/transactions'
import type { TradeSummary } from '../../src/state/v03/desk'
import type { Agreement } from '../../src/protocol/v03/types'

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

vi.mock('../../src/state/BtcPrice', async (original) => ({
  ...(await original<typeof import('../../src/state/BtcPrice')>()),
  useBtcPrice: () => ({ usdPerBtc: null }),
  BtcPriceProvider: ({ children }: { children: unknown }) => children,
}))
vi.mock('../../src/components/v03/runtime', () => ({ useV03: () => runtime }))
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
vi.mock('../../src/nostr/relayList', () => ({ activeRelays: () => ['wss://relay.example'] }))

const pin = OPERATOR_PINS.mutinynet[0]!
const now = Math.floor(Date.now() / 1000)
const params = {
  network: 'mutinynet' as const, operator: pin.operator, operatorKey: pin.operatorKey, exitDelay: 2048,
  buyerDeposit: 50_000, sellerDeposit: 100_000, deadline: now + 7 * 86_400, advance: 0, fallback: pin.fallback,
}

function agreement(price: number, buyerDeposit: number): Agreement {
  return {
    bf: '0.3', offer: 'aa'.repeat(32), listing: { id: 'ab'.repeat(32), address: `30402:${'33'.repeat(32)}:v03-camera` },
    price, contract: BOND_ESCROW_1, params: { ...params, buyerDeposit },
    buyer: { key: '77'.repeat(32), contract: {} }, seller: { key: '66'.repeat(32), contract: {} }, ext: {},
  }
}

function summary(signed: boolean): TradeSummary {
  const current = agreement(100_000, 50_000)
  const next = agreement(120_000, 50_000)
  const proposalId = 'bb'.repeat(32)
  return {
    record: {
      v: 1, id: 'aa'.repeat(32), role: 'seller', peer: '77'.repeat(32), relays: ['wss://relay.example'],
      tradeKeyName: 'trade', contractKeyName: 'contract', listing: {
        id: 'ab'.repeat(32), pubkey: '33'.repeat(32), created_at: now, kind: 30402,
        tags: [['d', 'v03-camera'], ['title', 'v0.3 camera'], ['price', '100000', 'sats']],
        content: '', sig: '55'.repeat(64),
      },
      sent: [], received: signed ? [{
        id: 'cc'.repeat(32), author: '66'.repeat(32), recipient: '77'.repeat(32), createdAt: now,
        type: 'approve', trade: 'aa'.repeat(32), re: proposalId, body: { contract: { tx: 'dd'.repeat(32) } },
      }] : [],
      lockApproved: true, terms: current, attempts: [], fallbacks: {},
      place: { kind: 'locked', agreementHash: 'cc'.repeat(32), txid: 'dd'.repeat(32) },
      fees: {}, lookAt: 0, slowAt: 0, opened: true,
    },
    trade: {
      id: 'aa'.repeat(32), state: 'locked', reason: null,
      offer: {
        listing: { id: 'ab'.repeat(32), address: `30402:${'33'.repeat(32)}:v03-camera` },
        price: 100_000, contract: BOND_ESCROW_1, params, buyer: { key: '77'.repeat(32), contract: {} },
        ext: {}, expires: now + 3600, relays: ['wss://relay.example'],
      },
      profile: { ...bondEscrow1, termsError: () => null },
      agreement: current, hash: null, baseId: 'aa'.repeat(32), conflict: false, unknownTerms: false,
      proposals: [{
        id: proposalId, from: 'buyer',
        action: { kind: 'amend', next, nextHash: 'ee'.repeat(32), topUp: 20_000 },
        approved: true, rejected: false,
        message: { id: proposalId, author: '77'.repeat(32), recipient: '66'.repeat(32), createdAt: now, type: 'propose', trade: 'aa'.repeat(32), re: 'aa'.repeat(32), body: {} },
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
  desk.get.mockReset()
  desk.reject.mockReset()
})
afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('seller top-up approval screen', () => {
  it('shows when the approval ends and lets the seller withdraw it', async () => {
    const view = summary(true)
    desk.get.mockResolvedValue(view)
    desk.reject.mockResolvedValue(undefined)
    renderTrade()
    const until = topUpExpiresAt(now, bondParams(view.trade.agreement!).deadline)
    expect(await screen.findByText(`Approval open until ${whenWords(until)}`)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Withdraw' }))
    expect(desk.reject).toHaveBeenCalledWith(view.record.id, view.trade.proposals[0]!.id)
  })

  it('still shows Withdraw before the seller signature is on the trade', async () => {
    desk.get.mockResolvedValue(summary(false))
    renderTrade()
    expect(await screen.findByRole('button', { name: 'Withdraw' })).toBeTruthy()
    expect(screen.queryByText(/Approval open until/)).toBeNull()
  })
})
