/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { Shell } from '../src/components/Shell'
import { WalletPage } from '../src/pages/Wallet'
import { LightningPayoutPanel } from '../src/components/LightningPayoutPanel'
import { ActionFeedbackProvider } from '../src/state/ActionFeedback'
import { summarizeWalletBalances } from '../src/lib/walletBalance'
import { shouldPromptWithdrawSettledBalance } from '../src/lib/withdrawNow'
import { sampleListings } from '../src/sandbox/samples'
import type { Role, StoredTrade, TradeStage } from '../src/types'

vi.mock('../src/state/AppState', () => ({
  useAppState: () => mockAppState,
}))

vi.mock('../src/ark/swap', () => ({
  createSwapAdapter: vi.fn(async () => ({
    mode: 'live',
    network: 'bitcoin',
    payLightning: async () => ({ txid: 'swap-out', mode: 'live' }),
    listSwaps: async () => [],
    recoverSwap: async (id: string) => ({ id, status: 'pending' }),
    dispose: async () => {},
  })),
}))

let mockAppState: Record<string, unknown> = {}
const listing = { ...sampleListings()[0]!, title: 'Test Bitcoin Pin (Shipping)' }

function storedTrade(options: {
  id?: string
  role: Role
  stage: TradeStage
  demo?: boolean
  buyerBoarded?: boolean
  sellerBoarded?: boolean
  buyerLock?: number
  sellerBond?: number
  lockDeadline?: number | null
}): StoredTrade {
  const demo = options.demo ?? false
  const id = options.id ?? `trade_${options.role}_${options.stage}`
  const buyerLock = options.buyerLock ?? 10_042
  const sellerBond = options.sellerBond ?? 5_021
  return {
    id,
    demo,
    userRole: options.role,
    actors: {
      buyerSecret: '',
      sellerSecret: '',
      buyerPubkey: 'buyer',
      sellerPubkey: 'seller',
      buyerArkSecret: '',
      sellerArkSecret: '',
      buyerArkPk: '',
      sellerArkPk: '',
    },
    trade: {
      tradeId: id,
      listing,
      stage: options.stage,
      sandbox: demo,
      buyerLud16: 'buyer@strike.me',
      sellerLud16: 'seller@strike.me',
      buyerArkPk: '',
      sellerArkPk: '',
      buyerBoarded: options.buyerBoarded ?? false,
      sellerBoarded: options.sellerBoarded ?? false,
      flakeDeadline: null,
      lockDeadline: options.lockDeadline ?? null,
      timeoutAt: null,
      handoffMode: 'ship',
      handoffDetails: '',
      partialDelta: 0,
      escrow: null,
      payoff: {
        priceSats: buyerLock - 5_021,
        bondRatio: 1,
        sellerBond,
        buyerBond: buyerLock - (buyerLock - 5_021),
        buyerLock,
        totalLocked: buyerLock + sellerBond,
        happy: { seller: buyerLock - 5_021, buyer: buyerLock - (buyerLock - 5_021) },
        cancel: { seller: sellerBond, buyer: buyerLock },
        forfeit: { donation: 0, seller: 0, buyer: 0 },
      },
      handshake: [],
      log: [],
      invoices: {},
      payouts: {},
      clock: 1,
    },
  }
}

function appState(balanceSats: number, trades: StoredTrade[]) {
  return {
    theme: 'dark',
    setTheme: vi.fn(),
    sandbox: false,
    session: { lud16: 'jesse@strike.me', pubkey: 'me', arkPubkey: 'aa'.repeat(32) },
    lud16Draft: 'jesse@strike.me',
    setLud16Draft: vi.fn(),
    saveLightningAddress: vi.fn(),
    arkWallet: null,
    arkStatus: {
      connected: true,
      network: 'bitcoin',
      operator: 'https://arkade.sh',
      address: 'ark1qqexample',
      boardingAddress: 'bc1qexample',
      balanceSats,
      boardingSats: 0,
    },
    arkError: '',
    arkOpening: false,
    refreshArkWallet: vi.fn(),
    inspectorOpen: false,
    unreadTradeCount: 0,
    onboardingNeeded: false,
    setupToast: '',
    dismissSetupToast: vi.fn(),
    listings: [],
    trades,
  }
}

function renderWallet(path = '/wallet') {
  return render(
    <ActionFeedbackProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<Shell />}>
            <Route path="/wallet" element={<WalletPage />} />
            <Route path="/listings" element={<h1>Market</h1>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </ActionFeedbackProvider>,
  )
}

function heroText() {
  return document.querySelector('[data-wallet-balance="true"]')?.textContent ?? ''
}

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('summarizeWalletBalances', () => {
  it('reserves a boarded buyer deposit that is still in the wallet before escrow locks', () => {
    const trade = storedTrade({ role: 'buyer', stage: 'boarding', buyerBoarded: true })
    const summary = summarizeWalletBalances(10_042, [trade], null)
    expect(summary.reservedSats).toBe(10_042)
    expect(summary.reservedTrades).toHaveLength(1)
    expect(summary.lockedTrades).toHaveLength(0)
    expect(summary.readyToWithdrawSats).toBe(0)
  })

  it('leaves the unreserved remainder ready for a seller with extra balance', () => {
    const trade = storedTrade({ role: 'seller', stage: 'boarding', sellerBoarded: true })
    const summary = summarizeWalletBalances(10_000, [trade], null)
    expect(summary.reservedSats).toBe(5_021)
    expect(summary.readyToWithdrawSats).toBe(4_979)
  })

  it('counts a finalized escrow as locked without subtracting from the wallet balance', () => {
    for (const stage of ['locked', 'handoff', 'rolled'] as const) {
      const trade = storedTrade({ role: 'buyer', stage, buyerBoarded: true, sellerBoarded: true })
      const summary = summarizeWalletBalances(4_979, [trade], null)
      expect(summary.lockedTrades).toHaveLength(1)
      expect(summary.reservedSats).toBe(0)
      expect(summary.readyToWithdrawSats).toBe(4_979)
    }
  })

  it('does not reserve sats for an unaccepted offer', () => {
    const offered = storedTrade({ role: 'seller', stage: 'offered' })
    const summary = summarizeWalletBalances(10_000, [offered], null)
    expect(summary.reservedSats).toBe(0)
    expect(summary.readyToWithdrawSats).toBe(10_000)
  })

  it('reserves nothing for finished, canceled, demo, or expired trades', () => {
    const finished = storedTrade({ id: 'a', role: 'buyer', stage: 'closed', buyerBoarded: true })
    const canceled = storedTrade({ id: 'b', role: 'buyer', stage: 'canceled', buyerBoarded: true })
    const demo = storedTrade({ id: 'c', role: 'buyer', stage: 'boarding', buyerBoarded: true, demo: true })
    const expired = storedTrade({ id: 'd', role: 'buyer', stage: 'accepted', lockDeadline: 1 })
    const summary = summarizeWalletBalances(10_042, [finished, canceled, demo, expired], null, 1_000)
    expect(summary.reservedSats).toBe(0)
    expect(summary.lockedTrades).toHaveLength(0)
    expect(summary.readyToWithdrawSats).toBe(10_042)
  })

  it('prompts to withdraw only the free sats', () => {
    const boarded = storedTrade({ role: 'buyer', stage: 'boarded', buyerBoarded: true, sellerBoarded: true })
    expect(shouldPromptWithdrawSettledBalance({ sandbox: false, balanceSats: 10_042, trades: [boarded] })).toBe(false)
    const seller = storedTrade({ role: 'seller', stage: 'boarding', sellerBoarded: true })
    expect(shouldPromptWithdrawSettledBalance({ sandbox: false, balanceSats: 10_000, trades: [seller] })).toBe(true)
  })
})

describe('Wallet reserved balance UI', () => {
  it('does not show a boarded buyer deposit as both ready to withdraw and locked', () => {
    mockAppState = appState(10_042, [storedTrade({ role: 'buyer', stage: 'boarding', buyerBoarded: true })])
    renderWallet()
    expect(screen.queryByRole('button', { name: 'Withdraw now' })).toBeNull()
    expect(screen.queryByText('Ready to withdraw')).toBeNull()
    expect(heroText()).toMatch(/10,042 sats reserved for an active trade/)
    expect(screen.getByText('Reserved for trades')).toBeTruthy()
    expect(screen.queryByText('Locked in trades')).toBeNull()
    expect(screen.getByText(/Waiting to lock/)).toBeTruthy()
    expect(document.querySelector('[data-settled-balance-banner="true"]')).toBeNull()
  })

  it('shows only the free remainder as ready to withdraw for a seller', () => {
    mockAppState = appState(10_000, [storedTrade({ role: 'seller', stage: 'boarding', sellerBoarded: true })])
    renderWallet()
    expect(screen.getByText('Ready to withdraw')).toBeTruthy()
    expect(heroText()).toMatch(/4,979/)
    expect(heroText()).toMatch(/5,021 sats reserved/)
    expect(screen.getByRole('button', { name: 'Withdraw now' })).toBeTruthy()
    expect(screen.getByText('Reserved for trades')).toBeTruthy()
    expect(screen.queryByText('Locked in trades')).toBeNull()
  })

  it('lists a finalized escrow under Locked in trades and keeps the wallet balance ready', () => {
    mockAppState = appState(4_979, [
      storedTrade({ role: 'buyer', stage: 'locked', buyerBoarded: true, sellerBoarded: true }),
    ])
    renderWallet()
    expect(screen.getByText('Locked in trades')).toBeTruthy()
    expect(screen.queryByText('Reserved for trades')).toBeNull()
    expect(screen.getByText('Ready to withdraw')).toBeTruthy()
    expect(heroText()).toMatch(/4,979/)
    expect(screen.getByRole('button', { name: 'Withdraw now' })).toBeTruthy()
  })

  it('shows the global settled banner with only free sats on other pages', () => {
    mockAppState = appState(10_000, [storedTrade({ role: 'seller', stage: 'boarding', sellerBoarded: true })])
    renderWallet('/listings')
    const banner = document.querySelector('[data-settled-balance-banner="true"]')
    expect(banner?.textContent).toMatch(/4,979 sats settled/)
    cleanup()
    mockAppState = appState(10_042, [storedTrade({ role: 'buyer', stage: 'boarding', buyerBoarded: true })])
    renderWallet('/listings')
    expect(document.querySelector('[data-settled-balance-banner="true"]')).toBeNull()
  })

  it('holds Lightning withdrawals while sats are reserved for a trade awaiting lock', () => {
    mockAppState = appState(10_042, [storedTrade({ role: 'buyer', stage: 'boarding', buyerBoarded: true })])
    render(<LightningPayoutPanel />)
    expect(document.querySelector('[data-payout-reserved-note="true"]')?.textContent).toMatch(/reserved/)
    const withdraw = screen.getByRole('button', { name: /Withdraw to/ }) as HTMLButtonElement
    expect(withdraw.disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Send partial payout' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('keeps the full balance ready after a trade is canceled', () => {
    mockAppState = appState(10_042, [storedTrade({ role: 'buyer', stage: 'canceled', buyerBoarded: true })])
    renderWallet()
    expect(screen.getByText('Ready to withdraw')).toBeTruthy()
    expect(heroText()).toMatch(/10,042/)
    expect(screen.queryByText('Reserved for trades')).toBeNull()
    expect(screen.getByRole('button', { name: 'Withdraw now' })).toBeTruthy()
  })
})
