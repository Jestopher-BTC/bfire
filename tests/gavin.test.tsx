/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Shell } from '../src/components/Shell'
import { TradePage } from '../src/pages/Trade'
import { TutorialPage } from '../src/pages/Tutorial'
import { gavinListing, sampleListings } from '../src/sandbox/samples'
import { AppStateProvider } from '../src/state/AppState'
import { BtcPriceProvider } from '../src/state/BtcPrice'

vi.mock('../src/nostr/relays', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nostr/relays')>()),
  fetchListings: async () => [],
  queryEvents: async () => [],
  onRelayReconnect: () => () => {},
}))

type User = ReturnType<typeof userEvent.setup>
const gavin = () => screen.getByRole('complementary', { name: 'Gavin' }).textContent
const press = async (user: User, name: string | RegExp) => user.click(await screen.findByRole('button', { name }, { timeout: 4_000 }))

/** A new visitor: no account, and never in Practice. */
async function begin(choice: 'I want to sell' | 'I want to buy') {
  const user = userEvent.setup()
  render(
    <AppStateProvider>
      <BtcPriceProvider>
        <MemoryRouter initialEntries={['/tutorial']}>
          <Routes>
            <Route element={<Shell />}>
              <Route path="/tutorial" element={<TutorialPage />} />
              <Route path="/trades/:id" element={<TradePage />} />
              <Route path="/welcome" element={<p>Sign up</p>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </BtcPriceProvider>
    </AppStateProvider>,
  )
  await press(user, choice)
  return user
}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:btcUsd', JSON.stringify({ usdPerBtc: 100_000, fetchedAt: Date.now(), source: 'test' }))
})
afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('practice with Gavin on the real trade page', () => {
  it('walks a seller from the offer to getting paid', async () => {
    const user = await begin('I want to sell')
    await waitFor(() => expect(gavin()).toMatch(/that is my offer/), { timeout: 4_000 })
    expect(gavin()).toMatch(/No real money moves/)
    await press(user, 'Accept')
    await press(user, 'Confirm accept')
    await waitFor(() => expect(gavin()).toMatch(/neither of us can open alone/))
    await press(user, /^Lock /)
    await press(user, /^Confirm/)
    await waitFor(() => expect(gavin()).toMatch(/hand me the wheel/), { timeout: 4_000 })
    await press(user, 'I handed it over')
    await press(user, /^Confirm/)
    await waitFor(() => expect(gavin()).toMatch(/You got paid/), { timeout: 4_000 })
    expect(screen.getByRole('link', { name: 'Sell something for real' }).getAttribute('href')).toBe('/sell')
    expect(localStorage.getItem('bfire:session')).toBeNull()
    expect(localStorage.getItem('bfire:sandbox')).toBe('false')
  }, 20_000)

  it('walks a buyer to paying, and lets them back out safely', async () => {
    const user = await begin('I want to buy')
    await press(user, 'Send offer')
    await press(user, /^Lock /)
    await press(user, /^Confirm/)
    await waitFor(() => expect(gavin()).toMatch(/public place, in daylight/), { timeout: 4_000 })
    await press(user, 'Something is wrong')
    await press(user, 'Ask for a full refund')
    await press(user, 'Confirm refund request')
    await waitFor(() => expect(gavin()).toMatch(/we both got every cent back/), { timeout: 4_000 })
  }, 20_000)

  it('has no role switch, because Gavin is the other person', async () => {
    await begin('I want to sell')
    await waitFor(() => expect(gavin()).toBeTruthy())
    expect(screen.queryByRole('group', { name: 'Viewing as' })).toBeNull()
    fireEvent.focus(window)
    expect(screen.queryByText('Sign up')).toBeNull()
  })

  it('keeps the practice wheel out of the Market', () => {
    expect(sampleListings().some((item) => item.d === gavinListing().d)).toBe(false)
    expect(gavinListing().sample).toBe(true)
  })
})
