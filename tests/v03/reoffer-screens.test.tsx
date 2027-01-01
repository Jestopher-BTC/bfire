/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { BtcPriceProvider } from '../../src/state/BtcPrice'
import { V03TradeScreen } from '../../src/components/v03/TradeScreen'
import { V03ItemOffer } from '../../src/components/v03/ItemOffer'
import { setV03TradesEnabled } from '../../src/lib/v03Trades'
import { OPERATOR_PINS } from '../../src/ark/bondEscrow1/pins'
import { BOND_ESCROW_1 } from '../../src/ark/bondEscrow1/terms'
import { REOFFER_ASK, } from '../../src/protocol/v03/reoffer'
import type { TradeSummary } from '../../src/state/v03/desk'
import type { Listing } from '../../src/types'
import type { Event as NostrEvent } from 'nostr-tools/pure'
import { createTradeRumor } from '../../src/protocol/v03/transport'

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
  askReoffer: vi.fn(),
  agreeReoffer: vi.fn(),
  declineReoffer: vi.fn(),
  withdrawReoffer: vi.fn(),
  sendReofferRefund: vi.fn(),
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
        network: 'mutinynet', operator: pin.operator, buyerDeposit: 1000, sellerDeposit: 1000, window: 7 * 86_400, fallback: pin.fallback,
      })],
    ],
    content: '',
    sig: '55'.repeat(64),
  }
}

function listing(): Listing {
  const event = listingEvent()
  return {
    id: `${event.pubkey}:v03-camera`, d: 'v03-camera', pubkey: event.pubkey, title: 'v0.3 camera', summary: 'camera',
    description: 'camera', priceSats: 5000, bondRatio: 1, timeoutSec: 3600, geohash: '', location: '', image: '', images: [],
    category: 'goods', status: 'active', createdAt: now, event, sample: false,
  } as Listing
}

function lockedSummary(role: 'buyer' | 'seller', extra: Partial<TradeSummary['record']> = {}): TradeSummary {
  return {
    record: {
      v: 1, id: 'aa'.repeat(32), role, peer: role === 'buyer' ? '44'.repeat(32) : '77'.repeat(32),
      relays: ['wss://relay.example'], tradeKeyName: 'trade', contractKeyName: 'contract', listing: listingEvent(),
      sent: extra.sent ?? [], received: extra.received ?? [], lockApproved: true, attempts: [], fallbacks: {},
      place: { kind: 'locked', agreementHash: 'cc'.repeat(32), txid: 'dd'.repeat(32) }, fees: {}, lookAt: 0, slowAt: 0, opened: true,
    },
    trade: {
      id: 'aa'.repeat(32), state: 'locked', reason: null,
      offer: {
        listing: { id: 'ab'.repeat(32), address: `30402:${'33'.repeat(32)}:v03-camera` },
        price: 5000, contract: BOND_ESCROW_1, params,
        buyer: { key: '77'.repeat(32), contract: {} }, ext: {}, expires: now + 3600, relays: ['wss://relay.example'],
      },
      profile: {
        id: BOND_ESCROW_1, amendableParams: ['buyerDeposit', 'deadline', 'advance'],
        termsError: () => null, offerError: () => null, amendError: () => null, liveAmendError: () => null, allocationError: () => null,
        release: () => ({ buyer: 1000, seller: 6000 }), refund: () => ({ buyer: 6000, seller: 1000 }),
        deadline: () => params.deadline, lastLockTime: () => params.deadline - 86_400,
      },
      agreement: {
        bf: '0.3', offer: 'aa'.repeat(32), listing: { id: 'ab'.repeat(32), address: `30402:${'33'.repeat(32)}:v03-camera` },
        price: 5000, contract: BOND_ESCROW_1, params,
        buyer: { key: '77'.repeat(32), contract: {} }, seller: { key: '44'.repeat(32), contract: {} }, ext: {},
      },
      hash: 'cc'.repeat(32), baseId: 'aa'.repeat(32), conflict: false, unknownTerms: false, proposals: [], locks: [],
    },
  }
}

beforeEach(() => {
  localStorage.clear()
  setV03TradesEnabled(true)
  runtime.trades = []
  desk.get.mockReset()
  desk.askReoffer.mockReset()
  desk.agreeReoffer.mockReset()
  desk.declineReoffer.mockReset()
  desk.accept.mockReset()
  desk.offer.mockReset()
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('re-offer screens', () => {
  it('tells the seller what starting again means before the request is sent', async () => {
    const user = userEvent.setup()
    desk.get.mockResolvedValue(lockedSummary('seller'))
    render(
      <BtcPriceProvider>
        <MemoryRouter initialEntries={['/v03/' + 'aa'.repeat(32) + '?view=change']}>
          <Routes><Route path="/v03/:id" element={<V03TradeScreen />} /></Routes>
        </MemoryRouter>
      </BtcPriceProvider>,
    )
    await user.click(await screen.findByRole('button', { name: /A different price/ }))
    await user.clear(screen.getByLabelText('Price in sats'))
    await user.type(screen.getByLabelText('Price in sats'), '8000')
    expect(screen.getByText(/The buyer gets all their money back/)).toBeTruthy()
    expect(screen.getByText(/Either of you can stop, so keep the item/)).toBeTruthy()
    expect(desk.askReoffer).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Ask to start again' }))
    expect(desk.askReoffer).toHaveBeenCalledWith('aa'.repeat(32), 8000)
  })

  it('asks the buyer to agree and does not agree on its own', async () => {
    const user = userEvent.setup()
    const rumor = createTradeRumor({
      secret: new Uint8Array(32).fill(3), recipient: '77'.repeat(32), createdAt: now, type: REOFFER_ASK,
      trade: 'aa'.repeat(32), re: 'aa'.repeat(32), body: { price: 8000 },
    })
    desk.get.mockResolvedValue(lockedSummary('buyer', {
      received: [{
        id: rumor.id, author: '44'.repeat(32), recipient: '77'.repeat(32), createdAt: now,
        type: REOFFER_ASK, trade: 'aa'.repeat(32), re: 'aa'.repeat(32), body: { price: 8000 },
      }],
    }))
    render(
      <BtcPriceProvider>
        <MemoryRouter initialEntries={['/v03/' + 'aa'.repeat(32)]}>
          <Routes><Route path="/v03/:id" element={<V03TradeScreen />} /></Routes>
        </MemoryRouter>
      </BtcPriceProvider>,
    )
    expect(await screen.findByText('The seller asks for a higher price')).toBeTruthy()
    expect(document.querySelector('[data-v03-reoffer]')!.textContent).toMatch(/8,000/)
    expect(screen.getByText(/you get all your money back/)).toBeTruthy()
    expect(screen.getByText(/Until a new offer locks, nothing is held, and the seller sends nothing. Either of you can stop/)).toBeTruthy()
    expect(desk.agreeReoffer).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'End and get my money back' }))
    expect(desk.agreeReoffer).toHaveBeenCalledOnce()
  })

  it('pre-fills the agreed price on the listing', async () => {
    const settled = lockedSummary('buyer')
    settled.trade.state = 'settled'
    const ask = {
      id: 'b1'.repeat(32), author: '44'.repeat(32), recipient: '77'.repeat(32), createdAt: now,
      type: REOFFER_ASK, trade: settled.record.id, re: settled.record.id,
      body: { price: 8000, expires: now + 86_400, agreement: 'cc'.repeat(32) },
    }
    const agree = {
      id: 'b2'.repeat(32), author: '77'.repeat(32), recipient: '44'.repeat(32), createdAt: now + 1,
      type: 'reoffer/1/agree', trade: settled.record.id, re: ask.id, body: { price: 8000 },
    }
    settled.record.received = [ask]
    settled.record.sent = [{ rumor: { id: agree.id, pubkey: agree.author, created_at: agree.createdAt, kind: 3402, tags: [['p', agree.recipient]], content: JSON.stringify({ bf: '0.3', type: agree.type, trade: agree.trade, re: agree.re, body: agree.body }) }, tries: 1, sentAt: now, nextAt: now }]
    runtime.trades = [settled]
    render(
      <BtcPriceProvider>
        <MemoryRouter>
          <V03ItemOffer listing={listing()} fallback={<p>v0.2 offer</p>} />
        </MemoryRouter>
      </BtcPriceProvider>,
    )
    expect(await screen.findByDisplayValue('8000')).toBeTruthy()
    expect(screen.getByText(/The seller now asks/)).toBeTruthy()
  })

  it('does not treat a tagged re-offer refund as auto-approved without recorded agreement', async () => {
    const next = lockedSummary('buyer')
    next.trade.proposals = [{
      id: 'bb'.repeat(32),
      from: 'seller',
      action: { kind: 'settle', allocation: { buyer: 6000, seller: 1000 } },
      approved: false,
      rejected: false,
      message: {
        id: 'bb'.repeat(32), author: '44'.repeat(32), recipient: '77'.repeat(32), createdAt: now,
        type: 'propose', trade: next.record.id, re: next.record.id,
        body: { allocation: { buyer: 6000, seller: 1000 }, reoffer: { price: 8000 } },
      },
    }]
    desk.get.mockResolvedValue(next)
    render(
      <BtcPriceProvider>
        <MemoryRouter initialEntries={['/v03/' + 'aa'.repeat(32)]}>
          <Routes><Route path="/v03/:id" element={<V03TradeScreen />} /></Routes>
        </MemoryRouter>
      </BtcPriceProvider>,
    )
    expect(await screen.findByRole('button', { name: /agree/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Say no' })).toBeTruthy()
    expect(screen.queryByText('The seller refunded you in full. No action needed.')).toBeNull()
  })

  it('uses the full-refund no-action copy after the buyer recorded agreement', async () => {
    const next = lockedSummary('buyer')
    const ask = {
      id: 'b1'.repeat(32), author: '44'.repeat(32), recipient: '77'.repeat(32), createdAt: now,
      type: REOFFER_ASK, trade: next.record.id, re: next.record.id,
      body: { price: 8000, expires: now + 86_400, agreement: 'cc'.repeat(32) },
    }
    const agree = {
      id: 'b2'.repeat(32), author: '77'.repeat(32), recipient: '44'.repeat(32), createdAt: now + 1,
      type: 'reoffer/1/agree', trade: next.record.id, re: ask.id, body: { price: 8000 },
    }
    next.record.received = [ask]
    next.record.sent = [{
      rumor: {
        id: agree.id, pubkey: agree.author, created_at: agree.createdAt, kind: 3402, tags: [['p', agree.recipient]],
        content: JSON.stringify({ bf: '0.3', type: agree.type, trade: agree.trade, re: agree.re, body: agree.body }),
      },
      tries: 1, sentAt: now, nextAt: now,
    }]
    next.trade.proposals = [{
      id: 'bb'.repeat(32),
      from: 'seller',
      action: { kind: 'settle', allocation: { buyer: 6000, seller: 1000 } },
      approved: false,
      rejected: false,
      message: {
        id: 'bb'.repeat(32), author: '44'.repeat(32), recipient: '77'.repeat(32), createdAt: now,
        type: 'propose', trade: next.record.id, re: next.record.id,
        body: { allocation: { buyer: 6000, seller: 1000 }, reoffer: { price: 8000 } },
      },
    }]
    desk.get.mockResolvedValue(next)
    render(
      <BtcPriceProvider>
        <MemoryRouter initialEntries={['/v03/' + 'aa'.repeat(32)]}>
          <Routes><Route path="/v03/:id" element={<V03TradeScreen />} /></Routes>
        </MemoryRouter>
      </BtcPriceProvider>,
    )
    expect((await screen.findAllByText('The seller refunded you in full. No action needed.')).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: /agree/i })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Say no' })).toBeNull()
  })
})
