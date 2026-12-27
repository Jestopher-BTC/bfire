/**
 * @vitest-environment jsdom
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { Event as NostrEvent } from 'nostr-tools'
import { AppStateProvider } from '../src/state/AppState'
import { BtcPriceProvider } from '../src/state/BtcPrice'
import { Shell } from '../src/components/Shell'
import { AboutPage } from '../src/pages/About'
import { DocsPage } from '../src/pages/Docs'
import { createLocalSession } from '../src/nostr/auth'
import { markOnboardingComplete } from '../src/lib/onboarding'
import { DOC_ENTRIES, DOC_SLUGS, docsMatching } from '../src/docs/catalog'
import { isPublicBrowsePath, viewTitleForPath } from '../src/lib/nav'

const fetchListings = vi.fn(async () => [] as NostrEvent[])
const onRelayReconnect = vi.fn(() => () => {})

vi.mock('../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/relays')>()
  return {
    ...actual,
    fetchListings: (...args: unknown[]) => fetchListings(...args),
    onRelayReconnect: (...args: unknown[]) => onRelayReconnect(...args),
    queryEvents: async () => [],
  }
})

function renderDocs(path = '/docs') {
  return render(
    <AppStateProvider>
      <BtcPriceProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<Shell />}>
              <Route path="/about" element={<AboutPage />} />
              <Route path="/docs" element={<DocsPage />} />
              <Route path="/docs/:slug" element={<DocsPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </BtcPriceProvider>
    </AppStateProvider>,
  )
}

beforeEach(async () => {
  localStorage.clear()
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [])
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(true))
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
})

describe('documentation catalog', () => {
  it('lists every Phase 1 guide and keeps docs public', () => {
    expect(DOC_SLUGS).toEqual(['live', 'lightning', 'listings', 'trading', 'proofs', 'nostr', 'arkade', 'mcp', 'faq'])
    expect(isPublicBrowsePath('/docs')).toBe(true)
    expect(isPublicBrowsePath('/docs/lightning')).toBe(true)
    expect(viewTitleForPath('/docs/faq')).toBe('Docs')
    expect(docsMatching('cashtag').map((entry) => entry.slug)).toContain('lightning')
    expect(docsMatching('what3words').map((entry) => entry.slug)).toContain('listings')
  })

  it('mirrors the documentation index in public/llms.txt', () => {
    const llms = readFileSync(resolve('public/llms.txt'), 'utf8')
    expect(llms).toContain('https://bfire.org/docs')
    for (const entry of DOC_ENTRIES) {
      expect(llms).toContain(`https://bfire.org${entry.path}`)
    }
    expect(llms).toContain('docs/arkade-primitives.md')
    expect(llms).toContain('https://bfire.org/docs/proofs')
    expect(llms).toContain('trade.fund_psbt')
    expect(llms).toContain('solverLimits')
    expect(llms).toContain('bfire@ambosspay.com')
    expect(llms).not.toContain('pending Phase 2')
  })
})

describe('documentation hub routing', () => {
  it('renders the overview at /docs with links to every guide', async () => {
    renderDocs('/docs')
    expect(await screen.findByRole('heading', { name: 'Overview & Getting Started' })).toBeTruthy()
    expect(screen.getByText(/zero-server, zero-arbiter/i)).toBeTruthy()
    const article = document.querySelector('.docs-article')
    expect(article).toBeTruthy()
    for (const entry of DOC_ENTRIES.filter((item) => item.slug)) {
      expect(within(article as HTMLElement).getByRole('link', { name: new RegExp(entry.title) })).toBeTruthy()
    }
  })

  it.each([
    ['/docs/live', 'Live Mainnet Trades: What to Expect', /Withdraw immediately/],
    ['/docs/lightning', 'Lightning Addresses & Payouts', /cashtag@cash\.app/],
    ['/docs/listings', 'Creating Listings & Media', /Blossom/],
    ['/docs/trading', 'Buying, Negotiating & Settling', /2-of-2 mutual escrow/i],
    ['/docs/proofs', 'Proofs & Verification', /verifyLiveFunding/],
    ['/docs/nostr', 'Nostr Keys, Trade Keys & NIPs', /NIP-99/],
    ['/docs/arkade', 'Arkade Escrow, Settlement & Limitations', /MadEscrowVtxo/],
    ['/docs/mcp', 'Agentic Trading & MCP Specification', /bfire_create_listing/],
    ['/docs/faq', 'FAQs', /Why lock double/i],
  ] as const)('renders %s', async (path, heading, snippet) => {
    renderDocs(path)
    expect(await screen.findByRole('heading', { name: heading })).toBeTruthy()
    expect(screen.getAllByText(snippet).length).toBeGreaterThan(0)
  })

  it.each([
    ['/docs/live', 'Live Mainnet Trades: What to Expect'],
    ['/docs/lightning', 'Lightning Addresses & Payouts'],
    ['/docs/listings', 'Creating Listings & Media'],
    ['/docs/trading', 'Buying, Negotiating & Settling'],
    ['/docs/faq', 'FAQs'],
    ['/docs/arkade', 'Arkade Escrow, Settlement & Limitations'],
  ] as const)('names the default maintainer forfeit address on %s', async (path, heading) => {
    renderDocs(path)
    expect(await screen.findByRole('heading', { name: heading })).toBeTruthy()
    expect(screen.getAllByText(/bfire@ambosspay\.com/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/OpenSats|opensats@npub\.cash/).length).toBeGreaterThan(0)
  })

  it('does not show Phase 2 coming-soon placeholders', async () => {
    renderDocs('/docs/arkade')
    expect(await screen.findByRole('heading', { name: 'Arkade Escrow, Settlement & Limitations' })).toBeTruthy()
    expect(screen.queryByText(/coming next/i)).toBeNull()
    expect(screen.getAllByText(/solverLimits/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/payoutSweep/).length).toBeGreaterThan(0)
  })

  it('shows a not-found guide for an unknown slug', async () => {
    renderDocs('/docs/not-a-guide')
    expect(await screen.findByRole('heading', { name: 'Guide not found' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Back to documentation' })).toBeTruthy()
  })

  it('shows ranked full-text results and jumps to the matching section', async () => {
    const user = userEvent.setup()
    const scrolled: string[] = []
    HTMLElement.prototype.scrollIntoView = function scrollIntoView() {
      scrolled.push(this.id)
    }
    renderDocs('/docs')
    await screen.findByRole('heading', { name: 'Overview & Getting Started' })
    await user.type(screen.getByLabelText(/Search documentation/), 'what3words')
    const results = await screen.findByRole('listbox', { name: 'Search results' })
    const hit = within(results).getAllByRole('option').find((node) => node.getAttribute('href') === '/docs/listings#meetup-what3words')
    expect(hit).toBeTruthy()
    expect(hit?.textContent).toMatch(/Meetup locations and what3words|what3words/)
    expect(within(results).getAllByText(/Creating Listings/).length).toBeGreaterThan(0)
    await user.click(hit!)
    expect(await screen.findByRole('heading', { name: 'Creating Listings & Media' })).toBeTruthy()
    expect(document.getElementById('meetup-what3words')).toBeTruthy()
    await waitFor(() => {
      expect(scrolled).toContain('meetup-what3words')
    })
  })

  it('focuses search with Ctrl+K and clears with Escape', async () => {
    const user = userEvent.setup()
    renderDocs('/docs/faq')
    await screen.findByRole('heading', { name: 'FAQs' })
    await user.keyboard('{Control>}k{/Control}')
    const input = screen.getByLabelText(/Search documentation/)
    expect(document.activeElement).toBe(input)
    await user.type(input, 'Cash App')
    expect(await screen.findByRole('listbox', { name: 'Search results' })).toBeTruthy()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('listbox', { name: 'Search results' })).toBeNull()
    expect((input as HTMLInputElement).value).toBe('')
  })
})

describe('documentation navigation', () => {
  it('links Docs from the sidebar and About page', async () => {
    renderDocs('/about')
    expect(await screen.findByRole('heading', { name: /refundable deposit/i })).toBeTruthy()
    expect(screen.getAllByRole('link', { name: 'Docs' }).length).toBeGreaterThan(0)
    expect(screen.getByRole('link', { name: 'Read the docs' })).toBeTruthy()
  })

  it('gives Docs a way back to You', async () => {
    renderDocs('/docs')
    await screen.findByRole('heading', { name: 'Overview & Getting Started' })
    expect(document.querySelector('.back-link')?.getAttribute('href')).toBe('/settings')
  })
})
