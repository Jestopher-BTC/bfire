/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { BtcPriceProvider } from '../src/state/BtcPrice'
import { resetBtcPriceCacheForTests } from '../src/lib/btcPrice'
import { ArrivalPage } from '../src/pages/Arrival'
import { TutorialPage } from '../src/pages/Tutorial'
import { BrandMark } from '../src/components/BrandMark'
import { Wordmark } from '../src/components/Wordmark'

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('bfire:btcUsd', JSON.stringify({ usdPerBtc: 100_000, fetchedAt: Date.now(), source: 'test' }))
  resetBtcPriceCacheForTests()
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
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  resetBtcPriceCacheForTests()
  vi.unstubAllGlobals()
})

describe('arrival', () => {
  it('renders the Bitcoin wordmark as ₿Fire', () => {
    render(<Wordmark />)
    expect(screen.getByText('₿Fire')).toBeTruthy()
    expect(document.querySelector('.btc-b g')?.getAttribute('transform')).toBe('skewX(-16.962)')
  })

  it('renders the carved timber pyramid brand mark', () => {
    render(<BrandMark />)
    expect(document.querySelector('svg.mark')).toBeTruthy()
  })

  it('shows the Arrival copy and both ways in', () => {
    render(
      <MemoryRouter>
        <ArrivalPage />
      </MemoryRouter>,
    )
    expect(screen.getByRole('heading', { name: /Pull up\s+to the fire/i })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Sell something' }).getAttribute('href')).toBe('/sell')
    expect(screen.getByRole('link', { name: 'Browse items' }).getAttribute('href')).toBe('/listings')
    expect(screen.getByRole('link', { name: 'Practice first' }).getAttribute('href')).toBe('/tutorial')
  })
})
