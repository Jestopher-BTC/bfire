/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { Shell } from '../src/components/Shell'
import { ActionFeedbackProvider } from '../src/state/ActionFeedback'
import { markTradeSeen } from '../src/lib/tradePending'
import { setV03TradeSnapshot } from '../src/lib/v03TradeSnapshot'
import { OPERATOR_PINS } from '../src/ark/bondEscrow1/pins'
import { BOND_ESCROW_1 } from '../src/ark/bondEscrow1/terms'
import type { TradeSummary } from '../src/state/v03/desk'
import type { Event as NostrEvent } from 'nostr-tools/pure'

vi.mock('../src/state/AppState', () => ({
  useAppState: () => mockAppState,
}))

const pin = OPERATOR_PINS.mutinynet[0]!
const now = Math.floor(Date.now() / 1000)
const far = now + 7 * 86_400
const params = {
  network: 'mutinynet',
  operator: pin.operator,
  operatorKey: pin.operatorKey,
  exitDelay: 2048,
  buyerDeposit: 1000,
  sellerDeposit: 1000,
  deadline: far,
  advance: 0,
  fallback: pin.fallback,
}

function listingEvent(): NostrEvent {
  return {
    id: 'ab'.repeat(32),
    pubkey: '33'.repeat(32),
    created_at: now,
    kind: 30402,
    tags: [['d', 'camera'], ['title', 'Camera']],
    content: '',
    sig: '55'.repeat(64),
  }
}

function offerForSeller(): TradeSummary {
  return {
    record: {
      v: 1,
      id: 'offer-1',
      role: 'seller',
      peer: '66'.repeat(32),
      relays: ['wss://relay.example'],
      tradeKeyName: 'trade',
      contractKeyName: 'contract',
      listing: listingEvent(),
      sent: [],
      received: [{ id: 'offer-1', author: '66'.repeat(32), recipient: '77'.repeat(32), createdAt: now - 30, type: 'offer', trade: 'offer-1', re: null, body: {} }],
      lockApproved: true,
      attempts: [],
      fallbacks: {},
      place: { kind: 'none' },
      fees: {},
      lookAt: 0,
      slowAt: 0,
      opened: true,
    },
    trade: {
      id: 'offer-1',
      state: 'offered',
      reason: null,
      offer: {
        listing: { id: 'ab'.repeat(32), address: `30402:${'33'.repeat(32)}:camera` },
        price: 5000,
        contract: BOND_ESCROW_1,
        params,
        buyer: { key: '77'.repeat(32), contract: {} },
        ext: {},
        expires: far,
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
        deadline: () => far,
        lastLockTime: () => far - 86_400,
      },
      agreement: null,
      hash: null,
      baseId: 'offer-1',
      conflict: false,
      unknownTerms: false,
      proposals: [],
      locks: [],
    },
  }
}

let mockAppState: Record<string, unknown> = {}

function shellState() {
  return {
    theme: 'dark',
    setTheme: vi.fn(),
    sandbox: false,
    session: { pubkey: '33'.repeat(32), lud16: 'seller@strike.me', arkPubkey: 'aa'.repeat(32) },
    lud16Draft: 'seller@strike.me',
    setLud16Draft: vi.fn(),
    saveLightningAddress: vi.fn(),
    arkWallet: null,
    arkStatus: null,
    arkError: '',
    arkOpening: false,
    refreshArkWallet: vi.fn(),
    inspectorOpen: false,
    unreadTradeCount: 0,
    onboardingNeeded: false,
    setupToast: '',
    dismissSetupToast: vi.fn(),
    listings: [],
    trades: [],
  }
}

function renderShell() {
  mockAppState = shellState()
  return render(
    <ActionFeedbackProvider>
      <MemoryRouter initialEntries={['/listings']}>
        <Routes>
          <Route element={<Shell />}>
            <Route path="/listings" element={<h1>Market</h1>} />
            <Route path="/trades" element={<h1>Trades</h1>} />
            <Route path="/v03/:id" element={<h1>Trade</h1>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </ActionFeedbackProvider>,
  )
}

afterEach(() => {
  cleanup()
  localStorage.clear()
  setV03TradeSnapshot([])
})

describe('Trades nav pending badge', () => {
  it('shows a count and aria-label on the header and mobile Trades tabs', async () => {
    setV03TradeSnapshot([offerForSeller(), { ...offerForSeller(), record: { ...offerForSeller().record, id: 'offer-2' }, trade: { ...offerForSeller().trade, id: 'offer-2' } }])
    renderShell()
    expect(await screen.findByRole('heading', { name: 'Market' })).toBeTruthy()
    expect(screen.getAllByRole('link', { name: 'Trades, 2 need you' }).length).toBe(2)
    expect(screen.getAllByText('2').length).toBeGreaterThan(0)
  })

  it('clears unseen activity after the trade is opened, and keeps an offer that still needs an answer', async () => {
    const waiting: TradeSummary = {
      ...offerForSeller(),
      record: { ...offerForSeller().record, id: 'wait-1', role: 'buyer' },
      trade: { ...offerForSeller().trade, id: 'wait-1' },
    }
    setV03TradeSnapshot([waiting])
    const first = renderShell()
    expect(await screen.findByRole('heading', { name: 'Market' })).toBeTruthy()
    expect(screen.getAllByRole('link', { name: 'Trades, 1 need you' }).length).toBe(2)
    first.unmount()

    markTradeSeen('wait-1', now)
    renderShell()
    expect(await screen.findByRole('heading', { name: 'Market' })).toBeTruthy()
    expect(screen.queryByRole('link', { name: /need you/ })).toBeNull()
    expect(screen.getAllByRole('link', { name: 'Trades' }).length).toBe(2)
  })
})
