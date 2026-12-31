/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { BtcPriceProvider } from '../../src/state/BtcPrice'
import { TermsCard } from '../../src/components/v03/TermsCard'
import { V03TradeScreen } from '../../src/components/v03/TradeScreen'
import { V03TradesList } from '../../src/components/v03/TradesList'
import { V03ListingOffers } from '../../src/components/v03/ListingOffers'
import {
  addressesOwnRoleInThirdPerson,
  viewerCopy,
  viewerStateOf,
  type ViewerState,
} from '../../src/components/v03/words'
import { setV03TradesEnabled } from '../../src/lib/v03Trades'
import { OPERATOR_PINS } from '../../src/ark/bondEscrow1/pins'
import { BOND_ESCROW_1 } from '../../src/ark/bondEscrow1/terms'
import type { TradeSummary } from '../../src/state/v03/desk'
import type { Listing } from '../../src/types'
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
}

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

type Scene =
  | 'offer'
  | 'accept'
  | 'late-lock'
  | 'lock'
  | 'propose'
  | 'approve'
  | 'reject'
  | 'payout'
  | 'refund'
  | 'expire'
  | 'exit'
  | 'operator-away'
  | 'lapsed'

function summary(role: Role, scene: Scene): TradeSummary {
  const locked = ['lock', 'propose', 'approve', 'payout', 'refund', 'expire', 'exit', 'operator-away'].includes(scene)
  const accepted = scene === 'accept' || scene === 'late-lock' || locked || scene === 'payout'
  const state =
    scene === 'offer' ? 'offered'
      : scene === 'accept' || scene === 'late-lock' ? 'accepted'
        : scene === 'payout' ? 'settled'
          : scene === 'expire' ? 'expired'
            : scene === 'reject' || scene === 'lapsed' ? 'ended'
              : 'locked'
  const proposalFrom: Role = role === 'buyer' ? 'seller' : 'buyer'
  const proposals = scene === 'propose' || scene === 'approve' || scene === 'refund'
    ? [{
      id: 'bb'.repeat(32),
      from: scene === 'refund' ? proposalFrom : proposalFrom,
      action: scene === 'propose'
        ? { kind: 'amend' as const, next: agreement(), nextHash: 'ee'.repeat(32) }
        : { kind: 'settle' as const, allocation: scene === 'refund' ? refund : release },
      approved: scene === 'approve',
      rejected: false,
      message: { id: 'bb'.repeat(32), author: '66'.repeat(32), recipient: '77'.repeat(32), createdAt: now, type: 'propose', trade: 'aa'.repeat(32), re: 'aa'.repeat(32), body: {} },
    }]
    : []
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
      lockApproved: scene !== 'late-lock',
      attempts: [],
      fallbacks: {},
      place: scene === 'exit'
        ? { kind: 'published', agreementHash: 'cc'.repeat(32), txid: 'dd'.repeat(32) }
        : locked
          ? { kind: 'locked', agreementHash: 'cc'.repeat(32), txid: 'dd'.repeat(32) }
          : { kind: 'none' },
      fees: {},
      lookAt: 0,
      slowAt: 0,
      opened: true,
      leaving: scene === 'operator-away' ? { operatorGone: true } : undefined,
      operatorAway: scene === 'operator-away' ? now - 600 : undefined,
    },
    trade: {
      id: 'aa'.repeat(32),
      state,
      reason: scene === 'reject' ? 'rejected' : scene === 'lapsed' ? 'lapsed' : null,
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
      agreement: accepted || locked ? agreement() : null,
      hash: null,
      baseId: 'aa'.repeat(32),
      conflict: false,
      unknownTerms: false,
      proposals,
      locks: [],
    },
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

function visibleText(): string {
  return document.body.textContent ?? ''
}

function expectNoOwnRoleThirdPerson(role: Role, text: string) {
  expect(addressesOwnRoleInThirdPerson(role, text), text).toBe(false)
}

const scenes: Scene[] = [
  'offer',
  'accept',
  'late-lock',
  'lock',
  'propose',
  'approve',
  'reject',
  'payout',
  'refund',
  'expire',
  'exit',
  'operator-away',
  'lapsed',
]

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

describe('v0.3 role-aware copy', () => {
  it('gives the seller an action line and the buyer a waiting line for a pending offer', () => {
    const seller = viewerCopy('seller', { state: 'offered', reason: null })
    const buyer = viewerCopy('buyer', { state: 'offered', reason: null })
    expect(seller.status).toBe('New offer from the buyer — review and accept or reject.')
    expect(buyer.status).toBe('Waiting for the seller to answer your offer.')
    expect(seller.notification.body).toMatch(/accept or reject/)
    expect(buyer.notification.body).toBe('Waiting for the seller to answer your offer.')
    expectNoOwnRoleThirdPerson('seller', seller.status)
    expectNoOwnRoleThirdPerson('buyer', buyer.status)
  })

  it('labels terms with you get for the viewer and the counterpart role for the other side', () => {
    render(
      <BtcPriceProvider>
        <TermsCard terms={{ price: 5000, params }} role="seller" now={now} />
      </BtcPriceProvider>,
    )
    expect(screen.getByText('You lock')).toBeTruthy()
    expect(screen.getByText('If the trade completes, you get')).toBeTruthy()
    expect(screen.getByText('If the trade completes, buyer gets')).toBeTruthy()
    expect(screen.getByText('If the trade is canceled, you get')).toBeTruthy()
    expect(screen.getByText('If the trade is canceled, buyer gets')).toBeTruthy()
    expect(screen.queryByText(/seller gets/i)).toBeNull()
    cleanup()
    render(
      <BtcPriceProvider>
        <TermsCard terms={{ price: 5000, params }} role="buyer" now={now} />
      </BtcPriceProvider>,
    )
    expect(screen.getByText('If the trade completes, you get')).toBeTruthy()
    expect(screen.getByText('If the trade completes, seller gets')).toBeTruthy()
    expect(screen.queryByText(/buyer gets/i)).toBeNull()
  })

  for (const role of ['buyer', 'seller'] as const) {
    for (const scene of scenes) {
      it(`renders ${scene} for the ${role} without talking about that role in the third person`, async () => {
        const next = summary(role, scene)
        desk.get.mockResolvedValue(next)
        runtime.trades = [next]
        renderTrade()
        expect(await screen.findByText('v0.3 camera')).toBeTruthy()
        const copy = viewerCopy(role, viewerStateOf(next))
        expect(document.querySelector('[data-v03-status="true"]')?.textContent).toBe(copy.status)
        expectNoOwnRoleThirdPerson(role, visibleText())
        expectNoOwnRoleThirdPerson(role, copy.status)
        expectNoOwnRoleThirdPerson(role, copy.list)
        expectNoOwnRoleThirdPerson(role, copy.notification.body)
        if (copy.lockWait) expectNoOwnRoleThirdPerson(role, copy.lockWait)
      })
    }
  }

  it('puts seller accept and reject near the top of a pending offer', async () => {
    desk.get.mockResolvedValue(summary('seller', 'offer'))
    renderTrade()
    expect(await screen.findByText('New offer from the buyer — review and accept or reject.')).toBeTruthy()
    const accept = screen.getByRole('button', { name: 'Accept' })
    const reject = screen.getByRole('button', { name: 'Reject' })
    const terms = document.querySelector('[data-v03-terms="true"]')
    expect(terms).toBeTruthy()
    expect(accept.compareDocumentPosition(terms!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(reject.compareDocumentPosition(terms!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByText('Waiting for the seller to answer the offer.')).toBeNull()
  })

  it('tells the buyer the seller still has to answer', async () => {
    desk.get.mockResolvedValue(summary('buyer', 'offer'))
    renderTrade()
    expect(await screen.findByText('Waiting for the seller to answer your offer.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Review the terms' })).toBeNull()
  })

  it('uses the same role-aware line on trade list rows and listing offers', async () => {
    const sellerOffer = summary('seller', 'offer')
    runtime.trades = [sellerOffer]
    render(
      <BtcPriceProvider>
        <MemoryRouter>
          <V03TradesList />
        </MemoryRouter>
      </BtcPriceProvider>,
    )
    expect(await screen.findByText('New offer from the buyer — review and accept or reject.')).toBeTruthy()
    expectNoOwnRoleThirdPerson('seller', visibleText())
    cleanup()
    render(
      <BtcPriceProvider>
        <MemoryRouter>
          <V03ListingOffers listing={listing()} />
        </MemoryRouter>
      </BtcPriceProvider>,
    )
    expect(await screen.findByText('New offer from the buyer — review and accept or reject.')).toBeTruthy()
  })

  it('covers helper copy for every named state and both roles', () => {
    const states: ViewerState[] = [
      { state: 'offered', reason: null },
      { state: 'accepted', reason: null, lockApproved: true },
      { state: 'accepted', reason: null, lockApproved: false },
      { state: 'locked', reason: null, placeKind: 'locked' },
      { state: 'locked', reason: null, proposals: [{ from: 'buyer', approved: false, rejected: false, action: { kind: 'settle', allocation: release } }], refund, release },
      { state: 'locked', reason: null, proposals: [{ from: 'seller', approved: false, rejected: false, action: { kind: 'settle', allocation: refund } }], refund, release },
      { state: 'locked', reason: null, proposals: [{ from: 'buyer', approved: true, rejected: false, action: { kind: 'settle', allocation: release } }], refund, release },
      { state: 'settled', reason: null },
      { state: 'expired', reason: null },
      { state: 'ended', reason: 'rejected' },
      { state: 'ended', reason: 'lapsed' },
      { state: 'locked', reason: null, placeKind: 'published' },
      { state: 'locked', reason: null, leaving: { operatorGone: false } },
      { state: 'locked', reason: null, leaving: { operatorGone: true }, operatorAway: true },
    ]
    for (const role of ['buyer', 'seller'] as const) {
      for (const state of states) {
        const copy = viewerCopy(role, state)
        const blob = [copy.status, copy.list, copy.lockWait, copy.lateLock, copy.notification.title, copy.notification.body, ...Object.values(copy.terms)].filter(Boolean).join('\n')
        expectNoOwnRoleThirdPerson(role, blob)
      }
    }
  })
})
