/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { AppStateProvider } from '../src/state/AppState'
import { BtcPriceProvider } from '../src/state/BtcPrice'
import { ArrivalPage } from '../src/pages/Arrival'
import { TutorialPage } from '../src/pages/Tutorial'
import { Wordmark } from '../src/components/Wordmark'

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  )
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
})

describe('arrival and woodcut tutorial', () => {
  it('renders the Bitcoin wordmark as ₿Fire', () => {
    render(<Wordmark />)
    expect(screen.getByText('₿Fire')).toBeTruthy()
  })

  it('shows the Arrival copy and both ways in', () => {
    render(
      <MemoryRouter>
        <ArrivalPage />
      </MemoryRouter>,
    )
    expect(screen.getByRole('heading', { name: /Pull up\s+to the fire/i })).toBeTruthy()
    expect(screen.getByText('Zero-server peer-to-peer trading. Mutual deposits keep both sides honest.')).toBeTruthy()
    expect(screen.getByRole('link', { name: /Learn how to trade/i }).getAttribute('href')).toBe('/tutorial')
    expect(screen.getByRole('link', { name: 'Start trading' }).getAttribute('href')).toBe('/listings')
  })

  it('lets a traveler pick a practice item and see escrow math', async () => {
    const user = userEvent.setup()
    render(
      <AppStateProvider>
        <BtcPriceProvider>
          <MemoryRouter initialEntries={['/tutorial']}>
            <Routes>
              <Route path="/tutorial" element={<TutorialPage />} />
              <Route path="/listings" element={<p>Listings</p>} />
            </Routes>
          </MemoryRouter>
        </BtcPriceProvider>
      </AppStateProvider>,
    )

    expect(screen.getByRole('heading', { name: 'Pull up a log' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    expect(screen.getByRole('heading', { name: 'Gold that works on the Internet' })).toBeTruthy()
    expect(screen.getByText(/Cash App/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    expect(screen.getByRole('heading', { name: 'Pick your practice trade' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: /Ox/i }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    expect(screen.getByRole('heading', { name: 'No Sheriff. No Standoff.' })).toBeTruthy()
    expect(screen.getByText(/hand over the Ox first/)).toBeTruthy()
    expect(screen.getByText('You lock')).toBeTruthy()
  })
})
