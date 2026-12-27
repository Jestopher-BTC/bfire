/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { Event as NostrEvent } from 'nostr-tools'
import { AppStateProvider } from '../src/state/AppState'
import { ActionFeedbackProvider } from '../src/state/ActionFeedback'
import { BtcPriceProvider } from '../src/state/BtcPrice'
import { Shell } from '../src/components/Shell'
import { SettingsPage } from '../src/pages/Settings'
import { MarketPage } from '../src/pages/Market'
import { createLocalSession } from '../src/nostr/auth'
import { markOnboardingComplete } from '../src/lib/onboarding'
import { settingsDraftDirty } from '../src/lib/settingsDraft'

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

function renderSettingsApp(path = '/settings') {
  return render(
    <AppStateProvider>
      <ActionFeedbackProvider>
        <BtcPriceProvider>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route element={<Shell />}>
                <Route path="/settings" element={<SettingsPage />} />
                <Route path="/listings" element={<MarketPage />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </BtcPriceProvider>
      </ActionFeedbackProvider>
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

describe('settings unsaved changes', () => {
  it('detects dirty Settings fields against the saved values', () => {
    expect(
      settingsDraftDirty({
        displayName: 'Jesse',
        savedDisplayName: 'Jesse',
        lud16: 'jesse@strike.me',
        savedLud16: 'jesse@strike.me',
        relays: 'wss://relay.example',
        savedRelays: 'wss://relay.example',
        blossom: 'https://blossom.primal.net',
        savedBlossom: 'https://blossom.primal.net',
      }),
    ).toBe(false)
    expect(
      settingsDraftDirty({
        displayName: 'Jess',
        savedDisplayName: 'Jesse',
        lud16: 'jesse@strike.me',
        savedLud16: 'jesse@strike.me',
        relays: 'wss://relay.example',
        savedRelays: 'wss://relay.example',
        blossom: 'https://blossom.primal.net',
        savedBlossom: 'https://blossom.primal.net',
      }),
    ).toBe(true)
  })

  it('shows the Save changes bar when Settings is dirty and clears it after save', async () => {
    const user = userEvent.setup()
    renderSettingsApp('/settings')

    expect(await screen.findByRole('heading', { name: 'Account and vault' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull()

    await user.type(screen.getByLabelText('Name shown on this device'), 'Jesse')
    expect(screen.getByText('Unsaved changes')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Discard' })).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect((await screen.findAllByText('Settings saved ✓')).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull()
    expect(screen.getByLabelText('Name shown on this device')).toHaveProperty('value', 'Jesse')
  })

  it('asks before leaving Settings with unsaved changes', async () => {
    const user = userEvent.setup()
    renderSettingsApp('/settings')

    expect(await screen.findByRole('heading', { name: 'Account and vault' })).toBeTruthy()
    await user.type(screen.getByLabelText('Name shown on this device'), 'Jesse')
    await user.click(screen.getAllByRole('link', { name: 'Listings' })[0]!)

    expect(await screen.findByRole('dialog', { name: 'Leave Settings?' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Stay and save' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Discard & leave' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Account and vault' })).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Stay and save' }))
    expect((await screen.findAllByText('Settings saved ✓')).length).toBeGreaterThan(0)
    expect(screen.queryByRole('dialog', { name: 'Leave Settings?' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Account and vault' })).toBeTruthy()
  })

  it('discards unsaved Settings changes and leaves after confirmation', async () => {
    const user = userEvent.setup()
    renderSettingsApp('/settings')

    expect(await screen.findByRole('heading', { name: 'Account and vault' })).toBeTruthy()
    await user.type(screen.getByLabelText('Name shown on this device'), 'Jesse')
    await user.click(screen.getAllByRole('link', { name: 'Listings' })[0]!)
    expect(await screen.findByRole('dialog', { name: 'Leave Settings?' })).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Discard & leave' }))
    expect(await screen.findByRole('heading', { name: 'Listings' })).toBeTruthy()
  })

  it('registers a beforeunload guard while Settings is dirty', async () => {
    const user = userEvent.setup()
    renderSettingsApp('/settings')

    expect(await screen.findByRole('heading', { name: 'Account and vault' })).toBeTruthy()
    await user.type(screen.getByLabelText('Name shown on this device'), 'Jesse')

    const event = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })
})
