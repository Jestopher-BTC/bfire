/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { generateSecretKey } from 'nostr-tools/pure'
import type { Event as NostrEvent } from 'nostr-tools'
import { bytesToHex } from '../src/lib/bytes'
import { buildListingEvent, listingFromEvent } from '../src/protocol/listing'
import { AppStateProvider } from '../src/state/AppState'
import { ActionFeedbackProvider } from '../src/state/ActionFeedback'
import { ActionToast } from '../src/components/ActionToast'
import { WalletPage } from '../src/pages/Wallet'
import { SettingsPage } from '../src/pages/Settings'
import { ItemPage } from '../src/pages/Item'
import type { Listing } from '../src/types'
import type { ReactNode } from 'react'

const fetchListings = vi.fn(async () => [] as NostrEvent[])
const fetchListingByShareId = vi.fn(async () => null)
const onRelayReconnect = vi.fn(() => () => {})

vi.mock('../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/relays')>()
  return {
    ...actual,
    fetchListings: (...args: unknown[]) => fetchListings(...args),
    fetchListingByShareId: (...args: unknown[]) => fetchListingByShareId(...args),
    queryEvents: async () => [],
    onRelayReconnect: (...args: unknown[]) => onRelayReconnect(...args),
  }
})

const sellerSecret = generateSecretKey()
const sellerSecretHex = bytesToHex(sellerSecret)

function signedListing(): Listing {
  const event = buildListingEvent(
    {
      d: 'disclosure-camera',
      title: 'Disclosure camera',
      summary: 'A camera',
      description: 'A listing used for disclosure checks',
      priceSats: 42000,
      geohash: '9q8yy',
      location: 'San Francisco',
      bondRatio: 1,
      timeoutSec: 3600,
      forfeit: 'bfire@ambosspay.com',
      expirationHours: 24,
      image: '/listings/camera.svg',
      category: 'goods',
    },
    sellerSecretHex,
  )
  const listing = listingFromEvent(event, false)
  if (!listing) throw new Error('signed listing failed to parse')
  return listing
}

function renderWithFeedback(ui: ReactNode) {
  return render(
    <AppStateProvider>
      <ActionFeedbackProvider>
        <MemoryRouter>{ui}</MemoryRouter>
        <ActionToast />
      </ActionFeedbackProvider>
    </AppStateProvider>,
  )
}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(true))
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [])
  fetchListingByShareId.mockReset()
  fetchListingByShareId.mockImplementation(async () => null)
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('Lightning Address save confirmation', () => {
  it('shows inline Saved confirmation and a viewport toast on Payout', async () => {
    const user = userEvent.setup()
    renderWithFeedback(<WalletPage />)

    await user.type(screen.getByPlaceholderText('you@strike.me'), 'jesse@strike.me')
    await user.click(screen.getByRole('button', { name: 'Save Lightning Address' }))

    expect(await screen.findByRole('button', { name: 'Saved ✓' })).toBeTruthy()
    expect(screen.getByText(/Saved ✓ Withdrawals from your embedded BFire wallet/)).toBeTruthy()
    expect(document.querySelector('[data-inline-confirm="true"]')).toBeTruthy()
    expect(document.querySelector('[data-action-toast="true"]')?.textContent).toMatch(/Lightning Address saved ✓/)
  })

  it('shows inline Saved confirmation and a viewport toast on Settings', async () => {
    const user = userEvent.setup()
    renderWithFeedback(<SettingsPage />)

    const field = screen.getByLabelText('Lightning Address')
    await user.clear(field)
    await user.type(field, 'jesse@strike.me')
    await user.click(screen.getByRole('button', { name: 'Save Lightning Address' }))

    expect(await screen.findByRole('button', { name: 'Saved ✓' })).toBeTruthy()
    expect(screen.getAllByText('Saved ✓').length).toBeGreaterThan(0)
    expect(document.querySelector('[data-action-toast="true"]')?.textContent).toMatch(/Lightning Address saved ✓/)
  })
})

describe('listing progressive disclosure', () => {
  it('keeps the item page focused until escrow details are expanded', async () => {
    const listing = signedListing()
    localStorage.setItem('bfire:listings', JSON.stringify([listing]))
    const user = userEvent.setup()
    render(
      <AppStateProvider>
        <ActionFeedbackProvider>
          <MemoryRouter initialEntries={[`/item/${listing.d}`]}>
            <Routes>
              <Route path="/item/:id" element={<ItemPage />} />
            </Routes>
          </MemoryRouter>
        </ActionFeedbackProvider>
      </AppStateProvider>,
    )

    expect(await screen.findByText('Disclosure camera')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy share link' })).toBeTruthy()
    const escrow = document.querySelector('[data-disclosure="escrow-bond"]') as HTMLDetailsElement
    const protocol = document.querySelector('[data-disclosure="listing-protocol"]') as HTMLDetailsElement
    expect(escrow.open).toBe(false)
    expect(protocol.open).toBe(false)

    await user.click(screen.getByText('How escrow & bond work ▾'))
    expect(escrow.open).toBe(true)
    expect(screen.getByText('You lock')).toBeTruthy()
    expect(document.querySelector('[data-deposit-ledger]')).toBeTruthy()

    await user.click(screen.getByText('Listing & protocol details ▾'))
    expect(protocol.open).toBe(true)
    expect(screen.getByText('If this trade times out')).toBeTruthy()
  })
})
