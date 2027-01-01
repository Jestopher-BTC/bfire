/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { AppStateProvider } from '../src/state/AppState'
import { BtcPriceProvider } from '../src/state/BtcPrice'
import { Shell } from '../src/components/Shell'
import { DocsPage } from '../src/pages/Docs'
import { TutorialPage } from '../src/pages/Tutorial'
import { PracticePage } from '../src/pages/Practice'
import { createLocalSession } from '../src/nostr/auth'
import { markOnboardingComplete } from '../src/lib/onboarding'
import { searchDocs } from '../src/docs/search'
import { visibleDocPage, visibleGlossary } from '../src/docs/visibility'
import { setV03TradesEnabled } from '../src/lib/v03Trades'
import { TUTORIAL_BEATS, V03_REVIEW_LINE, V03_TRAIL_LINE } from '../src/lib/tutorial'
import { resetBtcPriceCacheForTests } from '../src/lib/btcPrice'

vi.mock('../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/relays')>()
  return {
    ...actual,
    fetchListings: async () => [],
    onRelayReconnect: () => () => {},
    queryEvents: async () => [],
  }
})

function renderAt(path: string) {
  return render(
    <AppStateProvider>
      <BtcPriceProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<Shell />}>
              <Route path="/docs" element={<DocsPage />} />
              <Route path="/docs/:slug" element={<DocsPage />} />
              <Route path="/tutorial" element={<TutorialPage />} />
              <Route path="/practice" element={<PracticePage />} />
              <Route path="/listings" element={<p>Listings</p>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </BtcPriceProvider>
    </AppStateProvider>,
  )
}

beforeEach(async () => {
  localStorage.clear()
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(true))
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
  const session = await createLocalSession('')
  const unlocked = {
    ...session,
    tradeSecretHex: '11'.repeat(32),
    tradePubkey: '22'.repeat(32),
    vaultUnlocked: true,
    vaultLock: 'none' as const,
  }
  localStorage.setItem('bfire:session', JSON.stringify(unlocked))
  markOnboardingComplete(unlocked.pubkey)
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  resetBtcPriceCacheForTests()
  vi.unstubAllGlobals()
})

describe('v0.3 docs and tutorial gating', () => {
  it('hides v0.3 docs, glossary, and search while the switch is off', async () => {
    expect(visibleDocPage('trading', false)?.sections.some((section) => section.id === 'v03-flow')).toBe(false)
    expect(visibleGlossary(false).some((term) => term.term === 'v0.3 trades')).toBe(false)
    expect(searchDocs('Save a copy', 12, false).some((hit) => hit.record.href.includes('v03-'))).toBe(false)

    renderAt('/docs/trading')
    expect(await screen.findByRole('heading', { name: 'Buying, Negotiating & Settling' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'v0.3: review, offer, accept, lock, pay' })).toBeNull()
    expect(screen.queryByText(/Turn on v0.3 trades/)).toBeNull()
  })

  it('shows v0.3 docs with the on-screen labels when the switch is on', async () => {
    setV03TradesEnabled(true)
    expect(visibleDocPage('trading', true)?.sections.some((section) => section.id === 'v03-flow')).toBe(true)
    expect(searchDocs('It is good, pay the seller', 12, true).length).toBeGreaterThan(0)
    expect(searchDocs('No action needed', 12, true).some((hit) => hit.record.href.includes('v03-refund') || hit.record.href.includes('v03-faq'))).toBe(true)

    renderAt('/docs/trading')
    expect(await screen.findByRole('heading', { name: 'v0.3: review, offer, accept, lock, pay' })).toBeTruthy()
    expect(screen.getAllByText(/Review my offer/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/It is good, pay the seller/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/No action needed/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/The buyer adds money/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/Ask to start again/).length).toBeGreaterThan(0)
  })

  it('keeps the v0.2 tutorial buttons when the switch is off', async () => {
    const user = userEvent.setup()
    renderAt('/tutorial')
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: /Wagon Wheel/i }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    expect(screen.getByRole('button', { name: 'Tap 1 — Lock deposits' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Review my offer' })).toBeNull()
    expect(document.querySelector('[data-tutorial-v03]')).toBeNull()
  })

  it('walks the v0.3 tutorial screens when the switch is on, and keeps Gavin’s campfire lines', async () => {
    setV03TradesEnabled(true)
    const user = userEvent.setup()
    renderAt('/tutorial')
    expect(TUTORIAL_BEATS[0]?.line).toMatch(/Long road, traveler/)
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: /Wagon Wheel/i }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))

    expect(document.querySelector('.tutorial-say blockquote')?.textContent).toContain(V03_REVIEW_LINE)
    await user.click(screen.getByRole('button', { name: 'Review my offer' }))
    expect(document.querySelector('[data-tutorial-relay]')).toBeTruthy()
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Continue →' })).toBeTruthy()
      expect(document.querySelector('[data-tutorial-relay-reply]')).toBeTruthy()
      expect(document.querySelector('[data-tutorial-relay-pending]')).toBeNull()
    }, { timeout: 2500 })
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: 'Both sides put money in' }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    const saveAction = screen.getAllByRole('button', { name: 'Save a copy' }).find((node) => node.className.includes('primary'))
    expect(saveAction).toBeTruthy()
    await user.click(saveAction!)
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    expect(document.querySelector('[data-tutorial-add-funds]')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Add' }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: 'It is good, pay the seller' }))
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    await user.click(screen.getByRole('button', { name: 'It is good, pay the seller' }))
    expect(screen.getByText(/Clink!/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Continue →' }))
    expect(document.querySelector('.tutorial-say blockquote')?.textContent).toContain(V03_TRAIL_LINE)
    expect(V03_TRAIL_LINE).toMatch(/no sheriff/)
    expect(V03_TRAIL_LINE).toMatch(/bond rides home/)
  })

  it('keeps the practice trade buttons and adds the v0.3 walkthrough only when the switch is on', async () => {
    renderAt('/practice')
    expect(await screen.findByRole('button', { name: 'I want to sell' })).toBeTruthy()
    expect(document.querySelector('[data-practice-v03]')).toBeNull()
    cleanup()

    setV03TradesEnabled(true)
    renderAt('/practice')
    expect(await screen.findByRole('button', { name: 'I want to sell' })).toBeTruthy()
    expect(document.querySelector('[data-practice-v03]')).toBeTruthy()
    expect(screen.getAllByText(/Review my offer/).length).toBeGreaterThan(0)
  })
})
