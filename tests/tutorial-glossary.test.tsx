/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { BtcPriceProvider } from '../src/state/BtcPrice'
import { resetBtcPriceCacheForTests } from '../src/lib/btcPrice'
import { TutorialPage } from '../src/pages/Tutorial'
import { TUTORIAL_GLOSSARY, glossaryIdsForSpokenLine, splitTutorialGlossary } from '../src/lib/tutorialGlossary'
import { TUTORIAL_BEATS, TUTORIAL_BITCOIN_WHY, escrowBeatLine } from '../src/lib/tutorial'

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

function renderTutorial() {
  return render(
    <BtcPriceProvider>
      <MemoryRouter initialEntries={['/tutorial']}>
        <Routes>
          <Route path="/tutorial" element={<TutorialPage />} />
          <Route path="/listings" element={<p>Listings</p>} />
        </Routes>
      </MemoryRouter>
    </BtcPriceProvider>,
  )
}

async function goToEscrowChapter(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Continue →' }))
  await user.click(screen.getByRole('button', { name: 'Continue →' }))
  await user.click(screen.getByRole('button', { name: /Wagon Wheel/i }))
  await user.click(screen.getByRole('button', { name: 'Continue →' }))
}

describe('tutorial glossary copy helpers', () => {
  it('underlines glossary terms only on the chapter where they first appear', () => {
    expect(glossaryIdsForSpokenLine(1, TUTORIAL_BEATS[1]?.line ?? '')).toEqual([])
    expect(TUTORIAL_BITCOIN_WHY).toMatch(/Lightning Address/)
    expect(glossaryIdsForSpokenLine(3, escrowBeatLine('Wagon Wheel'))).toEqual([
      'refundable-bond',
      'shared-firepit-lockbox',
      'trail-fund',
    ])
    expect(glossaryIdsForSpokenLine(4, 'Clink! I get paid, your bond rides straight back to your Lightning Address, and somehow nobody got dysentery.')).toEqual(
      [],
    )
  })

  it('wraps each glossary term once and leaves the surrounding Oregon Trail prose intact', () => {
    const parts = splitTutorialGlossary(escrowBeatLine('Ox'), ['refundable-bond', 'shared-firepit-lockbox', 'trail-fund'])
    expect(parts.filter((part) => typeof part !== 'string').map((part) => (typeof part === 'string' ? part : part.id))).toEqual([
      'refundable-bond',
      'shared-firepit-lockbox',
      'trail-fund',
    ])
    expect(parts.map((part) => (typeof part === 'string' ? part : part.term)).join('')).toBe(escrowBeatLine('Ox'))
  })

  it('defines the trail fund as a neutral third-party payment that prevents conflict of interest', () => {
    expect(TUTORIAL_GLOSSARY['trail-fund'].definition).toMatch(/neutral third party/)
    expect(TUTORIAL_GLOSSARY['trail-fund'].definition).toMatch(/₿Fire protocol maintainers/)
    expect(TUTORIAL_GLOSSARY['trail-fund'].definition).toMatch(/bfire@ambosspay\.com/)
    expect(TUTORIAL_GLOSSARY['trail-fund'].definition).toMatch(/OpenSats/)
    expect(TUTORIAL_GLOSSARY['trail-fund'].definition).toMatch(/conflict of interest/)
  })
})

describe('tutorial glossary interactions', () => {
  it('opens and closes the trail fund definition from tap, Escape, and outside click', async () => {
    const user = userEvent.setup()
    renderTutorial()
    await goToEscrowChapter(user)

    const term = screen.getByRole('button', { name: 'trail fund' })
    expect(term.className).toContain('tutorial-glossary-term')
    await user.click(term)
    const tooltip = await screen.findByRole('tooltip')
    expect(tooltip.textContent).toMatch(/neutral third party/)
    expect(tooltip.textContent).toMatch(/₿Fire protocol maintainers/)
    expect(tooltip.textContent).toMatch(/bfire@ambosspay\.com/)
    expect(tooltip.textContent).toMatch(/OpenSats/)
    expect(tooltip.textContent).toMatch(/conflict of interest/)
    expect(term.getAttribute('aria-expanded')).toBe('true')

    await user.keyboard('{Escape}')
    await waitFor(() => {
      expect(screen.queryByRole('tooltip')).toBeNull()
    })

    await user.click(term)
    expect(await screen.findByRole('tooltip')).toBeTruthy()
    await user.click(screen.getByRole('heading', { name: 'No Sheriff. No Standoff.' }))
    await waitFor(() => {
      expect(screen.queryByRole('tooltip')).toBeNull()
    })
  })

  it('opens Lightning Address, refundable bond, and mutual escrow definitions without skipping dialogue', async () => {
    const user = userEvent.setup()
    renderTutorial()

    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: 'Lightning Address' }))
    expect((await screen.findByRole('tooltip')).textContent).toMatch(/email-style address/)
    expect((await screen.findByRole('tooltip')).textContent).toMatch(/cashtag@cash\.app/)
    expect(screen.getByRole('heading', { name: 'Gold that works on the Internet' })).toBeTruthy()

    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: /Wagon Wheel/i }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))

    await user.click(screen.getByRole('button', { name: 'refundable bond' }))
    expect((await screen.findByRole('tooltip')).textContent).toMatch(/temporary security deposit/)
    await user.keyboard('{Escape}')

    await user.click(screen.getByRole('button', { name: 'Mutual escrow' }))
    expect((await screen.findByRole('tooltip')).textContent).toMatch(/2-of-2 lockbox/)
    await user.keyboard('{Escape}')

    await user.click(screen.getAllByRole('button', { name: 'shared firepit lockbox' })[0]!)
    expect((await screen.findByRole('tooltip')).textContent).toMatch(/neither side can take the funds alone/)
  })

  it('lets a glossary tap open the definition without finishing the typewriter line', async () => {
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
    renderTutorial()
    await user.click(screen.getByRole('button', { name: 'Finish line' }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))

    const term = await screen.findByRole('button', { name: 'Lightning Address' }, { timeout: 10_000 })
    expect(screen.getByRole('button', { name: 'Finish line' })).toBeTruthy()
    await user.click(term)
    expect((await screen.findByRole('tooltip')).textContent).toMatch(/Lightning|email-style address|wallet/)
    expect(screen.getByRole('heading', { name: 'Gold that works on the Internet' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Continue →' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Finish line' })).toBeTruthy()
  }, 12_000)

  it('keeps the finished dialogue line in place after a click-to-finish', async () => {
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
    renderTutorial()
    await user.click(screen.getByRole('button', { name: 'Finish line' }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    expect(screen.getByRole('heading', { name: 'Gold that works on the Internet' })).toBeTruthy()

    await user.click(document.querySelector('.tutorial-dialogue') as HTMLElement)
    const finished = TUTORIAL_BEATS[1]?.line ?? ''
    expect(document.querySelector('.tutorial-say blockquote')?.textContent).toContain(finished)
    await new Promise((resolve) => window.setTimeout(resolve, 250))
    expect(document.querySelector('.tutorial-say blockquote')?.textContent).toContain(finished)
    expect(screen.getByRole('button', { name: 'Lightning Address' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Continue →' })).toBeTruthy()
  }, 12_000)
})
