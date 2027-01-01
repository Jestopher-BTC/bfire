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
  askReoffer: vi.fn(),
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

function renderTrade(query = '') {
  return render(
    <BtcPriceProvider>
      <MemoryRouter initialEntries={['/v03/' + 'aa'.repeat(32) + query]}>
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

const openForm = async () => {
  const user = userEvent.setup()
  renderTrade('?view=change')
  await user.click(await screen.findByRole('button', { name: /A different price/ }))
  return { user, box: screen.getByLabelText('Price in sats'), ask: () => screen.getByRole('button', { name: /^Ask the/ }) as HTMLButtonElement }
}
const typePrice = async (user: ReturnType<typeof userEvent.setup>, box: HTMLElement, value: number) => {
  await user.clear(box)
  await user.type(box, String(value))
}

describe('a different price on a locked trade', () => {
  it('takes the extra from the deposit and keeps the total the same', async () => {
    desk.get.mockResolvedValue(summary('buyer'))
    const { user, box, ask } = await openForm()
    await typePrice(user, box, 45_694)
    expect(screen.getByText('The trade continues. Nobody adds money.')).toBeTruthy()
    await user.click(ask())
    expect(desk.propose).toHaveBeenCalledWith('aa'.repeat(32), { amend: { price: 45_694, params: { buyerDeposit: 35_694 } } }, undefined)
  })

  it('shows the old and the new price of a request', async () => {
    desk.get.mockResolvedValue(summary('seller', { incoming: true }))
    renderTrade()
    expect(await screen.findByRole('button', { name: 'Agree to the change' })).toBeTruthy()
    const rows = document.querySelector('[data-v03-change-rows]')!.textContent
    expect(rows).toMatch(/40,694/)
    expect(rows).toMatch(/45,694/)
  })

  it('asks for the largest price that the deposit can cover', async () => {
    desk.get.mockResolvedValue(summary('buyer'))
    const { user, box, ask } = await openForm()
    await typePrice(user, box, 61_041)
    expect(ask().disabled).toBe(false)
    await user.click(ask())
    expect(desk.propose.mock.calls[0]![1]).toEqual({ amend: { price: 61_041, params: { buyerDeposit: 20_347 } } })
  })

  it('stops a buyer one sat above it when the other app cannot add money', async () => {
    desk.get.mockResolvedValue(summary('buyer'))
    const { user, box, ask } = await openForm()
    await typePrice(user, box, 61_042)
    expect(document.querySelector('[data-v03-over-limit]')!.textContent).toMatch(/20,347/)
    expect(ask().disabled).toBe(true)
  })

  it('offers the seller to start again above it', async () => {
    desk.get.mockResolvedValue(summary('seller'))
    const { user, box } = await openForm()
    await typePrice(user, box, 61_042)
    expect(screen.getByText(/Until a new offer locks, nothing is held/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Ask to start again' }))
    expect(desk.askReoffer).toHaveBeenCalledWith('aa'.repeat(32), 61_042)
    expect(desk.propose).not.toHaveBeenCalled()
  })

  it('adds new money above it when both apps can', async () => {
    desk.get.mockResolvedValue({ ...summary('buyer'), topUpSupported: true })
    const { user, box, ask } = await openForm()
    await typePrice(user, box, 61_042)
    expect(screen.getByText(/We ask you one more time before your money moves/)).toBeTruthy()
    await user.click(ask())
    expect(desk.propose.mock.calls[0]![1]).toEqual({ amend: { price: 61_042, topUp: 20_348 } })
  })

  it('lets a person choose new money for a small change, and drops that choice with the price', async () => {
    desk.get.mockResolvedValue({ ...summary('buyer'), topUpSupported: true })
    const { user, box, ask } = await openForm()
    await typePrice(user, box, 45_694)
    await user.click(screen.getByRole('button', { name: 'I add money' }))
    await typePrice(user, box, 40_694)
    expect(ask().disabled).toBe(true)
    await typePrice(user, box, 45_694)
    await user.click(ask())
    expect(desk.propose.mock.calls[0]![1]).toEqual({ amend: { price: 45_694, topUp: 5_000 } })
  })
})
