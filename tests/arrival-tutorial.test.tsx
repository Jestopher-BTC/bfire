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

describe('arrival and woodcut tutorial', () => {
  it('lets a traveler pick a practice item and see escrow math', async () => {
    const user = userEvent.setup()
    render(
      <BtcPriceProvider>
        <MemoryRouter initialEntries={['/tutorial']}>
          <Routes>
            <Route path="/tutorial" element={<TutorialPage />} />
            <Route path="/listings" element={<p>Listings</p>} />
          </Routes>
        </MemoryRouter>
      </BtcPriceProvider>,
    )

    const continueAfter = (node: Element | null) => {
      const advance = screen.getByRole('button', { name: 'Continue →' })
      expect(node).toBeTruthy()
      expect(advance.compareDocumentPosition(node as Node) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
      expect(advance.closest('.tutorial-nav')).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Skip tutorial' }).closest('.tutorial-nav')).toBeTruthy()
    }

    expect(screen.getByRole('heading', { name: 'Take a seat by the fire' })).toBeTruthy()
    expect(screen.getByText(/I’m Gavin—camp leader here/)).toBeTruthy()
    expect(screen.getByText(/no sheriff, no bank, and no middleman to undo a bad deal/)).toBeTruthy()
    expect(screen.queryByText(/out on Bitcoin/)).toBeNull()
    expect(screen.getByText('Woodcut tutorial · Chapter 1 of 6')).toBeTruthy()
    expect(screen.getByText('Gavin · Camp Leader')).toBeTruthy()
    expect(screen.getByText('Gavin')).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Gavin, Camp Leader' })).toBeTruthy()
    expect(document.querySelector('.trader-portrait')?.getAttribute('data-frame')).toBe('1')
    expect(document.querySelector('.tutorial-progress')?.getAttribute('aria-label')).toBe('Chapter 1 of 6')
    expect(document.querySelector('.tutorial-progress i')?.getAttribute('aria-label')).toBe('Chapter 1')
    continueAfter(document.querySelector('.tutorial-dialogue'))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    expect(screen.getByRole('heading', { name: 'Gold that works on the Internet' })).toBeTruthy()
    expect(screen.getByText('Woodcut tutorial · Chapter 2 of 6')).toBeTruthy()
    expect(document.querySelector('.trader-portrait')?.getAttribute('data-frame')).toBe('2')
    expect(screen.getByText(/So we keep a trail code/)).toBeTruthy()
    expect(screen.getByText(/nobody can freeze it, charge it back, or skim a 15% toll/)).toBeTruthy()
    expect(screen.getByText('Sats, dollars, and getting paid')).toBeTruthy()
    expect(screen.getByText(/you@wallet\.com/)).toBeTruthy()
    expect(screen.getByText(/cashtag@cash\.app/)).toBeTruthy()
    expect(screen.getAllByText(/Cash App/).length).toBeGreaterThan(0)
    continueAfter(document.querySelector('.tutorial-callout'))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    expect(screen.getByRole('heading', { name: 'Pick your practice trade' })).toBeTruthy()
    expect(screen.getByText(/I’ll play the Seller, you’re the Buyer/)).toBeTruthy()
    expect(screen.getByText('Woodcut tutorial · Chapter 3 of 6')).toBeTruthy()
    expect(document.querySelector('.trader-portrait')?.getAttribute('data-frame')).toBe('1')
    continueAfter(document.querySelector('.tutorial-goods'))
    await user.click(screen.getByRole('button', { name: /Ox/i }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    expect(screen.getByRole('heading', { name: 'No Sheriff. No Standoff.' })).toBeTruthy()
    expect(document.querySelector('.trader-portrait')?.getAttribute('data-frame')).toBe('2')
    expect(document.querySelector('.tutorial-scene img')?.getAttribute('src')).toBe('/tutorial/art-mad-escrow-scene.webp')
    expect(document.querySelector('.escrow-loop')).toBeNull()
    expect(screen.getByText(/hand over the ox first and you could vanish/)).toBeTruthy()
    expect(screen.getByText(/as Buyer and Seller/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'refundable bond' })).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'shared firepit lockbox' }).length).toBeGreaterThan(0)
    expect(screen.getByText(/Nobody wants a shootout/)).toBeTruthy()
    expect(screen.getByText('You (buyer) lock')).toBeTruthy()
    expect(screen.getByText('Gavin (seller) locks')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Mutual escrow' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'trail fund' })).toBeTruthy()
    expect(screen.getByText(/forfeit your own bond/)).toBeTruthy()
    expect(screen.getByText(/no dog in the fight/)).toBeTruthy()
    expect(screen.getByText('Woodcut tutorial · Chapter 4 of 6')).toBeTruthy()
    expect(screen.getByText('Item price')).toBeTruthy()
    expect(screen.getAllByText('Refundable bond').length).toBeGreaterThan(0)
    expect(screen.getByText("Seller's bond")).toBeTruthy()
    expect(screen.getAllByText('Total to lock').length).toBeGreaterThan(0)
    expect(document.querySelector('[data-deposit-ledger="buyer"]')).toBeTruthy()
    expect(document.querySelector('[data-deposit-ledger="seller"]')).toBeTruthy()
    expect(screen.getByText('Why a bond in the first place?')).toBeTruthy()
    expect(screen.getByText(/Why the extra bond\?/)).toBeTruthy()
    expect(screen.getByText(/crooked buyer could take the goods and walk off/)).toBeTruthy()
    expect(screen.getByText(/never a fee/)).toBeTruthy()
    expect(screen.getByText('You get 100% of it back.')).toBeTruthy()
    expect(
      screen.getAllByText(
        'Not a fee—you get 100% of your ~$95 · 95,000 sats bond back the moment you both sign off. You only pay the ~$95 item price.',
      ).length,
    ).toBeGreaterThan(0)
    continueAfter(document.querySelector('.tutorial-escrow'))
  })

  it('scrolls back to the top whenever the tutorial chapter changes or replays', async () => {
    const user = userEvent.setup()
    const scrollTo = vi.fn()
    window.scrollTo = scrollTo as typeof window.scrollTo
    const main = document.createElement('main')
    main.className = 'page'
    main.scrollTop = 240
    document.body.appendChild(main)

    render(
      <BtcPriceProvider>
        <MemoryRouter initialEntries={['/tutorial']}>
          <Routes>
            <Route path="/tutorial" element={<TutorialPage />} />
            <Route path="/listings" element={<p>Listings</p>} />
          </Routes>
        </MemoryRouter>
      </BtcPriceProvider>,
    )

    expect(scrollTo).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'instant' })
    scrollTo.mockClear()
    main.scrollTop = 180
    document.documentElement.scrollTop = 180

    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    expect(screen.getByRole('heading', { name: 'Gold that works on the Internet' })).toBeTruthy()
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'instant' })
    expect(main.scrollTop).toBe(0)
    expect(document.documentElement.scrollTop).toBe(0)

    scrollTo.mockClear()
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: /Wagon Wheel/i }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: 'Tap 1 — Lock deposits' }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: 'Mutual cancel' }))
    scrollTo.mockClear()
    main.scrollTop = 320
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(screen.getByRole('heading', { name: 'Hit the trail' })).toBeTruthy()
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'instant' })
    expect(main.scrollTop).toBe(0)

    scrollTo.mockClear()
    main.scrollTop = 200
    await user.click(screen.getByRole('button', { name: 'Replay' }))
    expect(screen.getByRole('heading', { name: 'Take a seat by the fire' })).toBeTruthy()
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'instant' })
    expect(main.scrollTop).toBe(0)
    main.remove()
  })

  it('shows the stacked 10% partial-refund payout math on Chapter 5', async () => {
    const user = userEvent.setup()
    render(
      <BtcPriceProvider>
        <MemoryRouter initialEntries={['/tutorial']}>
          <Routes>
            <Route path="/tutorial" element={<TutorialPage />} />
            <Route path="/listings" element={<p>Listings</p>} />
          </Routes>
        </MemoryRouter>
      </BtcPriceProvider>,
    )

    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: /Wagon Wheel/i }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    expect(screen.getByRole('heading', { name: 'Run the trade' })).toBeTruthy()
    expect(screen.getByText('Woodcut tutorial · Chapter 5 of 6')).toBeTruthy()
    expect(
      screen.getByText('You only pay the item price—your ~$18 bond comes straight back when the deal finishes.'),
    ).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Tap 1 — Lock deposits' }))
    expect(
      screen.getByText('You only pay the item price—your ~$18 bond comes straight back when the deal finishes.'),
    ).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    expect(screen.queryByText('You (buyer) receive back')).toBeNull()
    expect(screen.getByRole('button', { name: 'Ask for 30% off' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ask for 10% off' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Ask for 10% off' }))
    expect(screen.getByText('You (buyer) receive back')).toBeTruthy()
    expect(screen.getByText('Gavin (seller) receives')).toBeTruthy()
    expect(screen.getByText('2-of-2 Signature Status')).toBeTruthy()
    expect(screen.getByText('You (Buyer): Signed ✓')).toBeTruthy()
    expect(screen.getByText('Gavin (Seller): Reviewing… (reluctant)')).toBeTruthy()
    expect(screen.getByText(/you drive a hard bargain/)).toBeTruthy()
    expect(screen.getByText(/two-way partial refund/)).toBeTruthy()
    expect(screen.getByText(/Both bonds still return 100%/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Continue →' })).toHaveProperty('disabled', true)
    expect(screen.getByText('10% item discount')).toBeTruthy()
    expect(screen.getByText('90% item payment')).toBeTruthy()
    expect(screen.getByText('Returned to you')).toBeTruthy()
    expect(screen.getByText('Paid to seller')).toBeTruthy()
    expect(screen.getByText("Seller's bond")).toBeTruthy()
    expect(screen.getByText('1,800 sats')).toBeTruthy()
    expect(screen.getByText('19,800 sats')).toBeTruthy()
    expect(screen.getByText('34,200 sats')).toBeTruthy()
    expect(screen.getAllByText('16,200 sats').length).toBeGreaterThan(0)
    expect(document.querySelector('[data-partial-refund-ledgers="true"]')).toBeTruthy()
    expect(screen.queryByText('You (buyer) lock')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Ask Gavin to co-sign' }))
    expect(screen.getByText('Gavin (Seller): Signed ✓')).toBeTruthy()
    expect(screen.getByText(/Both signatures are in/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    expect(screen.getByText(/You’ve got the goods in hand/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Confirm goods received (10% off)' })).toBeTruthy()
    expect(screen.getByText('You (buyer) receive back')).toBeTruthy()
    expect(screen.getByText('Gavin (Seller): Signed ✓')).toBeTruthy()
    expect(screen.getByText('19,800 sats')).toBeTruthy()
    expect(screen.queryByText('Trade receipt')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Confirm goods received (10% off)' }))
    expect(screen.getByText('Trade receipt')).toBeTruthy()
    expect(screen.getByText('Bond returned to you')).toBeTruthy()
    expect(screen.getByText('100% (~$18 · 18,000 sats)')).toBeTruthy()
    expect(screen.getByText('Actual net cost paid')).toBeTruthy()
    expect(screen.getByText('~$16 · 16,200 sats')).toBeTruthy()
  })

  it('lets Gavin decline a 30% lowball and keep the lockbox locked', async () => {
    const user = userEvent.setup()
    render(
      <BtcPriceProvider>
        <MemoryRouter initialEntries={['/tutorial']}>
          <Routes>
            <Route path="/tutorial" element={<TutorialPage />} />
            <Route path="/listings" element={<p>Listings</p>} />
          </Routes>
        </MemoryRouter>
      </BtcPriceProvider>,
    )

    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: /Wagon Wheel/i }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: 'Tap 1 — Lock deposits' }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: 'Ask for 30% off' }))

    expect(screen.getByText('Seller declined')).toBeTruthy()
    expect(screen.getByText(/Whoa there, partner—30% off\? Not a chance/)).toBeTruthy()
    expect(screen.getByText(/I have to sign off on it too/)).toBeTruthy()
    expect(screen.getByText('You (buyer) lock')).toBeTruthy()
    expect(screen.getByText('Gavin (seller) locks')).toBeTruthy()
    expect(screen.queryByText('You (buyer) receive back')).toBeNull()
    expect(document.querySelector('[data-partial-refund-ledgers="true"]')).toBeNull()
    expect(screen.getByRole('button', { name: 'Continue →' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: 'Ask for 10% off' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Confirm as-is' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Mutual cancel' })).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Ask for 10% off' }))
    expect(screen.queryByText('Seller declined')).toBeNull()
    expect(screen.getByText('You (buyer) receive back')).toBeTruthy()
    expect(screen.getByText('Gavin (Seller): Reviewing… (reluctant)')).toBeTruthy()
  })

  it('holds a static Gavin expression per chapter and grins after the swap releases', async () => {
    const user = userEvent.setup()
    render(
      <BtcPriceProvider>
        <MemoryRouter initialEntries={['/tutorial']}>
          <Routes>
            <Route path="/tutorial" element={<TutorialPage />} />
            <Route path="/listings" element={<p>Listings</p>} />
          </Routes>
        </MemoryRouter>
      </BtcPriceProvider>,
    )

    const portrait = () => document.querySelector('.trader-portrait')
    expect(portrait()?.classList.contains('talking')).toBe(false)
    expect(portrait()?.getAttribute('data-frame')).toBe('1')
    expect(document.querySelectorAll('.trader-frame')).toHaveLength(3)
    expect(document.querySelectorAll('.trader-loop')).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: /Ox/i }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    expect(screen.getByRole('heading', { name: 'Run the trade' })).toBeTruthy()
    expect(portrait()?.getAttribute('data-frame')).toBe('2')
    const swapAdvance = screen.getByRole('button', { name: 'Continue →' })
    expect(document.querySelector('.tutorial-swap')?.compareDocumentPosition(swapAdvance) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(swapAdvance.closest('.tutorial-nav')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Tap 1 — Lock deposits' }))
    expect(portrait()?.getAttribute('data-frame')).toBe('2')
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: 'Confirm as-is' }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    expect(portrait()?.getAttribute('data-frame')).toBe('2')
    expect(screen.getByText(/You’ve got the goods in hand/)).toBeTruthy()
    expect(screen.getByText(/Confirm you received them to release the lockbox/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Tap 3 — Confirm goods received' }))
    expect(portrait()?.getAttribute('data-frame')).toBe('3')
    expect(screen.getByText('Trade receipt')).toBeTruthy()
    expect(screen.getByText('100% (~$95 · 95,000 sats)')).toBeTruthy()
    expect(screen.getByText('~$95 · 95,000 sats')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    expect(screen.getByRole('heading', { name: 'Hit the trail' })).toBeTruthy()
    expect(screen.getByText('Woodcut tutorial · Chapter 6 of 6')).toBeTruthy()
    expect(portrait()?.getAttribute('data-frame')).toBe('3')
    expect(screen.getByRole('link', { name: 'Start trading' }).getAttribute('href')).toBe('/listings')
    expect(screen.getByRole('link', { name: 'Practice with Gavin' }).getAttribute('href')).toBe('/practice')
  })

  it('plays chapter-matched Gavin loops and the escrow plate when motion is allowed', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    )
    const user = userEvent.setup()
    render(
      <BtcPriceProvider>
        <MemoryRouter initialEntries={['/tutorial']}>
          <Routes>
            <Route path="/tutorial" element={<TutorialPage />} />
            <Route path="/listings" element={<p>Listings</p>} />
          </Routes>
        </MemoryRouter>
      </BtcPriceProvider>,
    )

    const portrait = () => document.querySelector('.trader-portrait')
    const activeLoop = () => document.querySelector('.trader-loop.on')?.getAttribute('src')
    const finishAndContinue = async () => {
      const finish = screen.queryByRole('button', { name: 'Finish line' })
      if (finish) await user.click(finish)
      await user.click(screen.getByRole('button', { name: 'Continue →' }))
    }

    expect(portrait()?.classList.contains('looping')).toBe(true)
    expect(portrait()?.getAttribute('data-frame')).toBe('loop')
    expect(portrait()?.getAttribute('data-loop')).toBe('listen')
    expect(activeLoop()).toBe('/tutorial/trader-loop.webp')
    expect(document.querySelectorAll('.trader-loop')).toHaveLength(2)
    expect(document.querySelector('.trader-frame')?.getAttribute('src')).toBe('/tutorial/trader-frame-3.webp')
    expect(document.querySelector('.trader-frame.on')).toBeNull()
    expect(document.querySelector('.tutorial-continue')?.closest('.tutorial-nav')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Skip tutorial' }).closest('.tutorial-nav')).toBeTruthy()
    expect(screen.getByText('Woodcut tutorial · Chapter 1 of 6')).toBeTruthy()
    expect(screen.getByText('Gavin · Camp Leader')).toBeTruthy()

    await finishAndContinue()
    expect(screen.getByRole('heading', { name: 'Gold that works on the Internet' })).toBeTruthy()
    expect(portrait()?.getAttribute('data-loop')).toBe('speak')
    expect(activeLoop()).toBe('/tutorial/trader-speaking-loop.webp')

    await finishAndContinue()
    expect(screen.getByRole('heading', { name: 'Pick your practice trade' })).toBeTruthy()
    expect(portrait()?.getAttribute('data-loop')).toBe('listen')
    expect(activeLoop()).toBe('/tutorial/trader-loop.webp')

    await user.click(screen.getByRole('button', { name: /Ox/i }))
    await finishAndContinue()
    expect(screen.getByRole('heading', { name: 'No Sheriff. No Standoff.' })).toBeTruthy()
    expect(portrait()?.getAttribute('data-loop')).toBe('speak')
    expect(activeLoop()).toBe('/tutorial/trader-speaking-loop.webp')
    expect(document.querySelector('.tutorial-scene img')?.getAttribute('src')).toBe('/tutorial/escrow-loop.webp')
    expect(document.querySelector('.escrow-loop')?.getAttribute('width')).toBe('720')
    expect(document.querySelector('.escrow-loop')?.getAttribute('height')).toBe('408')

    await finishAndContinue()
    expect(screen.getByRole('heading', { name: 'Run the trade' })).toBeTruthy()
    expect(portrait()?.getAttribute('data-loop')).toBe('speak')
    expect(activeLoop()).toBe('/tutorial/trader-speaking-loop.webp')

    await user.click(screen.getByRole('button', { name: 'Tap 1 — Lock deposits' }))
    expect(portrait()?.getAttribute('data-loop')).toBe('speak')
    await finishAndContinue()
    await user.click(screen.getByRole('button', { name: 'Confirm as-is' }))
    await finishAndContinue()
    expect(portrait()?.getAttribute('data-loop')).toBe('speak')
    await user.click(screen.getByRole('button', { name: 'Tap 3 — Confirm goods received' }))
    expect(portrait()?.getAttribute('data-loop')).toBe('thumbs-up')
    expect(document.querySelector('.trader-frame.on')?.getAttribute('src')).toBe('/tutorial/trader-frame-3.webp')
    expect(activeLoop()).toBeUndefined()
    await waitFor(
      () => {
        expect(portrait()?.getAttribute('data-loop')).toBe('listen')
        expect(activeLoop()).toBe('/tutorial/trader-loop.webp')
        expect(document.querySelector('.trader-frame.on')).toBeNull()
      },
      { timeout: 2500 },
    )
    await finishAndContinue()
    expect(screen.getByRole('heading', { name: 'Hit the trail' })).toBeTruthy()
    expect(portrait()?.getAttribute('data-loop')).toBe('thumbs-up')
    expect(document.querySelector('.trader-frame.on')?.getAttribute('src')).toBe('/tutorial/trader-frame-3.webp')
    await waitFor(
      () => {
        expect(portrait()?.getAttribute('data-loop')).toBe('listen')
        expect(activeLoop()).toBe('/tutorial/trader-loop.webp')
      },
      { timeout: 2500 },
    )
  })

  it('shows the scroll-down cue only while the Continue footer sits below the viewport', async () => {
    const observers: Array<{
      callback: IntersectionObserverCallback
      observe: ReturnType<typeof vi.fn>
      disconnect: ReturnType<typeof vi.fn>
    }> = []
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        callback: IntersectionObserverCallback
        observe = vi.fn()
        disconnect = vi.fn()
        unobserve = vi.fn()
        takeRecords = vi.fn()
        root = null
        rootMargin = ''
        thresholds = [0]
        constructor(callback: IntersectionObserverCallback) {
          this.callback = callback
          observers.push(this)
        }
      },
    )

    const user = userEvent.setup()
    render(
      <BtcPriceProvider>
        <MemoryRouter initialEntries={['/tutorial']}>
          <Routes>
            <Route path="/tutorial" element={<TutorialPage />} />
            <Route path="/listings" element={<p>Listings</p>} />
          </Routes>
        </MemoryRouter>
      </BtcPriceProvider>,
    )

    const footer = document.querySelector('.tutorial-nav') as HTMLElement
    const continueButton = document.querySelector('.tutorial-continue') as HTMLElement
    const cue = () => document.querySelector('.tutorial-scroll-cue')
    const setContinueTop = (top: number) => {
      continueButton.getBoundingClientRect = () =>
        ({
          top,
          bottom: top + 44,
          left: 16,
          right: 374,
          width: 358,
          height: 44,
          x: 16,
          y: top,
          toJSON: () => ({}),
        }) as DOMRect
    }

    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 740 })
    setContinueTop(920)
    window.dispatchEvent(new Event('resize'))
    await waitFor(() => {
      expect(cue()?.classList.contains('on')).toBe(true)
    })
    expect(screen.getByRole('button', { name: 'Scroll down to Continue' })).toBeTruthy()
    expect(cue()?.textContent).toMatch(/Scroll down/)
    expect(document.querySelector('.tutorial-scroll-cue-chevron')?.textContent).toBe('↓')
    const wrap = document.querySelector('.tutorial-scroll-cue-wrap')
    expect(wrap?.parentElement).toBe(document.body)
    expect(wrap?.getAttribute('style')).toBeNull()

    const scrollIntoView = vi.fn()
    continueButton.scrollIntoView = scrollIntoView
    footer.scrollIntoView = vi.fn()
    await user.click(screen.getByRole('button', { name: 'Scroll down to Continue' }))
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'auto', block: 'end' })

    observers[0]?.callback(
      [
        {
          isIntersecting: true,
          boundingClientRect: continueButton.getBoundingClientRect(),
        } as IntersectionObserverEntry,
      ],
      observers[0] as unknown as IntersectionObserver,
    )
    await waitFor(() => {
      expect(cue()?.classList.contains('on')).toBe(false)
    })

    setContinueTop(920)
    observers[0]?.callback(
      [
        {
          isIntersecting: false,
          boundingClientRect: continueButton.getBoundingClientRect(),
        } as IntersectionObserverEntry,
      ],
      observers[0] as unknown as IntersectionObserver,
    )
    await waitFor(() => {
      expect(cue()?.classList.contains('on')).toBe(true)
    })
  })
})
