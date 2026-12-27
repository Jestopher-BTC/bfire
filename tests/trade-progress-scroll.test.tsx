/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { sampleListings } from '../src/sandbox/samples'
import { applyLocalAction, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { AppStateProvider } from '../src/state/AppState'
import { TradePage } from '../src/pages/Trade'
import type { Session } from '../src/types'

vi.mock('../src/nostr/tradeSync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/tradeSync')>()
  return {
    ...actual,
    publishLiveTrade: async () => ({ wraps: [], results: [], live: true, message: '' }),
    fetchTradeWraps: async () => [],
    subscribeTradeWraps: () => ({ close: vi.fn() }),
  }
})

vi.mock('../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/relays')>()
  return {
    ...actual,
    fetchListings: async () => [],
    queryEvents: async () => [],
  }
})

vi.mock('../src/ark/wallet', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/ark/wallet')>()
  return {
    ...actual,
    ensureArkWallet: async () => ({
      refresh: async () => ({ address: 'tark1test', boardingAddress: 'tb1test', balanceSats: 100_000_000 }),
    }),
    disposeArkWallet: vi.fn(async () => undefined),
    getActiveArkWallet: () => null,
  }
})

const listing = sampleListings()[0]!

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function sessionFor(main: { pubkey: string }, trade: { secret: string; pubkey: string }): Session {
  return {
    method: 'local',
    pubkey: main.pubkey,
    npub: 'npub1test',
    lud16: 'seller@strike.me',
    arkSecretHex: bytesToHex(generateSecretKey()),
    arkPubkey: getPublicKey(generateSecretKey()),
    tradeSecretHex: trade.secret,
    tradePubkey: trade.pubkey,
    vaultUnlocked: true,
  }
}

function seedOfferedSellerTrade(tradeId: string) {
  const sellerMain = keys()
  const sellerTrade = keys()
  const buyerMain = keys()
  const buyerTrade = keys()
  const session = sessionFor(sellerMain, sellerTrade)
  let stored = createOfferTrade({
    listing: { ...listing, tradePubkey: sellerTrade.pubkey },
    tradeId,
    session,
    demo: false,
    userRole: 'seller',
    actors: {
      buyerSecret: '',
      sellerSecret: '',
      buyerPubkey: buyerMain.pubkey,
      sellerPubkey: listing.pubkey,
      buyerArkSecret: '',
      sellerArkSecret: session.arkSecretHex,
      buyerArkPk: '',
      sellerArkPk: session.arkPubkey,
      buyerTradePubkey: buyerTrade.pubkey,
      sellerTradePubkey: sellerTrade.pubkey,
    },
    buyerLud16: 'buyer@strike.me',
    sellerLud16: 'seller@strike.me',
  })
  const buyerSession: Session = {
    ...session,
    pubkey: buyerMain.pubkey,
    tradeSecretHex: buyerTrade.secret,
    tradePubkey: buyerTrade.pubkey,
    lud16: 'buyer@strike.me',
  }
  stored = applyLocalAction(stored, buyerSession, 'buyer', 'trade.offer', offerBodyFor(stored, buyerSession)).stored
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  localStorage.setItem('bfire:sandbox', JSON.stringify(false))
  localStorage.setItem('bfire:session', JSON.stringify(session))
  localStorage.setItem('bfire:trades', JSON.stringify([stored]))
  return stored
}

function renderTrade(id: string) {
  render(
    <AppStateProvider>
      <MemoryRouter initialEntries={[`/trades/${id}`]}>
        <Routes>
          <Route path="/trades/:id" element={<TradePage />} />
        </Routes>
      </MemoryRouter>
    </AppStateProvider>,
  )
}

function scrollCallsToTop(scrollTo: ReturnType<typeof vi.fn>) {
  return scrollTo.mock.calls.filter((call) => {
    const first = call[0]
    if (first && typeof first === 'object' && 'top' in first) return first.top === 0
    return call[0] === 0 && call[1] === 0
  })
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
})

describe('trade page progress scroll', () => {
  it('scrolls to the top when the trade stage advances, and not when a chat message arrives in the same stage', async () => {
    const user = userEvent.setup()
    const scrollTo = vi.fn()
    window.scrollTo = scrollTo as typeof window.scrollTo
    const stored = seedOfferedSellerTrade('trade_progress_scroll')
    renderTrade(stored.id)

    await screen.findByRole('button', { name: 'Accept' })
    await waitFor(() => {
      expect(scrollCallsToTop(scrollTo).length).toBeGreaterThan(0)
    })
    const afterOpen = scrollCallsToTop(scrollTo).length

    await user.type(screen.getByPlaceholderText(/Message /), 'Can you ship Friday?')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText('Can you ship Friday?')).toBeTruthy()
    expect(scrollCallsToTop(scrollTo).length).toBe(afterOpen)

    await user.click(screen.getByRole('button', { name: 'Accept' }))
    await user.click(screen.getByRole('button', { name: 'Confirm accept' }))
    await waitFor(() => {
      expect(scrollCallsToTop(scrollTo).length).toBeGreaterThan(afterOpen)
    })
    const last = scrollCallsToTop(scrollTo).at(-1)?.[0] as { top: number; behavior: string }
    expect(last.top).toBe(0)
    expect(last.behavior === 'smooth' || last.behavior === 'auto').toBe(true)
  })

  it('uses instant scrolling when the user prefers reduced motion', async () => {
    const user = userEvent.setup()
    const scrollTo = vi.fn()
    window.scrollTo = scrollTo as typeof window.scrollTo
    window.matchMedia = ((query: string) =>
      ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
        onchange: null,
      })) as typeof window.matchMedia

    const stored = seedOfferedSellerTrade('trade_progress_scroll_reduced')
    renderTrade(stored.id)
    await screen.findByRole('button', { name: 'Accept' })
    await user.click(screen.getByRole('button', { name: 'Accept' }))
    await user.click(screen.getByRole('button', { name: 'Confirm accept' }))
    await waitFor(() => {
      expect(scrollCallsToTop(scrollTo).some((call) => (call[0] as { behavior?: string }).behavior === 'auto')).toBe(true)
    })
  })
})
