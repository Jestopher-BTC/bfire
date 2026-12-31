/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { BtcPriceProvider } from '../../src/state/BtcPrice'
import { TermsCard } from '../../src/components/v03/TermsCard'
import { V03TradeScreen } from '../../src/components/v03/TradeScreen'
import { V03ItemOffer } from '../../src/components/v03/ItemOffer'
import { BackupPanel } from '../../src/components/v03/BackupPanel'
import { BitcoinPayoutHook } from '../../src/components/v03/BitcoinPayoutHook'
import { lastSafeLockWords } from '../../src/components/v03/words'
import { setV03TradesEnabled } from '../../src/lib/v03Trades'
import { OPERATOR_PINS } from '../../src/ark/bondEscrow1/pins'
import { BOND_ESCROW_1 } from '../../src/ark/bondEscrow1/terms'
import type { TradeSummary } from '../../src/state/v03/desk'
import type { Listing } from '../../src/types'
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
  feeWallet: vi.fn(async () => null),
  payoutDeadline: vi.fn(async () => null),
  feeStatus: vi.fn(async () => null),
  canDefend: vi.fn(async () => false),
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

function listing(): Listing {
  const event = listingEvent()
  return {
    id: `${event.pubkey}:v03-camera`,
    d: 'v03-camera',
    pubkey: event.pubkey,
    title: 'v0.3 camera',
    summary: 'camera',
    description: 'camera',
    priceSats: 5000,
    bondRatio: 1,
    timeoutSec: 3600,
    geohash: '',
    location: '',
    image: '',
    images: [],
    category: 'goods',
    status: 'active',
    createdAt: now,
    event,
    sample: false,
  } as Listing
}

function summary(partial: Partial<TradeSummary['record']> & { state?: TradeSummary['trade']['state']; lockApproved?: boolean; role?: 'buyer' | 'seller' }): TradeSummary {
  const role = partial.role ?? 'buyer'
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
      lockApproved: partial.lockApproved ?? true,
      attempts: [],
      fallbacks: {},
      place: partial.place ?? { kind: 'none' },
      fees: {},
      lookAt: 0,
      slowAt: 0,
      fault: partial.fault,
      restored: partial.restored,
      opened: true,
    },
    trade: {
      id: 'aa'.repeat(32),
      state: partial.state ?? 'offered',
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
      agreement: partial.state === 'locked' || partial.state === 'accepted' ? {
        bf: '0.3',
        offer: 'aa'.repeat(32),
        listing: { id: 'ab'.repeat(32), address: `30402:${'33'.repeat(32)}:v03-camera` },
        price: 5000,
        contract: BOND_ESCROW_1,
        params,
        buyer: { key: '77'.repeat(32), contract: {} },
        seller: { key: '66'.repeat(32), contract: {} },
        ext: {},
      } : null,
      hash: null,
      baseId: 'aa'.repeat(32),
      conflict: false,
      unknownTerms: false,
      proposals: partial.state === 'locked' ? [{
        id: 'bb'.repeat(32),
        from: 'seller',
        action: { kind: 'settle', allocation: { buyer: 6000, seller: 1000 } },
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
  runtime.backupNeeded = false
  runtime.restoring = false
  desk.get.mockReset()
  desk.accept.mockReset()
  desk.approveLock.mockReset()
  desk.approve.mockReset()
  desk.offer.mockReset()
  desk.feeWallet.mockReset()
  desk.payoutDeadline.mockReset()
  desk.feeStatus.mockReset()
  desk.feeWallet.mockResolvedValue(null)
  desk.payoutDeadline.mockResolvedValue(null)
  desk.feeStatus.mockResolvedValue(null)
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('package 6 screens', () => {
  it('shows the last safe time in plain words', () => {
    const last = params.deadline - 86_400
    expect(lastSafeLockWords(last, now)).toMatch(/The last safe time to lock is/)
    render(
      <BtcPriceProvider>
        <TermsCard terms={{ price: 5000, params }} role="buyer" now={now} />
      </BtcPriceProvider>,
    )
    expect(screen.getByText(/The last safe time to lock is/)).toBeTruthy()
    expect(screen.getAllByText(/all locked funds go to the fallback/).length).toBeGreaterThan(0)
  })

  it('does not send an offer until the terms are shown', async () => {
    const user = userEvent.setup()
    render(
      <BtcPriceProvider>
        <MemoryRouter>
          <V03ItemOffer listing={listing()} fallback={<p>v0.2 offer</p>} />
        </MemoryRouter>
      </BtcPriceProvider>,
    )
    expect(screen.queryByText('Check these terms before you offer')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Review the terms' }))
    expect(await screen.findByText('Check these terms before you offer')).toBeTruthy()
    expect(desk.offer).not.toHaveBeenCalled()
    desk.offer.mockResolvedValue('aa'.repeat(32))
    await user.click(screen.getByRole('button', { name: 'Send this offer' }))
    expect(desk.offer).toHaveBeenCalledOnce()
  })

  it('does not accept until the seller reviews the terms', async () => {
    const user = userEvent.setup()
    desk.get.mockResolvedValue(summary({ role: 'seller', state: 'offered' }))
    renderTrade()
    expect(await screen.findByRole('button', { name: 'Review the terms' })).toBeTruthy()
    expect(desk.accept).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Review the terms' }))
    expect(screen.getByText('Check these terms before you accept')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Accept these terms' }))
    expect(desk.accept).toHaveBeenCalledOnce()
  })

  it('asks the buyer again when lockApproved is false', async () => {
    const user = userEvent.setup()
    desk.get.mockResolvedValue(summary({ role: 'buyer', state: 'accepted', lockApproved: false }))
    renderTrade()
    expect(await screen.findByText(/answered after the offer expired/)).toBeTruthy()
    expect(desk.approveLock).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Review the terms again' }))
    await user.click(screen.getByRole('button', { name: 'I still agree to lock' }))
    expect(desk.approveLock).toHaveBeenCalledOnce()
  })

  it('shows record.fault in plain words', async () => {
    desk.get.mockResolvedValue(summary({ role: 'buyer', state: 'accepted', fault: 'The operator did not answer' }))
    renderTrade()
    expect(await screen.findByText(/This trade has a problem: The operator did not answer/)).toBeTruthy()
  })

  it('does not approve a proposal until the amounts are shown', async () => {
    const user = userEvent.setup()
    desk.get.mockResolvedValue(summary({ role: 'buyer', state: 'locked', place: { kind: 'locked', agreementHash: 'cc'.repeat(32), txid: 'dd'.repeat(32) } }))
    renderTrade()
    expect(await screen.findByText(/This settlement ends the trade/)).toBeTruthy()
    expect(desk.approve).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Review and approve' }))
    expect(screen.getByText('Approve this proposal')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Approve' }))
    expect(desk.approve).toHaveBeenCalledOnce()
  })

  it('asks for a new backup after a lock', async () => {
    runtime.backupNeeded = true
    desk.get.mockResolvedValue(summary({ role: 'buyer', state: 'locked', place: { kind: 'locked', agreementHash: 'cc'.repeat(32), txid: 'dd'.repeat(32) } }))
    renderTrade()
    expect(await screen.findByText('v0.3 backup and restore')).toBeTruthy()
    // The effect can run after the panel shows.
    await waitFor(() => expect(runtime.markBackupNeeded).toHaveBeenCalled())
  })

  it('starts restore and then calls endRestore', async () => {
    const user = userEvent.setup()
    runtime.restoring = true
    render(<BackupPanel />)
    await user.click(screen.getByRole('button', { name: 'Restore from this seed' }))
    expect(runtime.restoreFromSeed).toHaveBeenCalledOnce()
    await user.click(screen.getByRole('button', { name: 'Finish restore' }))
    expect(runtime.finishRestore).toHaveBeenCalledOnce()
  })

  it('shows the Bitcoin payout screen when the output is on Bitcoin', async () => {
    const published = summary({
      state: 'locked',
      place: { kind: 'published', agreementHash: 'cc'.repeat(32), txid: 'dd'.repeat(32) },
    })
    published.record.terms = published.trade.agreement
    render(
      <BtcPriceProvider>
        <BitcoinPayoutHook record={published.record} />
      </BtcPriceProvider>,
    )
    expect(await screen.findByText(/A payout signature is final/)).toBeTruthy()
    expect(screen.queryByText(/not in this version yet/)).toBeNull()
  })
})
