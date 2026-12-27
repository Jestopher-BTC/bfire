/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Navigate, Route, Routes } from 'react-router-dom'
import { APP_NAV, viewTitleForPath } from '../src/lib/nav'
import { Shell } from '../src/components/Shell'
import { WalletPage } from '../src/pages/Wallet'
import { ActionFeedbackProvider } from '../src/state/ActionFeedback'

vi.mock('../src/state/AppState', () => ({
  useAppState: () => mockAppState,
}))

vi.mock('../src/ark/swap', () => ({
  createSwapAdapter: vi.fn(async () => ({
    mode: 'live',
    network: 'bitcoin',
    receiveLightning: async (amountSats: number) => ({
      invoice: 'lnbc1wallet',
      amountSats,
      netSats: amountSats,
      invoiceSats: amountSats + 10,
      feeSats: 10,
      mode: 'live',
    }),
    payLightning: async () => ({ txid: 'swap-out', mode: 'live' }),
    listSwaps: async () => [],
    recoverSwap: async (id: string) => ({ id, status: 'pending' }),
    dispose: async () => {},
  })),
}))

let mockAppState: Record<string, unknown> = {}

function walletState(balanceSats: number | null, sandbox = false) {
  return {
    theme: 'dark',
    setTheme: vi.fn(),
    sandbox,
    session: { lud16: 'jesse@strike.me', arkPubkey: 'aa'.repeat(32) },
    lud16Draft: 'jesse@strike.me',
    setLud16Draft: vi.fn(),
    saveLightningAddress: vi.fn(),
    arkWallet: null,
    arkStatus:
      balanceSats == null
        ? null
        : {
            connected: true,
            network: 'bitcoin',
            operator: 'https://arkade.sh',
            address: 'ark1qqexample',
            boardingAddress: 'bc1qexample',
            balanceSats,
            boardingSats: 0,
          },
    arkError: '',
    arkOpening: balanceSats == null,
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

function renderWalletApp(path: string) {
  return render(
    <ActionFeedbackProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<Shell />}>
            <Route path="/wallet" element={<WalletPage />} />
            <Route path="/payout" element={<Navigate to="/wallet" replace />} />
            <Route path="/listings" element={<h1>Listings</h1>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </ActionFeedbackProvider>,
  )
}

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('wallet route and nav', () => {
  it('makes /wallet the canonical Wallet view and titles /payout as Wallet', () => {
    expect(APP_NAV.map((item) => item.to)).toEqual([
      '/about',
      '/docs',
      '/listings',
      '/btc',
      '/trades',
      '/wallet',
      '/settings',
    ])
    expect(APP_NAV.find((item) => item.to === '/wallet')?.label).toBe('Wallet')
    expect(viewTitleForPath('/wallet')).toBe('Wallet')
    expect(viewTitleForPath('/payout')).toBe('Wallet')
  })

  it('renders the Wallet page at /wallet and redirects /payout there', async () => {
    mockAppState = walletState(0)
    const first = renderWalletApp('/wallet')
    expect(await screen.findByRole('heading', { name: 'Your BFire wallet' })).toBeTruthy()
    expect(screen.getByText('0 sats. Nothing settled is waiting in this wallet.')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Withdraw now' })).toBeNull()
    first.unmount()

    renderWalletApp('/payout')
    expect(await screen.findByRole('heading', { name: 'Your BFire wallet' })).toBeTruthy()
  })

  it('shows a live Wallet nav badge only when the balance is greater than 0', async () => {
    mockAppState = walletState(1_980)
    const funded = renderWalletApp('/listings')
    expect(await screen.findByRole('heading', { name: 'Listings' })).toBeTruthy()
    expect(screen.getAllByRole('link', { name: /Wallet/ }).length).toBeGreaterThan(0)
    expect(screen.getAllByLabelText('1,980 sats in wallet').length).toBeGreaterThan(0)
    funded.unmount()

    mockAppState = walletState(0)
    const empty = renderWalletApp('/listings')
    expect(await screen.findByRole('heading', { name: 'Listings' })).toBeTruthy()
    expect(screen.queryByLabelText(/sats in wallet/)).toBeNull()
    empty.unmount()

    mockAppState = walletState(null)
    renderWalletApp('/listings')
    expect(await screen.findByRole('heading', { name: 'Listings' })).toBeTruthy()
    expect(screen.queryByLabelText(/sats in wallet/)).toBeNull()
  })

  it('shows Withdraw now on Wallet only when the live balance is positive', async () => {
    mockAppState = walletState(2_500)
    renderWalletApp('/wallet')
    expect(await screen.findByRole('heading', { name: 'Withdraw now' })).toBeTruthy()
    expect(screen.getByText(/refresh window of about 30 days/i)).toBeTruthy()
  })
})
