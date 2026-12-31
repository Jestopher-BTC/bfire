/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { Event as NostrEvent } from 'nostr-tools'
import { AppStateProvider } from '../../src/state/AppState'
import { ActionFeedbackProvider } from '../../src/state/ActionFeedback'
import { SettingsPage } from '../../src/pages/Settings'
import { setV03TradesEnabled, v03TradesEnabled } from '../../src/lib/v03Trades'

const fetchListings = vi.fn(async () => [] as NostrEvent[])

vi.mock('../../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/nostr/relays')>()
  return {
    ...actual,
    fetchListings: (...args: unknown[]) => fetchListings(...args),
    queryEvents: async () => [],
    onRelayReconnect: () => () => {},
  }
})

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(true))
  setV03TradesEnabled(false)
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('package 6 Settings beta switch', () => {
  it('S4 turns the beta on only from Settings, with a warning', async () => {
    const user = userEvent.setup()
    render(
      <AppStateProvider>
        <ActionFeedbackProvider>
          <MemoryRouter initialEntries={['/settings']}>
            <Routes>
              <Route path="/settings" element={<SettingsPage />} />
            </Routes>
          </MemoryRouter>
        </ActionFeedbackProvider>
      </AppStateProvider>,
    )
    expect(await screen.findByRole('heading', { name: 'You' })).toBeTruthy()
    await user.click(screen.getByText('Advanced'))
    await user.click(screen.getByText('v0.3 trades'))
    expect(screen.getByText(/This is beta software/)).toBeTruthy()
    await user.click(screen.getByLabelText('Turn on v0.3 trades'))
    expect(v03TradesEnabled()).toBe(true)
    await user.click(screen.getByLabelText('Turn on v0.3 trades'))
    expect(v03TradesEnabled()).toBe(false)
  })
})
