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
import { backLinkForPath, brandHomePath, shouldSendHomeToMarket, tabForPath, usesAppNav } from '../src/lib/nav'
import { Shell } from '../src/components/Shell'
import { AboutPage } from '../src/pages/About'
import { ArrivalPage } from '../src/pages/Arrival'
import { MarketPage } from '../src/pages/Market'
import { BtcMarketPage } from '../src/pages/BtcMarket'
import { DocsPage } from '../src/pages/Docs'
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
              <Route path="/docs" element={<DocsPage />} />
              <Route path="/docs/:slug" element={<DocsPage />} />
              <Route path="/btc" element={<BtcMarketPage />} />
              <Route path="/tutorial" element={<p>Tutorial</p>} />
              <Route path="/trades" element={<p>Trades</p>} />
              <Route path="/wallet" element={<p>Wallet</p>} />
              <Route path="/settings" element={<p>You</p>} />
              <Route path="/sell" element={<p>Sell an item</p>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </BtcPriceProvider>
    </AppStateProvider>,
  )
}

async function signInReturningUser() {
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
}

function expectFullAppNav() {
  for (const place of ['Main', 'Main, bottom']) {
    const links = within(screen.getByRole('navigation', { name: place })).getAllByRole('link')
    expect(links.map((link) => link.textContent)).toEqual(['Market', 'Trades', 'Wallet', 'You'])
  }
  expect(screen.getByRole('link', { name: 'Sell' })).toBeTruthy()
  expect(screen.queryByRole('navigation', { name: 'Landing' })).toBeNull()
}

beforeEach(() => {
  localStorage.clear()
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [])
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(true))
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('app navigation', () => {
  it('lets a first-time visitor see Arrival at the firepit with two choices and no app tabs', async () => {
    renderShell('/')
    expect(await screen.findByRole('heading', { name: /Pull up\s+to the fire/i })).toBeTruthy()
    for (const name of ['Sell something', 'Browse items', 'Practice first', 'About', 'Help']) expect(screen.getByRole('link', { name })).toBeTruthy()
    expect(screen.queryByRole('status', { name: 'Practice mode' })).toBeNull()
    expect(screen.getAllByLabelText('₿Fire home').length).toBeGreaterThan(0)
    expect(screen.getByLabelText('₿Fire home').getAttribute('href')).toBe('/')
    expect(screen.queryByRole('navigation', { name: 'Main, bottom' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Trades' })).toBeNull()
  })

  it('sends Browse items from Arrival to the Market, not a sample listing', async () => {
    const user = userEvent.setup()
    renderShell('/')
    expect(await screen.findByRole('heading', { name: /Pull up\s+to the fire/i })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Browse items' }).getAttribute('href')).toBe('/listings')
    await user.click(screen.getByRole('link', { name: 'Browse items' }))
    expect(await screen.findByRole('heading', { name: 'Market' })).toBeTruthy()
    expect(screen.queryByText(/Offer details/i)).toBeNull()
  })

  it('sends a signed-in returning user from / to Market with the full app nav', async () => {
    await signInReturningUser()
    renderShell('/')
    expect(await screen.findByRole('heading', { name: 'Market' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: /Pull up\s+to the fire/i })).toBeNull()
    expectFullAppNav()
    expect(screen.getByLabelText('₿Fire home').getAttribute('href')).toBe('/listings')
  })

  it('shows the same four tabs in the header and at the bottom', async () => {
    await signInReturningUser()
    renderShell('/listings')
    expect(await screen.findByRole('heading', { name: 'Market' })).toBeTruthy()
    for (const place of ['Main', 'Main, bottom']) {
      const links = within(screen.getByRole('navigation', { name: place })).getAllByRole('link')
      expect(links.map((link) => link.textContent)).toEqual(['Market', 'Trades', 'Wallet', 'You'])
      expect(links[0]!.getAttribute('aria-current')).toBe('page')
    }
  })

  it('sends the brand logo from an app page to Market, not the marketing landing page', async () => {
    const user = userEvent.setup()
    await signInReturningUser()
    renderShell('/about')
    expect(await screen.findByRole('heading', { name: /refundable deposit/i })).toBeTruthy()
    expect(screen.getByLabelText('₿Fire home').getAttribute('href')).toBe('/listings')
    await user.click(screen.getByLabelText('₿Fire home'))
    expect(await screen.findByRole('heading', { name: 'Market' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: /Pull up\s+to the fire/i })).toBeNull()
    expectFullAppNav()
  })

  it.each(['/listings', '/trades', '/wallet', '/settings', '/docs', '/about', '/tutorial'] as const)(
    'keeps the full app nav for a signed-in user on %s',
    async (path) => {
      await signInReturningUser()
      renderShell(path)
      expect(await screen.findByLabelText('₿Fire home')).toBeTruthy()
      expectFullAppNav()
      expect(screen.getByLabelText('₿Fire home').getAttribute('href')).toBe('/listings')
    },
  )

  it('hides the tabs on the sell page and from visitors who have nothing in them', async () => {
    localStorage.setItem('bfire:sandbox', JSON.stringify(false))
    renderShell('/listings')
    expect(await screen.findByRole('heading', { name: 'Market' })).toBeTruthy()
    expect(screen.queryByRole('navigation', { name: 'Main, bottom' })).toBeNull()
    cleanup()
    await signInReturningUser()
    renderShell('/sell')
    expect(await screen.findByText('Sell an item')).toBeTruthy()
    expect(screen.queryByRole('navigation', { name: 'Main, bottom' })).toBeNull()
  })

  it('moves between goods and Bitcoin inside the Market tab', async () => {
    const user = userEvent.setup()
    await signInReturningUser()
    renderShell('/listings')
    await screen.findByRole('heading', { name: 'Market' })
    await user.click(screen.getByRole('link', { name: 'Bitcoin' }))
    expect(await screen.findByRole('heading', { name: 'Bitcoin offers' })).toBeTruthy()
    expect(tabForPath('/btc')).toBe('market')
  })

  it('gives every page below a tab a way back', () => {
    expect(backLinkForPath('/trades/abc')?.to).toBe('/trades')
    expect(backLinkForPath('/item/abc')?.to).toBe('/listings')
    expect(backLinkForPath('/l/abc/def')?.to).toBe('/listings')
    expect(backLinkForPath('/settings/logs')?.to).toBe('/settings')
    expect(backLinkForPath('/trades')).toBeNull()
  })

  it('treats signed-in home and in-app routes as Market, and keeps the marketing landing for first visits', () => {
    expect(shouldSendHomeToMarket('/', true)).toBe(true)
    expect(shouldSendHomeToMarket('/', false)).toBe(false)
    expect(usesAppNav('/', false)).toBe(false)
    expect(usesAppNav('/', true)).toBe(true)
    expect(usesAppNav('/docs', true)).toBe(true)
    expect(usesAppNav('/about', false)).toBe(true)
    expect(brandHomePath('/listings', true)).toBe('/listings')
    expect(brandHomePath('/trades', false)).toBe('/listings')
    expect(brandHomePath('/', false)).toBe('/')
  })
})
