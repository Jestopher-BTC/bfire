/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { BtcPriceProvider } from '../../src/state/BtcPrice'
import { V03TradeScreen } from '../../src/components/v03/TradeScreen'
import { bindV03RuntimeForTests, type V03RuntimeValue } from '../../src/components/v03/runtime'
import { TermsCard } from '../../src/components/v03/TermsCard'
import { markV03BackupSaved } from '../../src/lib/v03Backup'
import { setV03TradesEnabled } from '../../src/lib/v03Trades'
import { OPERATOR_PINS } from '../../src/ark/bondEscrow1/pins'
import { Table } from './desks'
import { makeWorld, type World } from './world'
import type { TradeSummary } from '../../src/state/v03/desk'

vi.setConfig({ testTimeout: 60_000 })

vi.mock('../../src/state/AppState', () => ({
  useAppState: () => ({
    session: { pubkey: '11'.repeat(32), arkSecretHex: '22'.repeat(32), vaultUnlocked: true },
    customRelays: [],
    arkWallet: { network: 'mutinynet' },
  }),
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

function lockedSummary(txid: string): TradeSummary {
  return {
    record: {
      v: 1,
      id: 'aa'.repeat(32),
      role: 'buyer',
      peer: '66'.repeat(32),
      relays: ['wss://relay.example'],
      tradeKeyName: 'trade',
      contractKeyName: 'contract',
      listing: { id: 'ab'.repeat(32), tags: [['title', 'camera']] },
      sent: [],
      received: [],
      lockApproved: true,
      attempts: [],
      fallbacks: {},
      place: { kind: 'locked', agreementHash: 'cc'.repeat(32), txid },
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
        contract: 'bond-escrow-arkade/1',
        params,
        buyer: { key: '77'.repeat(32), contract: {} },
        ext: {},
        expires: now + 3600,
        relays: ['wss://relay.example'],
      },
      profile: {
        id: 'bond-escrow-arkade/1',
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
        contract: 'bond-escrow-arkade/1',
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
  } as unknown as TradeSummary
}

function runtimeFor(desk: V03RuntimeValue['desk'], summary: TradeSummary, mark: () => void): V03RuntimeValue {
  return {
    desk,
    trades: [summary],
    fault: '',
    restoring: false,
    backupNeeded: false,
    user: '11'.repeat(32),
    seedHex: '22'.repeat(32),
    relays: ['wss://relay.example'],
    refresh: async () => {},
    markBackupNeeded: mark,
    clearBackupNeeded: () => {},
    saveBackup: async () => '{}',
    restoreBackup: async () => {},
    restoreFromSeed: async () => {},
    finishRestore: async () => {},
  }
}

function renderTrade(id: string) {
  return render(
    <BtcPriceProvider>
      <MemoryRouter initialEntries={[`/v03/${id}`]}>
        <Routes>
          <Route path="/v03/:id" element={<V03TradeScreen />} />
        </Routes>
      </MemoryRouter>
    </BtcPriceProvider>,
  )
}

let world: World
beforeAll(async () => {
  world = await makeWorld()
})

beforeEach(() => {
  localStorage.clear()
  setV03TradesEnabled(true)
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('package 6 review screens', () => {
  it('U3 does not crash when locked funds mark a backup on the live runtime', async () => {
    const txid = 'dd'.repeat(32)
    const summary = lockedSummary(txid)
    let publishes = 0
    const desk = { get: async () => summary, open: async () => {} } as unknown as V03RuntimeValue['desk']
    const mark = () => {
      publishes += 1
      bindV03RuntimeForTests(runtimeFor(desk, summary, mark))
    }
    bindV03RuntimeForTests(runtimeFor(desk, summary, mark))
    renderTrade(summary.record.id)
    expect(await screen.findByText('The money is locked. Get the item and check it')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'I have it' })).toBeTruthy()
    // The effect can run after the text shows.
    await waitFor(() => expect(publishes).toBe(1))
    expect(screen.queryByText(/Maximum update depth/)).toBeNull()
  })

  it('does not bring the backup prompt back after that txid is saved', async () => {
    const txid = 'ee'.repeat(32)
    markV03BackupSaved([txid])
    const summary = lockedSummary(txid)
    let marks = 0
    const desk = { get: async () => summary, open: async () => {} } as unknown as V03RuntimeValue['desk']
    bindV03RuntimeForTests(runtimeFor(desk, summary, () => {
      marks += 1
    }))
    renderTrade(summary.record.id)
    expect(await screen.findByText('The money is locked. Get the item and check it')).toBeTruthy()
    // The backup effect runs after this text. Flush it before checking that a saved txid stays quiet.
    await act(async () => {})
    expect(marks).toBe(0)
  })

  it('shows a missing watcher as information, not as a trade problem', async () => {
    const summary = lockedSummary('ff'.repeat(32))
    const desk = { get: async () => summary, open: async () => {} } as unknown as V03RuntimeValue['desk']
    bindV03RuntimeForTests(runtimeFor(desk, summary, () => {}))
    renderTrade(summary.record.id)
    expect(await screen.findByText(/has no extra guard on a server/)).toBeTruthy()
    expect(screen.queryByText(/did not finish/)).toBeNull()
  })

  it('S7 says all locked funds go to the fallback and the buyer pays only after they have the item', async () => {
    const user = userEvent.setup()
    render(
      <BtcPriceProvider>
        <TermsCard terms={{ price: 5000, params }} role="buyer" now={now} />
      </BtcPriceProvider>,
    )
    expect(screen.getAllByText(/all locked funds go to the fallback/).length).toBeGreaterThan(0)
    const summary = lockedSummary('11'.repeat(32))
    const desk = { get: async () => summary, open: async () => {}, release: async () => {} } as unknown as V03RuntimeValue['desk']
    bindV03RuntimeForTests(runtimeFor(desk, summary, () => {}))
    renderTrade(summary.record.id)
    // The pay button waits until the buyer has the item.
    expect(screen.queryByRole('button', { name: /pay the seller/ })).toBeNull()
    await user.click(await screen.findByRole('button', { name: 'I have it' }))
    await user.click(screen.getByRole('button', { name: 'It is good, pay the seller' }))
    expect(screen.getByRole('button', { name: 'Pay the seller' })).toBeTruthy()
  })

  it('runs the trade screen with a real Desk after a lock', async () => {
    const table = new Table(world)
    const id = await table.lock()
    const summary = (await table.buyer.desk.get(id))!
    expect(summary.trade.state).toBe('locked')
    bindV03RuntimeForTests({
      ...runtimeFor(table.buyer.desk, summary, () => {}),
      desk: table.buyer.desk,
      trades: [summary],
    })
    renderTrade(id)
    expect(await screen.findByText('The money is locked. Get the item and check it')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'I have it' })).toBeTruthy()
  })
})
