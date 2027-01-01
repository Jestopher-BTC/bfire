// File: tests/v03/pr173-r2-notify-switch.test.ts
/**
 * @vitest-environment jsdom
 * Round 2 proof for PR #173 at 08b4782 (addendum item a). Fails on that commit.
 * A visible notifications switch must be on the v0.3 trade screens and in Settings, and it must show the
 * permission state: on, off, or blocked with how to unblock it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { BtcPriceProvider } from '../../src/state/BtcPrice'
import { V03TradeScreen } from '../../src/components/v03/TradeScreen'
import { NotifySwitch } from '../../src/components/NotifySwitch'
import { setTimerAlertsEnabled } from '../../src/lib/notifications'
import { OPERATOR_PINS } from '../../src/ark/bondEscrow1/pins'
import { BOND_ESCROW_1 } from '../../src/ark/bondEscrow1/terms'
import type { TradeSummary } from '../../src/state/v03/desk'

const desk = { get: vi.fn(), open: vi.fn(async () => {}), reject: vi.fn(), propose: vi.fn(), approve: vi.fn(), send: vi.fn(), release: vi.fn() }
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
const ext = { 'delivery/1': { method: 'ship' } }
function lockedBuyer(): TradeSummary {
  const address = `30402:${'33'.repeat(32)}:v03-camera`
  return {
    record: {
      v: 1, id: 'aa'.repeat(32), role: 'buyer', peer: '66'.repeat(32), relays: ['wss://relay.example'],
      tradeKeyName: 'trade', contractKeyName: 'contract', sent: [], received: [], lockApproved: true, attempts: [], fallbacks: {},
      listing: { id: 'ab'.repeat(32), pubkey: '33'.repeat(32), created_at: now, kind: 30402, tags: [['d', 'v03-camera'], ['title', 'Camera']], content: '', sig: '55'.repeat(64) },
      place: { kind: 'locked', agreementHash: 'cc'.repeat(32), txid: 'dd'.repeat(32) }, fees: {}, lookAt: 0, slowAt: 0, opened: true,
    },
    trade: {
      id: 'aa'.repeat(32), state: 'locked', reason: null,
      offer: { listing: { id: 'ab'.repeat(32), address }, price: 100_000, contract: BOND_ESCROW_1, params, buyer: { key: '77'.repeat(32), contract: {} }, ext, expires: now + 3600, relays: ['wss://relay.example'] },
      profile: {
        id: BOND_ESCROW_1, amendableParams: ['buyerDeposit', 'deadline', 'advance'],
        termsError: () => null, offerError: () => null, amendError: () => null, liveAmendError: () => null, allocationError: () => null,
        release: () => ({ buyer: 50_000, seller: 200_000 }), refund: () => ({ buyer: 150_000, seller: 100_000 }),
        deadline: () => params.deadline, lastLockTime: () => params.deadline - 86_400,
      },
      agreement: { bf: '0.3', offer: 'aa'.repeat(32), listing: { id: 'ab'.repeat(32), address }, price: 100_000, contract: BOND_ESCROW_1, params, buyer: { key: '77'.repeat(32), contract: {} }, seller: { key: '66'.repeat(32), contract: {} }, ext },
      hash: null, baseId: 'aa'.repeat(32), conflict: false, unknownTerms: false, proposals: [], locks: [],
    },
  } as unknown as TradeSummary
}

function permission(value: NotificationPermission) {
  vi.stubGlobal('Notification', Object.assign(function Notification() {}, { permission: value, requestPermission: vi.fn(async () => value) }))
}

beforeEach(() => localStorage.clear())
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('PR 173 round 2 addendum (a): a visible v0.3 notifications switch', () => {
  it('shows a notifications switch with its state on a locked v0.3 trade', async () => {
    permission('granted')
    setTimerAlertsEnabled(true)
    const summary = lockedBuyer()
    runtime.trades = [summary]
    desk.get.mockResolvedValue(summary)
    render(createElement(BtcPriceProvider, null,
      createElement(MemoryRouter, { initialEntries: ['/v03/' + 'aa'.repeat(32)] },
        createElement(Routes, null, createElement(Route, { path: '/v03/:id', element: createElement(V03TradeScreen) })))))
    await screen.findByRole('heading', { level: 1 })
    const control = screen.queryAllByRole('switch', { name: /notification/i })
      .concat(screen.queryAllByRole('checkbox', { name: /notification/i }))
      .concat(screen.queryAllByRole('button', { name: /notification/i }))
    expect(control.length).toBeGreaterThan(0)
  })

  it('Settings shows that notifications are blocked, and how to unblock them, before any tap', () => {
    permission('denied')
    render(createElement(NotifySwitch))
    expect(screen.getByText(/blocked/i)).toBeTruthy()
    expect(screen.getByText(/(browser|site) settings/i)).toBeTruthy()
  })

  it('Settings names trade notifications, not only low-timer alerts', () => {
    permission('granted')
    setTimerAlertsEnabled(true)
    render(createElement(NotifySwitch))
    expect(document.body.textContent).toMatch(/trade (notifications|alerts|updates)/i)
  })
})
