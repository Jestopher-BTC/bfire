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
import { SettingsPage } from '../src/pages/Settings'
import { LogsPage } from '../src/pages/Logs'
import { viewTitleForPath } from '../src/lib/nav'
import { DIAG_SETTINGS_KEY, diagLog, resetDiagLogForTests, setDiagEnabled } from '../src/lib/diagLog'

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
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [])
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  resetDiagLogForTests()
})

describe('settings logs page', () => {
  it('titles /settings/logs as Logs', () => {
    expect(viewTitleForPath('/settings/logs')).toBe('Logs')
    expect(viewTitleForPath('/settings')).toBe('You')
  })

  it('keeps Settings free of the inline log dump and links to /settings/logs under Advanced', async () => {
    const user = userEvent.setup()
    renderSettingsApp('/settings')

    expect(await screen.findByRole('heading', { name: 'You' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Handshake log' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Trade log' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Copy JSON' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Clear log' })).toBeNull()
    expect(document.querySelector('[data-log-viewer]')).toBeNull()

    await user.click(screen.getByText('Advanced'))
    const logsLink = screen.getByRole('link', { name: 'Protocol & sync logs' })
    expect(logsLink.getAttribute('href')).toBe('/settings/logs')

    await user.click(screen.getByLabelText('Show advanced tools'))
    expect(screen.queryByRole('heading', { name: 'Handshake log' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Trade log' })).toBeNull()
    expect(document.querySelector('pre')).toBeNull()
    expect(screen.getByText(/Local debug logging is on by default/)).toBeTruthy()
    expect(screen.queryByText('Send redacted protocol and sync logs to the test.bfire.org collector')).toBeNull()
  })

  it('renders the full log viewer with copy and clear controls on /settings/logs', async () => {
    setDiagEnabled(true)
    diagLog('ui', 'settings-logs-test', { ok: true })
    renderSettingsApp('/settings/logs')

    expect(await screen.findByRole('heading', { name: 'Protocol & sync logs' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Back to Settings' }).getAttribute('href')).toBe('/settings')
    expect(screen.getByRole('heading', { name: 'Diagnostic logging' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy JSON' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Clear log' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Handshake and trade log' })).toBeTruthy()
    expect(document.querySelector('[data-log-viewer="diagnostic"]')?.textContent).toMatch(/settings-logs-test/)
  })

  it('keeps local diagnostic logging on, remote streaming off, and persists an explicit opt-out', async () => {
    const user = userEvent.setup()
    renderSettingsApp('/settings/logs')

    const localToggle = await screen.findByLabelText('Enable local diagnostic logging')
    const remoteToggle = screen.getByLabelText('Stream logs to bfire.org collector (/api/debug-log)')
    expect(localToggle).toHaveProperty('checked', true)
    expect(remoteToggle).toHaveProperty('checked', false)
    expect(screen.getByText(/Remote streaming to the collector starts only after you create an account/)).toBeTruthy()
    expect(screen.getByText(/Turn either toggle off anytime/)).toBeTruthy()

    await user.click(remoteToggle)
    expect(remoteToggle).toHaveProperty('checked', true)
    expect(JSON.parse(localStorage.getItem(DIAG_SETTINGS_KEY) ?? '{}')).toMatchObject({
      enabled: true,
      remoteEnabled: true,
    })

    await user.click(remoteToggle)
    expect(remoteToggle).toHaveProperty('checked', false)
    expect(JSON.parse(localStorage.getItem(DIAG_SETTINGS_KEY) ?? '{}')).toMatchObject({
      enabled: true,
      remoteEnabled: false,
    })

    await user.click(localToggle)
    expect(localToggle).toHaveProperty('checked', false)
    expect(remoteToggle).toHaveProperty('checked', false)
    expect(JSON.parse(localStorage.getItem(DIAG_SETTINGS_KEY) ?? '{}')).toMatchObject({
      enabled: false,
      remoteEnabled: false,
    })
  })
})
