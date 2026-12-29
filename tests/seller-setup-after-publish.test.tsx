/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { Event as NostrEvent } from 'nostr-tools'
import { AppStateProvider } from '../src/state/AppState'
import { BtcPriceProvider } from '../src/state/BtcPrice'
import { resetBtcPriceCacheForTests } from '../src/lib/btcPrice'
import { markOnboardingComplete } from '../src/lib/onboarding'
import { createLocalSession } from '../src/nostr/auth'
import { SellPage } from '../src/pages/Sell'
import { ItemPage } from '../src/pages/Item'
import { resetPwaInstallForTests, type BeforeInstallPromptEvent } from '../src/lib/pwaInstall'
import { setTimerAlertsEnabled, timerAlertsEnabled } from '../src/lib/notifications'

const fetchListings = vi.fn(async () => [] as NostrEvent[])
const publishEvent = vi.fn(async (event: NostrEvent) => ({
  ok: ['wss://relay.example'],
  failed: [],
  reasons: {},
  event,
}))
const fetchListingByShareId = vi.fn(async () => null)
const onRelayReconnect = vi.fn(() => () => {})

vi.mock('../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/relays')>()
  return {
    ...actual,
    fetchListings: (...args: unknown[]) => fetchListings(...args),
    publishEvent: (...args: unknown[]) => publishEvent(...args),
    fetchListingByShareId: (...args: unknown[]) => fetchListingByShareId(...args),
    queryEvents: async () => [],
    onRelayReconnect: (...args: unknown[]) => onRelayReconnect(...args),
  }
})

vi.mock('../src/nostr/identity', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nostr/identity')>()),
  fetchBfireIdentity: async () => null,
  publishBfireIdentity: async () => ({ ok: ['wss://relay.example'], failed: [], reasons: {} }),
}))
vi.mock('../src/lib/placeSearch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/placeSearch')>()
  const offline = (query: string, options?: object) => actual.searchPlacesDetailed(query, { ...options, allowNetwork: false })
  return { ...actual, searchPlacesDetailed: offline, searchPlaces: async (query: string) => (await offline(query)).hits }
})

class FakeNotification {
  static permission: NotificationPermission = 'default'
  static requestPermission = vi.fn(async () => {
    FakeNotification.permission = 'granted'
    return 'granted' as NotificationPermission
  })
  onclick: ((this: Notification, ev: Event) => unknown) | null = null
  close() {}
}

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

function renderSell(path = '/sell') {
  return render(
    <AppStateProvider>
      <BtcPriceProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/sell" element={<SellPage />} />
            <Route path="/l/:pubkey/:dTag" element={<ItemPage />} />
          </Routes>
        </MemoryRouter>
      </BtcPriceProvider>
    </AppStateProvider>,
  )
}

async function publishListing(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText('What is it?'), 'Film camera')
  await user.type(screen.getByLabelText('Price in dollars'), '45')
  await user.type(screen.getByRole('combobox', { name: 'Your town or ZIP code' }), 'chicago')
  await user.click(screen.getByLabelText('What is it?'))
  await user.click(screen.getByRole('button', { name: 'Put it up for sale' }))
  await screen.findByText(/We found Chicago/)
  await user.click(screen.getByRole('button', { name: 'Put it up for sale' }))
  expect(await screen.findByRole('heading', { name: 'Your item is for sale' })).toBeTruthy()
}

beforeEach(async () => {
  localStorage.clear()
  resetPwaInstallForTests()
  stubMatchMedia(false)
  stubUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36')
  FakeNotification.permission = 'default'
  FakeNotification.requestPermission.mockClear()
  FakeNotification.requestPermission.mockImplementation(async () => {
    FakeNotification.permission = 'granted'
    return 'granted'
  })
  vi.stubGlobal('Notification', FakeNotification)
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [])
  publishEvent.mockClear()
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(false))
  resetBtcPriceCacheForTests()
  localStorage.setItem('bfire:btcUsd', JSON.stringify({ usdPerBtc: 100_000, fetchedAt: Date.now(), source: 'test' }))
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
  const session = { ...(await createLocalSession('')), tradeSecretHex: '11'.repeat(32), tradePubkey: '22'.repeat(32), vaultUnlocked: true, vaultLock: 'none' }
  localStorage.setItem('bfire:session', JSON.stringify(session))
  markOnboardingComplete(session.pubkey)
})

afterEach(() => {
  cleanup()
  resetPwaInstallForTests()
  localStorage.clear()
  vi.unstubAllGlobals()
})

describe('seller setup after publishing a listing', () => {
  it('shows the post-publish setup prompt with PWA install and notification setup', async () => {
    const user = userEvent.setup()
    const { event } = fakeInstallPrompt()
    renderSell()
    await publishListing(user)
    act(() => void window.dispatchEvent(event))

    const card = screen.getByRole('region', { name: "Don't miss offers" })
    expect(card).toBeTruthy()
    expect(screen.getByText('Listing live — finish setup')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Install the BFire app' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Turn on notifications' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Turn on notifications' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'See your item' })).toBeTruthy()
  })

  it('offers a one-tap Install BFire button when the browser can install the PWA', async () => {
    const user = userEvent.setup()
    const { event, prompt } = fakeInstallPrompt()
    renderSell()
    await publishListing(user)
    act(() => void window.dispatchEvent(event))

    await user.click(await screen.findByRole('button', { name: 'Install BFire' }))
    expect(prompt).toHaveBeenCalledTimes(1)
  })

  it('turns on notifications from the setup card and updates state', async () => {
    const user = userEvent.setup()
    renderSell()
    await publishListing(user)

    await user.click(screen.getByRole('button', { name: 'Turn on notifications' }))
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      expect(timerAlertsEnabled()).toBe(true)
      expect(FakeNotification.permission).toBe('granted')
    })
    expect(screen.queryByRole('button', { name: 'Turn on notifications' })).toBeNull()
    expect(screen.getByText('Notifications are on.')).toBeTruthy()
  })

  it('shows only the notification step when the app is already installed', async () => {
    stubMatchMedia(true)
    resetPwaInstallForTests()
    const user = userEvent.setup()
    renderSell()
    await publishListing(user)

    expect(screen.getByRole('region', { name: "Don't miss offers" })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Install the BFire app' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Turn on notifications' })).toBeTruthy()
  })

  it('shows only the PWA step when notifications are already enabled', async () => {
    FakeNotification.permission = 'granted'
    setTimerAlertsEnabled(true)
    const user = userEvent.setup()
    const { event } = fakeInstallPrompt()
    renderSell()
    await publishListing(user)
    act(() => void window.dispatchEvent(event))

    expect(screen.getByRole('region', { name: "Don't miss offers" })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Install the BFire app' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Turn on notifications' })).toBeNull()
  })

  it('omits the prompt when the PWA is installed and notifications are already enabled', async () => {
    stubMatchMedia(true)
    resetPwaInstallForTests()
    FakeNotification.permission = 'granted'
    setTimerAlertsEnabled(true)
    const user = userEvent.setup()
    renderSell()
    await publishListing(user)

    expect(screen.queryByRole('region', { name: "Don't miss offers" })).toBeNull()
    expect(screen.getByRole('link', { name: 'See your item' })).toBeTruthy()
  })

  it('shows one blocked-notifications tip after the browser denies permission', async () => {
    const user = userEvent.setup()
    FakeNotification.requestPermission.mockImplementation(async () => {
      FakeNotification.permission = 'denied'
      return 'denied'
    })
    renderSell()
    await publishListing(user)

    await user.click(screen.getByRole('button', { name: 'Turn on notifications' }))
    expect(await screen.findByText('Notifications are blocked. Allow them in this browser’s site settings, then come back.')).toBeTruthy()
    expect(screen.getAllByText('Notifications are blocked. Allow them in this browser’s site settings, then come back.')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Turn on notifications' })).toBeNull()
  })

  it('hides the card after the seller dismisses it', async () => {
    const user = userEvent.setup()
    renderSell()
    await publishListing(user)

    expect(screen.getByRole('region', { name: "Don't miss offers" })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Not now' }))
    expect(screen.queryByRole('region', { name: "Don't miss offers" })).toBeNull()
    expect(screen.getByRole('link', { name: 'See your item' })).toBeTruthy()
  })

  it('keeps the setup card at the top of the published listing view', async () => {
    const user = userEvent.setup()
    renderSell()
    await publishListing(user)

    await user.click(screen.getByRole('link', { name: 'See your item' }))
    expect(await screen.findByRole('heading', { name: 'Film camera' })).toBeTruthy()
    expect(screen.getByRole('region', { name: "Don't miss offers" })).toBeTruthy()
  })

  it('does not send an iPhone seller to an empty installed app', async () => {
    stubUserAgent(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      { platform: 'iPhone', maxTouchPoints: 5 },
    )
    resetPwaInstallForTests()
    // Safari on an iPhone has no notifications outside an installed app.
    vi.stubGlobal('Notification', undefined)
    Reflect.deleteProperty(window, 'Notification')
    const user = userEvent.setup()
    renderSell()
    await publishListing(user)

    expect(screen.queryByText(/Add to Home Screen/)).toBeNull()
    expect(screen.queryByRole('region', { name: "Don't miss offers" })).toBeNull()
  })
})
