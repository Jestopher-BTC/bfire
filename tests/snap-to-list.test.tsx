/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import type { Event as NostrEvent } from 'nostr-tools'
import { AppStateProvider } from '../src/state/AppState'
import { SellPage } from '../src/pages/Sell'
import { SettingsPage } from '../src/pages/Settings'
import { ActionFeedbackProvider } from '../src/state/ActionFeedback'
import { SNAP_DEFAULT_L402_ENDPOINT, loadSnapEndpointUrl, saveSnapToListEnabled } from '../src/lib/snapToList'

const fetchListings = vi.fn(async () => [] as NostrEvent[])

vi.mock('../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/relays')>()
  return {
    ...actual,
    fetchListings: (...args: unknown[]) => fetchListings(...args),
    publishEvent: async (event: NostrEvent) => ({ ok: ['wss://relay.example'], failed: [], reasons: {}, event }),
    fetchListingByShareId: async () => null,
    queryEvents: async () => [],
    onRelayReconnect: () => () => {},
  }
})

function renderSell() {
  return render(
    <AppStateProvider>
      <MemoryRouter>
        <SellPage />
      </MemoryRouter>
    </AppStateProvider>,
  )
}

function renderSettings() {
  return render(
    <AppStateProvider>
      <ActionFeedbackProvider>
        <MemoryRouter>
          <SettingsPage />
        </MemoryRouter>
      </ActionFeedbackProvider>
    </AppStateProvider>,
  )
}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [])
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('Snap to List experimental gate', () => {
  it('hides Snap to List on Sell and the L402 endpoint in Settings by default', async () => {
    const user = userEvent.setup()
    renderSell()
    expect(screen.getByRole('heading', { name: 'Sell something' })).toBeTruthy()
    expect(screen.getByPlaceholderText('Floor lamp')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Start Snap to List' })).toBeNull()
    expect(screen.queryByText('Snap to List')).toBeNull()
    expect(screen.queryByText('Preview')).toBeNull()
    expect(screen.queryByText('Or list it yourself.')).toBeNull()

    cleanup()
    renderSettings()
    expect(screen.getByText('Experimental features')).toBeTruthy()
    await user.click(screen.getByText('Snap to List (Preview)'))
    expect(screen.getByRole('button', { name: 'Off' })).toBeTruthy()
    expect(screen.queryByPlaceholderText(SNAP_DEFAULT_L402_ENDPOINT)).toBeNull()
    expect(screen.queryByText(/Snap-to-List L402 Endpoint URL/)).toBeNull()
  })

  it('shows Snap to List on Sell and the L402 endpoint after the experimental toggle is turned on', async () => {
    const user = userEvent.setup()
    renderSettings()
    await user.click(screen.getByText('Snap to List (Preview)'))
    await user.click(screen.getByRole('button', { name: 'On' }))
    const endpointInput = screen.getByPlaceholderText(SNAP_DEFAULT_L402_ENDPOINT) as HTMLInputElement
    expect(endpointInput.value).toBe(SNAP_DEFAULT_L402_ENDPOINT)
    expect(screen.getByRole('button', { name: 'Reset to default' })).toBeTruthy()

    cleanup()
    renderSell()
    expect(screen.getByRole('button', { name: 'Start Snap to List' })).toBeTruthy()
    expect(screen.getByText('Live endpoint')).toBeTruthy()
  })

  it('lets Settings clear the default endpoint for preview and reset it afterward', async () => {
    const user = userEvent.setup()
    saveSnapToListEnabled(true)
    renderSettings()
    await user.click(screen.getByText('Snap to List (Preview)'))
    const endpointInput = screen.getByPlaceholderText(SNAP_DEFAULT_L402_ENDPOINT) as HTMLInputElement
    expect(endpointInput.value).toBe(SNAP_DEFAULT_L402_ENDPOINT)

    await user.clear(endpointInput)
    await user.click(screen.getByRole('button', { name: 'Save endpoint' }))
    expect(loadSnapEndpointUrl()).toBe('')
    expect(screen.getByText('Preview mode. No live L402 endpoint is set.')).toBeTruthy()

    cleanup()
    renderSell()
    expect(screen.getByText('Preview')).toBeTruthy()

    cleanup()
    renderSettings()
    await user.click(screen.getByText('Snap to List (Preview)'))
    expect((screen.getByPlaceholderText(SNAP_DEFAULT_L402_ENDPOINT) as HTMLInputElement).value).toBe('')
    await user.click(screen.getByRole('button', { name: 'Reset to default' }))
    expect(loadSnapEndpointUrl()).toBe(SNAP_DEFAULT_L402_ENDPOINT)
    expect((screen.getByPlaceholderText(SNAP_DEFAULT_L402_ENDPOINT) as HTMLInputElement).value).toBe(
      SNAP_DEFAULT_L402_ENDPOINT,
    )
  })
})

describe('Snap to List on the Sell screen', () => {
  beforeEach(() => {
    saveSnapToListEnabled(true)
  })

  it('keeps the manual form and opens a structured preview flow from a demo scenario', async () => {
    const user = userEvent.setup()
    renderSell()

    expect(screen.getByRole('heading', { name: 'Sell something' })).toBeTruthy()
    expect(screen.getByPlaceholderText('Floor lamp')).toBeTruthy()
    expect(screen.getByText('Live endpoint')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Start Snap to List' }))
    expect(screen.getByRole('heading', { name: 'Snap to List' })).toBeTruthy()
    expect(screen.queryByPlaceholderText('Floor lamp')).toBeNull()
    expect(screen.queryByRole('textbox', { name: /prompt|chat/i })).toBeNull()

    await user.click(screen.getByRole('button', { name: /One camera, several angles/ }))
    await user.click(screen.getByRole('button', { name: 'Continue to L402 invoice' }))
    expect(screen.getByText(/200 sats/)).toBeTruthy()
    expect(screen.getByText(/lnbc2000n1pvwsnap2listpreview/)).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Simulate L402 Payment (Preview)' }))
    expect(await screen.findByRole('heading', { name: 'Draft deck' }, { timeout: 4000 })).toBeTruthy()
    expect(screen.getByDisplayValue('Canon AE-1 Program 35mm film camera')).toBeTruthy()
    expect(screen.getAllByText(/preview \/ example data/).length).toBeGreaterThan(0)
    expect(screen.getByText(/Sold comps/)).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Load into Sell Form' }))
    expect(screen.getByRole('heading', { name: 'Sell something' })).toBeTruthy()
    expect((screen.getByPlaceholderText('Floor lamp') as HTMLInputElement).value).toMatch(/Canon AE-1 Program/)
    expect((screen.getByPlaceholderText('Works well. Small scratch on the base.') as HTMLTextAreaElement).value).toMatch(
      /Condition:/,
    )
  })

  it('builds a three-card deck for the table demo and can skip a card', async () => {
    const user = userEvent.setup()
    renderSell()
    await user.click(screen.getByRole('button', { name: 'Start Snap to List' }))
    await user.click(screen.getByRole('button', { name: /Clear a table — 3 items at once/ }))
    await user.click(screen.getByRole('button', { name: 'Continue to L402 invoice' }))
    expect(screen.getByText(/500 sats/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Simulate L402 Payment (Preview)' }))
    expect(await screen.findByRole('heading', { name: 'Draft deck' }, { timeout: 4000 })).toBeTruthy()
    expect(screen.getByDisplayValue('Sony WH-1000XM4 wireless headphones')).toBeTruthy()
    expect(screen.getByDisplayValue('Keychron K2 mechanical keyboard')).toBeTruthy()
    expect(screen.getByDisplayValue('Vintage city bicycle, 54cm')).toBeTruthy()
    expect(screen.getAllByText(/Lithium battery · Ground only/).length).toBeGreaterThan(0)
    expect(screen.getByText('Local Pickup')).toBeTruthy()

    const keepButtons = screen.getAllByRole('button', { name: 'Keep' })
    await user.click(keepButtons[1]!)
    expect(screen.getByRole('button', { name: 'Skip' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Publish Selected (2)' })).toBeTruthy()
  })
})
