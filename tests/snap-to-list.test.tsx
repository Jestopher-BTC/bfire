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
import { SNAP_DEFAULT_SERVICE_URL, loadSnapEndpointUrl } from '../src/lib/snapToList'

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

describe('Snap to List live default', () => {
  it('shows Snap to List on Sell without an experimental toggle', async () => {
    renderSell()
    expect(screen.getByRole('heading', { name: 'Sell something' })).toBeTruthy()
    expect(screen.getByPlaceholderText('Floor lamp')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Take or choose photos' })).toBeTruthy()
    expect(screen.getByText('Snap to List')).toBeTruthy()
    expect(screen.queryByText('Preview')).toBeNull()
    expect(screen.queryByText('Live endpoint')).toBeNull()
    expect(screen.queryByText(/L402/)).toBeNull()
    expect(screen.getByText('Or list it yourself.')).toBeTruthy()
  })

  it('keeps the optional service URL under Advanced in Settings', async () => {
    const user = userEvent.setup()
    renderSettings()
    expect(screen.queryByText('Experimental features')).toBeNull()
    expect(screen.queryByText('Snap to List (Preview)')).toBeNull()
    expect(screen.getByText('Advanced')).toBeTruthy()

    await user.click(screen.getByText('Advanced'))
    const snapRow = document.getElementById('snap-to-list')
    expect(snapRow).toBeTruthy()
    await user.click(snapRow!.querySelector('summary')!)
    const urlInput = screen.getByPlaceholderText(SNAP_DEFAULT_SERVICE_URL) as HTMLInputElement
    expect(urlInput.value).toBe(SNAP_DEFAULT_SERVICE_URL)
    expect(screen.queryByText(/L402/)).toBeNull()
    expect(screen.queryByText(/macaroon/i)).toBeNull()

    await user.clear(urlInput)
    await user.type(urlInput, 'https://snap.example/custom')
    await user.click(screen.getByRole('button', { name: 'Save URL' }))
    expect(loadSnapEndpointUrl()).toBe('https://snap.example/custom')

    await user.click(screen.getByRole('button', { name: 'Reset to default' }))
    expect(loadSnapEndpointUrl()).toBe(SNAP_DEFAULT_SERVICE_URL)
    expect((screen.getByPlaceholderText(SNAP_DEFAULT_SERVICE_URL) as HTMLInputElement).value).toBe(
      SNAP_DEFAULT_SERVICE_URL,
    )
  })
})

describe('Snap to List on the Sell screen', () => {
  it('starts with photos, compact choices, and a priced scan button', async () => {
    const user = userEvent.setup()
    renderSell()

    await user.click(screen.getByRole('button', { name: 'Take or choose photos' }))
    expect(screen.getByRole('heading', { name: 'Snap to List' })).toBeTruthy()
    expect(screen.queryByPlaceholderText('Floor lamp')).toBeNull()
    expect(screen.getByText('Take or choose photos')).toBeTruthy()
    expect(screen.getByRole('button', { name: '1 item' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Multiple items' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Quick sale' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Market price' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Scan item · 200 sats/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /One camera, several angles/ })).toBeNull()
    expect(screen.queryByText(/L402/)).toBeNull()
    expect(screen.queryByText('Preview')).toBeNull()
    expect((screen.getByRole('button', { name: /Scan item · 200 sats/ }) as HTMLButtonElement).disabled).toBe(true)

    await user.click(screen.getByRole('button', { name: 'Multiple items' }))
    expect(screen.getByRole('button', { name: /Scan items · 500 sats/ })).toBeTruthy()
  })

  it('opens a single example listing from the subtle example link', async () => {
    const user = userEvent.setup()
    renderSell()
    await user.click(screen.getByRole('button', { name: 'Take or choose photos' }))
    await user.click(screen.getByRole('button', { name: 'See an example' }))
    expect(await screen.findByRole('heading', { name: 'Review your listing' }, { timeout: 4000 })).toBeTruthy()
    expect(screen.getByDisplayValue('Canon AE-1 Program 35mm film camera')).toBeTruthy()
    expect(screen.getByText(/Recent sales/)).toBeTruthy()
    expect(screen.queryByText(/L402/)).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Review & publish' }))
    expect(screen.getByRole('heading', { name: 'Sell something' })).toBeTruthy()
    expect((screen.getByPlaceholderText('Floor lamp') as HTMLInputElement).value).toMatch(/Canon AE-1 Program/)
    expect((screen.getByPlaceholderText('Works well. Small scratch on the base.') as HTMLTextAreaElement).value).toMatch(
      /Condition:/,
    )
  })

  it('builds a three-card example for multiple items and can skip a card', async () => {
    const user = userEvent.setup()
    renderSell()
    await user.click(screen.getByRole('button', { name: 'Take or choose photos' }))
    await user.click(screen.getByRole('button', { name: 'Multiple items' }))
    await user.click(screen.getByRole('button', { name: 'See an example' }))
    expect(await screen.findByRole('heading', { name: 'Review your listings' }, { timeout: 4000 })).toBeTruthy()
    expect(screen.getByDisplayValue('Sony WH-1000XM4 wireless headphones')).toBeTruthy()
    expect(screen.getByDisplayValue('Keychron K2 mechanical keyboard')).toBeTruthy()
    expect(screen.getByDisplayValue('Vintage city bicycle, 54cm')).toBeTruthy()
    expect(screen.getAllByText(/Lithium battery · Ground only/).length).toBeGreaterThan(0)
    expect(screen.getByText('Local Pickup')).toBeTruthy()

    const keepButtons = screen.getAllByRole('button', { name: 'Keep' })
    await user.click(keepButtons[1]!)
    expect(screen.getByRole('button', { name: 'Skip' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Publish selected (2)' })).toBeTruthy()
  })
})
