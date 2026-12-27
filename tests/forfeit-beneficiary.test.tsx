/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import type { Event as NostrEvent } from 'nostr-tools'
import { AppStateProvider } from '../src/state/AppState'
import { BtcPriceProvider } from '../src/state/BtcPrice'
import { SellPage } from '../src/pages/Sell'
import { BtcOfferPage } from '../src/pages/BtcOffer'
import { ForfeitBeneficiary } from '../src/components/ForfeitBeneficiary'
import { DEFAULT_FORFEIT } from '../src/protocol/constants'

const fetchListings = vi.fn(async () => [] as NostrEvent[])
const onRelayReconnect = vi.fn(() => () => {})

vi.mock('../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/relays')>()
  return {
    ...actual,
    fetchListings: (...args: unknown[]) => fetchListings(...args),
    queryEvents: async () => [],
    onRelayReconnect: (...args: unknown[]) => onRelayReconnect(...args),
  }
})

function renderSell() {
  return render(
    <AppStateProvider>
      <BtcPriceProvider>
        <MemoryRouter>
          <SellPage />
        </MemoryRouter>
      </BtcPriceProvider>
    </AppStateProvider>,
  )
}

function renderBtcOffer() {
  return render(
    <AppStateProvider>
      <BtcPriceProvider>
        <MemoryRouter>
          <BtcOfferPage />
        </MemoryRouter>
      </BtcPriceProvider>
    </AppStateProvider>,
  )
}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(true))
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [])
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('default forfeit beneficiary UI', () => {
  it('shows the maintainer Lightning Address as a verified default', () => {
    render(
      <ForfeitBeneficiary
        listing={{
          forfeit: DEFAULT_FORFEIT,
          forfeitAddress: DEFAULT_FORFEIT,
          forfeitLabel: '₿Fire Protocol Maintainers',
        }}
      />,
    )
    expect(screen.getByText('₿Fire Protocol Maintainers')).toBeTruthy()
    expect(screen.getByText(/bfire@ambosspay\.com/)).toBeTruthy()
    expect(screen.getByText('Verified beneficiary')).toBeTruthy()
  })

  it('omits the address separator when a custom forfeit address is still empty', () => {
    render(
      <ForfeitBeneficiary
        listing={{
          forfeit: '',
          forfeitAddress: '',
          forfeitLabel: 'Custom forfeit address',
        }}
      />,
    )
    expect(screen.getByText('Custom forfeit address')).toBeTruthy()
    expect(screen.queryByText(/Custom forfeit address ·/)).toBeNull()
    expect(screen.getByText(/if the seller controls this address/i)).toBeTruthy()
  })

  it('defaults the sell form to ₿Fire Protocol Maintainers and keeps OpenSats plus custom input', async () => {
    const user = userEvent.setup()
    renderSell()

    await user.click(screen.getByText('More options'))

    const maintainers = await screen.findByRole('radio', { name: /₿Fire Protocol Maintainers · bfire@ambosspay\.com/ })
    const opensats = screen.getByRole('radio', { name: /OpenSats · opensats@npub\.cash/ })
    const custom = screen.getByRole('radio', { name: 'Custom / unverified forfeit address' })

    expect(maintainers).toHaveProperty('checked', true)
    expect(opensats).toHaveProperty('checked', false)
    expect(custom).toHaveProperty('checked', false)
    expect(screen.getAllByText(/bfire@ambosspay\.com/).length).toBeGreaterThan(0)

    expect(screen.getByText(/both people lose their deposits/)).toBeTruthy()

    await user.click(custom)
    await user.click(screen.getByText('Advanced: custom unverified forfeit'))
    // Every listing is real, so a custom destination must be an Arkade address that can receive the deposits.
    const customField = screen.getByLabelText(/forfeit address \(unverified\)/)
    await user.type(customField, 'neutral@example.com')
    expect(screen.getByText(/needs a valid ark1 forfeit address/)).toBeTruthy()
  })

  it('shows the maintainer default on the BTC offer form', () => {
    renderBtcOffer()
    expect(screen.getByText('₿Fire Protocol Maintainers')).toBeTruthy()
    expect(screen.getByText(/bfire@ambosspay\.com/)).toBeTruthy()
    expect(screen.getByText('Verified beneficiary')).toBeTruthy()
  })
})
