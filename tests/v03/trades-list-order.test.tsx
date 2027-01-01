/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { BtcPriceProvider } from '../../src/state/BtcPrice'
import { V03TradesList } from '../../src/components/v03/TradesList'
import { V03_COMPLETED_OPEN_KEY } from '../../src/lib/tradesList'
import { OPERATOR_PINS } from '../../src/ark/bondEscrow1/pins'
import { BOND_ESCROW_1 } from '../../src/ark/bondEscrow1/terms'
import type { TradeSummary } from '../../src/state/v03/desk'
import type { Role } from '../../src/protocol/v03/types'
import type { Event as NostrEvent } from 'nostr-tools/pure'

const desk = { get: vi.fn(), open: vi.fn(async () => {}) }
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

const pin = OPERATOR_PINS.mutinynet[0]!
const now = 1_800_000_000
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

function listingEvent(title: string, d: string): NostrEvent {
  return {
    id: d.padEnd(64, 'a').slice(0, 64),
    pubkey: '33'.repeat(32),
    created_at: now,
    kind: 30402,
    tags: [
      ['d', d],
      ['title', title],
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

function summary(input: {
  id: string
  title: string
  role?: Role
  state: TradeSummary['trade']['state']
  at: number
  closed?: boolean
  place?: TradeSummary['record']['place']
}): TradeSummary {
  const role = input.role ?? 'buyer'
  const locked = input.state === 'locked' || input.state === 'settled' || input.state === 'expired'
  return {
    record: {
      v: 1,
      id: input.id,
      role,
      peer: '66'.repeat(32),
      relays: ['wss://relay.example'],
      tradeKeyName: 'trade',
      contractKeyName: 'contract',
      listing: listingEvent(input.title, input.id),
      sent: [],
      received: [{ id: input.id, author: '66'.repeat(32), recipient: '77'.repeat(32), createdAt: input.at, type: 'chat/1/text', trade: input.id, re: input.id, body: {} }],
      lockApproved: true,
      attempts: [],
      fallbacks: {},
      place: input.place ?? (locked ? { kind: 'locked', agreementHash: 'cc'.repeat(32), txid: 'dd'.repeat(32) } : { kind: 'none' }),
      fees: {},
      lookAt: 0,
      slowAt: 0,
      opened: true,
      closed: input.closed,
    },
    trade: {
      id: input.id,
      state: input.state,
      reason: input.state === 'ended' ? 'rejected' : null,
      offer: {
        listing: { id: 'ab'.repeat(32), address: `30402:${'33'.repeat(32)}:${input.id}` },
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
      agreement: locked || input.state === 'accepted' ? {
        bf: '0.3',
        offer: input.id,
        listing: { id: 'ab'.repeat(32), address: `30402:${'33'.repeat(32)}:${input.id}` },
        price: 5000,
        contract: BOND_ESCROW_1,
        params,
        buyer: { key: '77'.repeat(32), contract: {} },
        seller: { key: '66'.repeat(32), contract: {} },
        ext: {},
      } : null,
      hash: null,
      baseId: input.id,
      conflict: false,
      unknownTerms: false,
      proposals: [],
      locks: [],
    },
  }
}

function renderList() {
  return render(
    <BtcPriceProvider>
      <MemoryRouter>
        <V03TradesList />
      </MemoryRouter>
    </BtcPriceProvider>,
  )
}

function rowIds(selector: string): string[] {
  return [...document.querySelectorAll(`${selector} [data-v03-trade-row]`)].map((node) => node.getAttribute('data-v03-trade-row') ?? '')
}

beforeEach(() => {
  localStorage.clear()
  runtime.trades = []
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('v0.3 trades list order', () => {
  it('lists active trades newest first and keeps a trade that needs action visible', () => {
    runtime.trades = [
      summary({ id: 'old-lock', title: 'Older locked camera', role: 'buyer', state: 'locked', at: 10 }),
      summary({ id: 'new-offer', title: 'Newer offer radio', role: 'seller', state: 'offered', at: 40 }),
      summary({ id: 'mid-wait', title: 'Middle waiting lamp', role: 'buyer', state: 'offered', at: 20 }),
    ]
    renderList()
    expect(rowIds('[data-active-trades]')).toEqual(['new-offer', 'mid-wait', 'old-lock'])
    expect(screen.getByText('Someone wants to buy this')).toBeTruthy()
    expect(screen.getAllByRole('link', { name: /Open trade/ }).length).toBeGreaterThan(0)
  })

  it('moves finished trades into Completed trades, collapsed by default, and expands on tap', async () => {
    const user = userEvent.setup()
    runtime.trades = [
      summary({ id: 'live', title: 'Live bike', state: 'locked', at: 30 }),
      summary({ id: 'paid-old', title: 'Paid out clock', state: 'settled', at: 10, closed: false }),
      summary({ id: 'paid-new', title: 'Paid out guitar', state: 'settled', at: 20, closed: false }),
    ]
    renderList()
    expect(document.body.textContent).toContain('Live bike')
    const completedSummary = document.querySelector('[data-completed-trades] > summary') as HTMLElement
    expect(completedSummary.textContent).toMatch(/Completed trades/)
    expect(completedSummary.querySelector('.disclosure-count')?.textContent).toBe('2')
    expect(completedSummary.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('Paid out guitar')).toBeNull()
    expect(screen.queryByText('Paid out clock')).toBeNull()
    expect((completedSummary.closest('details') as HTMLDetailsElement).open).toBe(false)

    await user.click(completedSummary)
    expect(screen.getByText('Paid out guitar')).toBeTruthy()
    expect(screen.getByText('Paid out clock')).toBeTruthy()
    expect(rowIds('[data-completed-trades]')).toEqual(['paid-new', 'paid-old'])
    expect(localStorage.getItem(`bfire:${V03_COMPLETED_OPEN_KEY}`)).toBe('true')
  })

  it('keeps ambiguous and on-Bitcoin trades in the active list', () => {
    runtime.trades = [
      summary({
        id: 'btc',
        title: 'On Bitcoin watch',
        state: 'locked',
        at: 15,
        closed: true,
        place: { kind: 'published', agreementHash: 'cc'.repeat(32), txid: 'dd'.repeat(32) },
      }),
      summary({
        id: 'unknown',
        title: 'Unknown place lamp',
        state: 'locked',
        at: 12,
        place: { kind: 'unknown', agreementHash: 'cc'.repeat(32), txid: 'dd'.repeat(32) },
      }),
      summary({ id: 'done', title: 'Settled camera', state: 'settled', at: 50, closed: false }),
    ]
    renderList()
    expect(document.body.textContent).toContain('On Bitcoin watch')
    expect(document.body.textContent).toContain('Unknown place lamp')
    expect(screen.queryByText('Settled camera')).toBeNull()
    expect((document.querySelector('[data-completed-trades] .disclosure-count') as HTMLElement).textContent).toBe('1')
  })

  it('shows No active trades above Completed when every trade is finished', () => {
    runtime.trades = [
      summary({ id: 'done', title: 'Settled camera', state: 'settled', at: 9, closed: false }),
    ]
    renderList()
    expect(screen.getByText('No active trades')).toBeTruthy()
    const completed = document.querySelector('[data-completed-trades] > summary') as HTMLElement
    expect(completed.textContent).toMatch(/Completed trades/)
    expect(completed.querySelector('.disclosure-count')?.textContent).toBe('1')
    expect(screen.queryByText('Settled camera')).toBeNull()
    const empty = screen.getByText('No active trades')
    expect(empty.compareDocumentPosition(completed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})
