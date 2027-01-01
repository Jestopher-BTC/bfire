/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { Event as NostrEvent } from 'nostr-tools'
import { AppStateProvider } from '../src/state/AppState'
import { ActionFeedbackProvider } from '../src/state/ActionFeedback'
import { SettingsPage } from '../src/pages/Settings'
import { LogsPage } from '../src/pages/Logs'
import { TESTER_LOG_SETTINGS_KEY, TESTER_LOG_UPLOAD_LABEL, resetTesterLogUploadForTests } from '../src/lib/testerLogUpload'
import { resetDiagLogForTests } from '../src/lib/diagLog'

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
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/settings/logs" element={<LogsPage />} />
          </Routes>
        </MemoryRouter>
      </ActionFeedbackProvider>
    </AppStateProvider>,
  )
}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(true))
  resetDiagLogForTests()
  resetTesterLogUploadForTests()
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [])
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  resetDiagLogForTests()
  resetTesterLogUploadForTests()
  vi.unstubAllEnvs()
})

describe('tester log upload settings', () => {
  it('hides the Mutinynet upload switch on the default mainnet Settings page', async () => {
    renderSettingsApp('/settings')
    expect(await screen.findByRole('heading', { name: 'You' })).toBeTruthy()
    expect(screen.queryByLabelText(TESTER_LOG_UPLOAD_LABEL)).toBeNull()
    expect(screen.queryByText('Mutinynet testing')).toBeNull()
  })

  it('shows an off-by-default labelled switch on Mutinynet and persists opt-in', async () => {
    vi.stubEnv('VITE_ARKADE_NETWORK', 'mutinynet')
    const user = userEvent.setup()
    renderSettingsApp('/settings')
    const toggle = await screen.findByLabelText(TESTER_LOG_UPLOAD_LABEL)
    expect(toggle).toHaveProperty('checked', false)
    expect(screen.getByText(/never sends keys, nsecs, seeds, mnemonics, wallet secrets, or raw message text/i)).toBeTruthy()
    await user.click(toggle)
    expect(toggle).toHaveProperty('checked', true)
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem(TESTER_LOG_SETTINGS_KEY) ?? '{}')).toMatchObject({ enabled: true }),
    )
    expect(screen.getByText(/Not sending: waiting for the first upload|Last sent /)).toBeTruthy()
  })
})
