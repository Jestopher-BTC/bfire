/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { Event as NostrEvent } from 'nostr-tools'
import { AppStateProvider } from '../src/state/AppState'
import { BtcPriceProvider } from '../src/state/BtcPrice'
import { Shell } from '../src/components/Shell'
import { AboutPage } from '../src/pages/About'
import { ArrivalPage } from '../src/pages/Arrival'
import { MarketPage } from '../src/pages/Market'
import { BtcMarketPage } from '../src/pages/BtcMarket'
import { createLocalSession } from '../src/nostr/auth'
import { markOnboardingComplete } from '../src/lib/onboarding'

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

function renderShell(path = '/') {
  return render(
    <AppStateProvider>
      <BtcPriceProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<Shell />}>
              <Route path="/" element={<ArrivalPage />} />
              <Route path="/listings" element={<MarketPage />} />
              <Route path="/about" element={<AboutPage />} />
              <Route path="/btc" element={<BtcMarketPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </BtcPriceProvider>
    </AppStateProvider>,
  )
}

beforeEach(async () => {
  localStorage.clear()
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [])
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(true))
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
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('app navigation', () => {
  it('opens Arrival at the firepit and keeps About, Listings, Buy/Sell BTC, Your Trades, and Settings reachable', async () => {
    renderShell('/')
    expect(await screen.findByRole('heading', { name: /Pull up\s+to the fire/i })).toBeTruthy()
    expect(screen.getAllByRole('link', { name: 'About' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('link', { name: 'Listings' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('link', { name: 'Buy/Sell BTC' }).length).toBeGreaterThan(0)
    expect(screen.getAllByLabelText('₿Fire home').length).toBeGreaterThan(0)
    expect(screen.queryByRole('navigation', { name: /bottom/i })).toBeNull()
  })

  it('shows the full app nav on Listings', async () => {
    renderShell('/listings')
    expect(await screen.findByRole('heading', { name: 'Listings' })).toBeTruthy()
    expect(screen.getAllByRole('link', { name: 'Your Trades' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('link', { name: 'Wallet' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('link', { name: 'Settings' }).length).toBeGreaterThan(0)
  })

  it('opens the mobile drawer from the hamburger menu', async () => {
    const user = userEvent.setup()
    renderShell('/listings')
    await screen.findByRole('heading', { name: 'Listings' })
    await user.click(screen.getByRole('button', { name: 'Open menu' }))
    expect(screen.getByRole('dialog', { name: 'Main menu' })).toBeTruthy()
    await user.click(within(screen.getByRole('dialog', { name: 'Main menu' })).getByRole('link', { name: 'Buy/Sell BTC' }))
    expect(await screen.findByRole('heading', { name: 'Buy/Sell BTC' })).toBeTruthy()
  })
})
