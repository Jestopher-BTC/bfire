/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import type { Event as NostrEvent } from 'nostr-tools'
import { AppStateProvider } from '../src/state/AppState'
import { BtcPriceProvider } from '../src/state/BtcPrice'
import { Shell } from '../src/components/Shell'
import { MarketPage } from '../src/pages/Market'
import { WelcomePage } from '../src/pages/Welcome'
import { createLocalSession } from '../src/nostr/auth'
import { markOnboardingComplete } from '../src/lib/onboarding'
import { resetPwaInstallForTests } from '../src/lib/pwaInstall'

const fetchListings = vi.fn(async () => [] as NostrEvent[])
const onRelayReconnect = vi.fn(() => () => {})

vi.mock('../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/relays')>()
  return {
    ...actual,
    fetchListings: (...args: unknown[]) => fetchListings(...args),
    onRelayReconnect: (...args: unknown[]) => onRelayReconnect(...args),
    queryEvents: async () => [],
  }
})

function PathProbe() {
  const location = useLocation()
  return <p data-testid="path">{location.pathname}</p>
}

function renderShell(path = '/listings') {
  return render(
    <AppStateProvider>
      <BtcPriceProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<Shell />}>
              <Route path="/listings" element={<MarketPage />} />
              <Route path="/welcome" element={<WelcomePage />} />
            </Route>
            <Route path="*" element={<PathProbe />} />
          </Routes>
        </MemoryRouter>
      </BtcPriceProvider>
    </AppStateProvider>,
  )
}

async function signInLiveReadyUser() {
  const session = await createLocalSession('')
  const unlocked = {
    ...session,
    tradeSecretHex: '11'.repeat(32),
    tradePubkey: '22'.repeat(32),
    vaultUnlocked: true,
    vaultLock: 'none' as const,
  }
  localStorage.setItem('bfire:session', JSON.stringify(unlocked))
  markOnboardingComplete(unlocked.pubkey)
  return unlocked
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  resetPwaInstallForTests()
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  )
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [])
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(true))
  localStorage.setItem('bfire:btcUsd', JSON.stringify({ usdPerBtc: 100_000, fetchedAt: Date.now(), source: 'test' }))
})

afterEach(() => {
  cleanup()
  resetPwaInstallForTests()
  localStorage.clear()
  sessionStorage.clear()
  vi.unstubAllGlobals()
})

describe('Practice mode banner', () => {
  it('renders a Practice mode banner with Switch to Live while Practice mode is on', async () => {
    renderShell('/listings')
    expect(await screen.findByRole('heading', { name: 'Market' })).toBeTruthy()
    const banner = screen.getByRole('status', { name: 'Practice mode' })
    expect(banner.textContent).toMatch(/Practice mode/)
    expect(banner.textContent).toMatch(/Simulated sats/)
    expect(screen.getByRole('button', { name: 'Switch to Live' })).toBeTruthy()
  })

  it('hides the Practice mode banner in Live mode', async () => {
    localStorage.setItem('bfire:sandbox', JSON.stringify(false))
    renderShell('/listings')
    expect(await screen.findByRole('heading', { name: 'Market' })).toBeTruthy()
    expect(screen.queryByRole('status', { name: 'Practice mode' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Switch to Live' })).toBeNull()
  })

  it('switches a vault-ready visitor into Live mode from the banner', async () => {
    const user = userEvent.setup()
    await signInLiveReadyUser()
    renderShell('/listings')
    expect(await screen.findByRole('button', { name: 'Switch to Live' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Switch to Live' }))
    await waitFor(() => expect(localStorage.getItem('bfire:sandbox')).toBe('false'))
    expect(screen.queryByRole('status', { name: 'Practice mode' })).toBeNull()
    expect(await screen.findByRole('heading', { name: 'Market' })).toBeTruthy()
  })

  it('sends a visitor without a live account to Welcome and remembers the current page', async () => {
    const user = userEvent.setup()
    renderShell('/listings')
    await user.click(await screen.findByRole('button', { name: 'Switch to Live' }))
    expect(await screen.findByRole('heading', { name: 'Create your account' })).toBeTruthy()
    expect(sessionStorage.getItem('bfire:onboardingReturn')).toBe('/listings')
    expect(localStorage.getItem('bfire:sandbox')).toBe('false')
  })
})
