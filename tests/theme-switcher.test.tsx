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
import { MarketPage } from '../src/pages/Market'
import { SettingsPage } from '../src/pages/Settings'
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

function renderApp(path = '/listings') {
  return render(
    <AppStateProvider>
      <BtcPriceProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<Shell />}>
              <Route path="/listings" element={<MarketPage />} />
              <Route path="/settings" element={<SettingsPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </BtcPriceProvider>
    </AppStateProvider>,
  )
}

function sidebar() {
  return screen.getByRole('complementary', { name: 'Main' })
}

function storedTheme() {
  return JSON.parse(localStorage.getItem('bfire:theme') ?? 'null')
}

beforeEach(async () => {
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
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
  document.documentElement.removeAttribute('data-theme')
})

describe('sidebar theme switcher', () => {
  it('renders Light and Dark controls in the menu sidebar', async () => {
    renderApp('/listings')
    expect(await screen.findByRole('heading', { name: 'Listings' })).toBeTruthy()

    const appearance = within(sidebar()).getByRole('group', { name: 'Appearance' })
    const light = within(appearance).getByRole('button', { name: 'Light mode' })
    const dark = within(appearance).getByRole('button', { name: 'Dark mode' })

    expect(light.getAttribute('aria-pressed')).toBe('true')
    expect(dark.getAttribute('aria-pressed')).toBe('false')
    expect(document.documentElement.dataset.theme).toBe('light')
  })

  it('toggles between light and dark mode from the sidebar', async () => {
    const user = userEvent.setup()
    renderApp('/listings')
    await screen.findByRole('heading', { name: 'Listings' })

    await user.click(within(sidebar()).getByRole('button', { name: 'Dark mode' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(within(sidebar()).getByRole('button', { name: 'Dark mode' }).getAttribute('aria-pressed')).toBe('true')
    expect(within(sidebar()).getByRole('button', { name: 'Light mode' }).getAttribute('aria-pressed')).toBe('false')
    expect(within(sidebar()).getByText('Night watch')).toBeTruthy()

    await user.click(within(sidebar()).getByRole('button', { name: 'Light mode' }))
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(within(sidebar()).getByRole('button', { name: 'Light mode' }).getAttribute('aria-pressed')).toBe('true')
    expect(within(sidebar()).getByText('Shelter at the post')).toBeTruthy()
  })

  it('persists the sidebar theme choice across reload', async () => {
    const user = userEvent.setup()
    const view = renderApp('/listings')
    await screen.findByRole('heading', { name: 'Listings' })

    await user.click(within(sidebar()).getByRole('button', { name: 'Dark mode' }))
    expect(storedTheme()).toBe('dark')
    view.unmount()

    renderApp('/listings')
    await screen.findByRole('heading', { name: 'Listings' })
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(within(sidebar()).getByRole('button', { name: 'Dark mode' }).getAttribute('aria-pressed')).toBe('true')
    expect(storedTheme()).toBe('dark')
  })

  it('stays in sync with the Settings appearance control', async () => {
    const user = userEvent.setup()
    renderApp('/listings')
    await screen.findByRole('heading', { name: 'Listings' })

    await user.click(within(sidebar()).getByRole('button', { name: 'Dark mode' }))
    await user.click(within(sidebar()).getByRole('link', { name: 'Settings' }))
    expect(await screen.findByRole('heading', { name: 'Account and vault' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Switch to Daylight Post' })).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Switch to Daylight Post' }))
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(within(sidebar()).getByRole('button', { name: 'Light mode' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'Switch to Night Watch' })).toBeTruthy()
    expect(storedTheme()).toBe('light')
  })

  it('shows the same switcher in the mobile hamburger menu drawer', async () => {
    const user = userEvent.setup()
    renderApp('/listings')
    await screen.findByRole('heading', { name: 'Listings' })

    await user.click(screen.getByRole('button', { name: 'Open menu' }))
    const drawer = screen.getByRole('dialog', { name: 'Main menu' })
    const appearance = within(drawer).getByRole('group', { name: 'Appearance' })
    expect(within(appearance).getByRole('button', { name: 'Light mode' })).toBeTruthy()

    await user.click(within(appearance).getByRole('button', { name: 'Dark mode' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(within(drawer).getByRole('button', { name: 'Dark mode' }).getAttribute('aria-pressed')).toBe('true')
    expect(within(sidebar()).getByRole('button', { name: 'Dark mode' }).getAttribute('aria-pressed')).toBe('true')
    expect(storedTheme()).toBe('dark')
  })
})
