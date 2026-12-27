/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { Event as NostrEvent } from 'nostr-tools'
import { AppStateProvider } from '../src/state/AppState'
import { BtcPriceProvider } from '../src/state/BtcPrice'
import { Shell } from '../src/components/Shell'
import { PwaInstallPrompt } from '../src/components/PwaInstallPrompt'
import { ArrivalPage } from '../src/pages/Arrival'
import { MarketPage } from '../src/pages/Market'
import { WelcomePage } from '../src/pages/Welcome'
import { resetPwaInstallForTests, type BeforeInstallPromptEvent } from '../src/lib/pwaInstall'
import { STORAGE_KEYS } from '../src/lib/storage'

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

function stubMatchMedia(standalone: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query: string) => ({
      matches: standalone && query.includes('display-mode: standalone'),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  )
}

function stubUserAgent(userAgent: string, extras?: { platform?: string; maxTouchPoints?: number; standalone?: boolean }) {
  Object.defineProperty(window.navigator, 'userAgent', { configurable: true, value: userAgent })
  Object.defineProperty(window.navigator, 'platform', { configurable: true, value: extras?.platform ?? 'Linux x86_64' })
  Object.defineProperty(window.navigator, 'maxTouchPoints', { configurable: true, value: extras?.maxTouchPoints ?? 0 })
  Object.defineProperty(window.navigator, 'standalone', { configurable: true, value: extras?.standalone ?? false })
}

function fakeInstallPrompt() {
  const prompt = vi.fn(async () => {})
  const event = new Event('beforeinstallprompt') as BeforeInstallPromptEvent
  Object.assign(event, {
    prompt,
    userChoice: Promise.resolve({ outcome: 'accepted' as const }),
  })
  return { event, prompt }
}

function renderPrompt() {
  return render(<PwaInstallPrompt />)
}

function renderShell(path = '/') {
  return render(
    <AppStateProvider>
      <BtcPriceProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<Shell />}>
              <Route path="/" element={<ArrivalPage />} />
              <Route path="/listings" element={<MarketPage />} />
              <Route path="/welcome" element={<WelcomePage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </BtcPriceProvider>
    </AppStateProvider>,
  )
}

beforeEach(() => {
  localStorage.clear()
  resetPwaInstallForTests()
  stubMatchMedia(false)
  stubUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36')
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
  vi.unstubAllGlobals()
})

describe('PWA install prompt', () => {
  it('renders immediately when the visitor is not running the installed app', () => {
    renderPrompt()
    expect(screen.getByRole('region', { name: 'Install BFire' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Keep ₿Fire on your home screen' })).toBeTruthy()
    expect(screen.getByText('Open the browser menu, then choose Install app or Add to Home Screen.')).toBeTruthy()
  })

  it('shows the prompt on the landing page and on Market', async () => {
    renderShell('/')
    expect(await screen.findByRole('heading', { name: /Pull up\s+to the fire/i })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Install BFire' })).toBeTruthy()
    cleanup()
    resetPwaInstallForTests()
    renderShell('/listings')
    expect(await screen.findByRole('heading', { name: 'Market' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Install BFire' })).toBeTruthy()
  })

  it('offers a one-tap Install BFire button when the browser fires beforeinstallprompt', async () => {
    const user = userEvent.setup()
    const { event, prompt } = fakeInstallPrompt()
    renderPrompt()
    window.dispatchEvent(event)
    const install = await screen.findByRole('button', { name: 'Install BFire' })
    await user.click(install)
    expect(prompt).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Install BFire' })).toBeNull()
    })
  })

  it('shows iOS Safari Add to Home Screen steps when the native prompt is unavailable', () => {
    stubUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1', {
      platform: 'iPhone',
      maxTouchPoints: 5,
    })
    resetPwaInstallForTests()
    renderPrompt()
    expect(screen.getByText('Tap Share, then Add to Home Screen.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Install BFire' })).toBeNull()
  })

  it('hides once the app is running in standalone mode', () => {
    stubMatchMedia(true)
    resetPwaInstallForTests()
    renderPrompt()
    expect(screen.queryByRole('region', { name: 'Install BFire' })).toBeNull()
  })

  it('hides after the visitor dismisses it and stays hidden on the next visit', async () => {
    const user = userEvent.setup()
    renderPrompt()
    await user.click(screen.getByRole('button', { name: 'Not now' }))
    expect(screen.queryByRole('region', { name: 'Install BFire' })).toBeNull()
    expect(localStorage.getItem(`bfire:${STORAGE_KEYS.pwaInstallDismissed}`)).toBe('true')
    cleanup()
    resetPwaInstallForTests()
    renderPrompt()
    expect(screen.queryByRole('region', { name: 'Install BFire' })).toBeNull()
  })

  it('hides after the appinstalled event', async () => {
    renderPrompt()
    expect(screen.getByRole('region', { name: 'Install BFire' })).toBeTruthy()
    window.dispatchEvent(new Event('appinstalled'))
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Install BFire' })).toBeNull()
    })
  })
})
