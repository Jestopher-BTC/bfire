/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { BtcPriceProvider } from '../../src/state/BtcPrice'
import { TermsCard } from '../../src/components/v03/TermsCard'
import { V03TradeScreen } from '../../src/components/v03/TradeScreen'
import userEvent from '@testing-library/user-event'
import { setV03TradesEnabled } from '../../src/lib/v03Trades'
import { OPERATOR_PINS } from '../../src/ark/bondEscrow1/pins'
import { BOND_ESCROW_1, bondEscrow1 } from '../../src/ark/bondEscrow1/terms'
import type { TradeSummary } from '../../src/state/v03/desk'
import type { Event as NostrEvent } from 'nostr-tools/pure'

const desk = {
  get: vi.fn(),
  propose: vi.fn(),
  approve: vi.fn(),
  previewTopUp: vi.fn(),
  completeTopUp: vi.fn(),
  withdrawTopUp: vi.fn(),
  reject: vi.fn(),
  release: vi.fn(),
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
  buyerDeposit: 40_694,
  sellerDeposit: 40_694,
  deadline: now + 7 * 86_400,
  advance: 0,
  fallback: pin.fallback,
}

function listingEvent(price = '40694'): NostrEvent {
  return {
    id: 'ab'.repeat(32),
    pubkey: '33'.repeat(32),
    created_at: now,
    kind: 30402,
    tags: [
      ['d', 'v03-camera'],
      ['title', 'v0.3 camera'],
      ['price', price, 'sats'],
      ['expiration', String(now + 86_400)],
      ['bf', '0.3', '44'.repeat(32)],
      ['relays', 'wss://relay.example'],
      ['contract', BOND_ESCROW_1, JSON.stringify({
        network: 'mutinynet',
        operator: pin.operator,
        buyerDeposit: 40_694,
        sellerDeposit: 40_694,
        window: 7 * 86_400,
        fallback: pin.fallback,
      })],
    ],
    content: '',
    sig: '55'.repeat(64),
  }
}

function tradeSummary(input: {
  role: 'buyer' | 'seller'
  state: TradeSummary['trade']['state']
  offerPrice?: number
  agreedPrice?: number
  buyerDeposit?: number
  topUp?: { approved: boolean; sellerSigned: boolean; amount: number }
}): TradeSummary {
  const offerPrice = input.offerPrice ?? 41_000
  const agreedPrice = input.agreedPrice ?? offerPrice
  const buyerDeposit = input.buyerDeposit ?? 40_694
  const agreementParams = { ...params, buyerDeposit }
  const proposalId = 'bb'.repeat(32)
  const nextParams = { ...agreementParams, buyerDeposit }
  return {
    topUpSupported: true,
    record: {
      v: 1,
      id: 'aa'.repeat(32),
      role: input.role,
      peer: '66'.repeat(32),
      relays: ['wss://relay.example'],
      tradeKeyName: 'trade',
      contractKeyName: 'contract',
      listing: listingEvent(),
      sent: [],
      received: input.topUp?.sellerSigned ? [{
        id: 'cc'.repeat(32),
        author: '66'.repeat(32),
        recipient: '77'.repeat(32),
        createdAt: now,
        type: 'lock',
        trade: 'aa'.repeat(32),
        re: 'aa'.repeat(32),
        body: { contract: { step: 'topup-sign', proposal: proposalId, tx: 'dd'.repeat(32) } },
      }] : [],
      lockApproved: true,
      attempts: [],
      fallbacks: {},
      place: input.state === 'locked' ? { kind: 'locked', agreementHash: 'ee'.repeat(32), txid: 'ff'.repeat(32) } : { kind: 'none' },
      fees: {},
      lookAt: 0,
      slowAt: 0,
      opened: true,
    },
    trade: {
      id: 'aa'.repeat(32),
      state: input.state,
      reason: null,
      offer: {
        listing: { id: 'ab'.repeat(32), address: `30402:${'33'.repeat(32)}:v03-camera` },
        price: offerPrice,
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
        amendError: bondEscrow1.amendError.bind(bondEscrow1),
        liveAmendError: () => null,
        allocationError: () => null,
        release: () => ({ buyer: buyerDeposit, seller: agreedPrice + params.sellerDeposit }),
        refund: () => ({ buyer: agreedPrice + buyerDeposit, seller: params.sellerDeposit }),
        deadline: () => params.deadline,
        lastLockTime: () => params.deadline - 86_400,
      },
      agreement: input.state === 'offered' ? null : {
        bf: '0.3',
        offer: 'aa'.repeat(32),
        listing: { id: 'ab'.repeat(32), address: `30402:${'33'.repeat(32)}:v03-camera` },
        price: agreedPrice,
        contract: BOND_ESCROW_1,
        params: agreementParams,
        buyer: { key: '77'.repeat(32), contract: {} },
        seller: { key: '66'.repeat(32), contract: {} },
        ext: {},
      },
      hash: 'ee'.repeat(32),
      baseId: 'aa'.repeat(32),
      conflict: false,
      unknownTerms: false,
      proposals: input.topUp ? [{
        id: proposalId,
        from: 'seller',
        action: {
          kind: 'amend',
          topUp: input.topUp.amount,
          nextHash: '11'.repeat(32),
          next: {
            bf: '0.3',
            offer: 'aa'.repeat(32),
            listing: { id: 'ab'.repeat(32), address: `30402:${'33'.repeat(32)}:v03-camera` },
            price: agreedPrice + input.topUp.amount,
            contract: BOND_ESCROW_1,
            params: nextParams,
            buyer: { key: '77'.repeat(32), contract: {} },
            seller: { key: '66'.repeat(32), contract: {} },
            ext: {},
            prior: 'ee'.repeat(32),
          },
        },
        approved: input.topUp.approved,
        rejected: false,
        message: {
          id: proposalId,
          author: '66'.repeat(32),
          recipient: '77'.repeat(32),
          createdAt: now,
          type: 'propose',
          trade: 'aa'.repeat(32),
          re: 'aa'.repeat(32),
          body: { amend: { price: agreedPrice + input.topUp.amount, topUp: input.topUp.amount }, contract: { coins: [{ txid: '12'.repeat(32), vout: 0 }] } },
        },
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
  localStorage.setItem('bfire:btcUsd', JSON.stringify({ usdPerBtc: 100_000, fetchedAt: Date.now(), source: 'test' }))
  setV03TradesEnabled(true)
  desk.get.mockReset()
  desk.completeTopUp.mockReset()
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('top-up status and actions', () => {
  it('gives the buyer one button for an approved top-up, and no second top-up', async () => {
    const user = userEvent.setup()
    const summary = { ...tradeSummary({ role: 'buyer', state: 'locked', agreedPrice: 60_000, buyerDeposit: 21_694, topUp: { approved: true, sellerSigned: true, amount: 20_000 } }), topUpSupported: true }
    desk.get.mockResolvedValue(summary)
    renderTrade()
    expect(await screen.findByText('The seller agreed. Add the money now')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /^Add / })).toHaveLength(1)
    cleanup()
    renderTrade('?view=change')
    await user.click(await screen.findByRole('button', { name: /A different price/ }))
    await user.clear(screen.getByLabelText('Price in sats'))
    await user.type(screen.getByLabelText('Price in sats'), '200000')
    expect(screen.getByText(/already a question about adding money/)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Ask the seller' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('tells the seller that the buyer adds the money next', async () => {
    const summary = tradeSummary({ role: 'seller', state: 'locked', agreedPrice: 60_000, buyerDeposit: 21_694, topUp: { approved: true, sellerSigned: true, amount: 20_000 } })
    desk.get.mockResolvedValue(summary)
    renderTrade()
    await screen.findByRole('heading', { level: 1 })
    expect(document.querySelector('[data-v03-topup-waiting]')!.textContent).toMatch(/The buyer adds 20,000 sats/)
    expect(screen.queryByRole('button', { name: /^Add / })).toBeNull()
  })
})

describe('listing notice and terms', () => {
  it('shows the seller a different price in an offer, and not after the lock', async () => {
    desk.get.mockResolvedValue(tradeSummary({ role: 'seller', state: 'offered', offerPrice: 41_000 }))
    renderTrade()
    await screen.findByRole('heading', { level: 1 })
    expect(document.querySelector('[data-v03-listing-diff]')).toBeTruthy()
    cleanup()
    desk.get.mockResolvedValue(tradeSummary({ role: 'seller', state: 'locked', offerPrice: 41_000, agreedPrice: 60_000, buyerDeposit: 21_694 }))
    renderTrade()
    await screen.findByRole('heading', { level: 1 })
    expect(document.querySelector('[data-v03-listing-diff]')).toBeNull()
  })

  it('shows sats on the deposit rows', () => {
    render(<TermsCard terms={{ price: 60_000, params: { ...params, buyerDeposit: 21_694 } }} role="buyer" now={now} />)
    const deposits = [...document.querySelectorAll('.money-lines > div')].filter((row) => /deposit/i.test(row.textContent ?? ''))
    expect(deposits).toHaveLength(2)
    for (const row of deposits) expect(row.textContent).toMatch(/sats/)
  })
})
