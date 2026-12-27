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
import { backLinkForPath, tabForPath } from '../src/lib/nav'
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
  it('opens Arrival at the firepit with Market, Docs, and About in reach and no app tabs', async () => {
    renderShell('/')
    expect(await screen.findByRole('heading', { name: /Pull up\s+to the fire/i })).toBeTruthy()
    for (const name of ['Market', 'Docs', 'About']) expect(screen.getByRole('link', { name })).toBeTruthy()
    expect(screen.getAllByLabelText('₿Fire home').length).toBeGreaterThan(0)
    expect(screen.queryByRole('navigation', { name: 'Main, bottom' })).toBeNull()
  })

  it('shows the same four tabs in the header and at the bottom', async () => {
    renderShell('/listings')
    expect(await screen.findByRole('heading', { name: 'Market' })).toBeTruthy()
    for (const place of ['Main', 'Main, bottom']) {
      const links = within(screen.getByRole('navigation', { name: place })).getAllByRole('link')
      expect(links.map((link) => link.textContent)).toEqual(['Market', 'Trades', 'Wallet', 'You'])
      expect(links[0]!.getAttribute('aria-current')).toBe('page')
    }
  })

  it('moves between goods and Bitcoin inside the Market tab', async () => {
    const user = userEvent.setup()
    renderShell('/listings')
    await screen.findByRole('heading', { name: 'Market' })
    await user.click(screen.getByRole('link', { name: 'Bitcoin' }))
    expect(await screen.findByRole('heading', { name: 'Bitcoin offers' })).toBeTruthy()
    expect(tabForPath('/btc')).toBe('market')
  })

  it('gives every page below a tab a way back', () => {
    expect(backLinkForPath('/trades/abc')?.to).toBe('/trades')
    expect(backLinkForPath('/item/abc')?.to).toBe('/listings')
    expect(backLinkForPath('/settings/logs')?.to).toBe('/settings')
    expect(backLinkForPath('/trades')).toBeNull()
  })
})
