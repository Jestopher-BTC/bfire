/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { SwapInProgress } from '../src/ark/swapInProgress'
import { PROTOCOL_VERSION } from '../src/protocol/constants'
import { tradeMilestones } from '../src/lib/tradeLedger'
import { reducedFromStored, storedFromReduced } from '../src/protocol/tradeRuntime'
import { sampleListings } from '../src/sandbox/samples'
import { listingSharePath } from '../src/lib/lightning'
import type { StoredTrade } from '../src/types'
import { lockedLiveTrade, type LockedLiveTrade } from './helpers/lockedLiveTrade'

let balance = 0
let watcher: ((progress: SwapInProgress) => void) | null = null
let watchedId = ''
const invoices: number[] = []
const collect = vi.fn()

vi.mock('../src/nostr/tradeSync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nostr/tradeSync')>()),
  publishLiveTrade: vi.fn(async () => ({ wraps: [], results: [], live: true, message: '' })),
  fetchTradeWraps: vi.fn(async () => []),
  subscribeTradeWraps: vi.fn(() => ({ close: vi.fn() })),
}))
vi.mock('../src/nostr/relays', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nostr/relays')>()),
  fetchListings: vi.fn(async () => []),
}))
vi.mock('../src/ark/wallet', async (importOriginal) => {
  const wallet = { wallet: {}, network: 'bitcoin', refresh: async () => ({ connected: true, balanceSats: balance }) }
  return {
    ...(await importOriginal<typeof import('../src/ark/wallet')>()),
    ensureArkWallet: vi.fn(async () => wallet),
    disposeArkWallet: vi.fn(async () => undefined),
    getActiveArkWallet: () => wallet,
  }
})
vi.mock('../src/ark/swap', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/ark/swap')>()),
  createSwapAdapter: vi.fn(async () => ({
    mode: 'live',
    network: 'bitcoin',
    receiveLightning: async (amountSats: number) => {
      invoices.push(amountSats)
      const id = `swap-${invoices.length}`
      return { invoice: `lnbc${id}`, amountSats, netSats: amountSats, invoiceSats: amountSats, feeSats: 0, mode: 'live', swapId: id }
    },
    listSwaps: async () => [],
    watchSwapIn: (id: string, listener: (progress: SwapInProgress) => void) => {
      watcher = listener
      watchedId = id
      return () => undefined
    },
    dispose: async () => undefined,
  })),
}))
vi.mock('../src/ark/liveTrade', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/ark/liveTrade')>()),
  collectLiveFundingShare: (...args: unknown[]) => collect(...args),
}))

beforeEach(() => {
  localStorage.clear()
  balance = 0
  watcher = null
  watchedId = ''
  invoices.length = 0
  collect.mockReset()
})
afterEach(() => cleanup())

const tick = (ms = 80) => act(() => new Promise((resolve) => setTimeout(resolve, ms)))

function acceptedOnly(trade: LockedLiveTrade): StoredTrade {
  const stored = trade.stored('buyer')
  const events = stored.events!.slice(0, stored.events!.findIndex((item) => item.envelope.type === 'trade.accept') + 1)
  const clean = { ...stored, events, bufferedEvents: [], trade: { ...stored.trade, stage: 'accepted' as const } }
  return storedFromReduced(clean, reducedFromStored(clean), trade.buyer)
}

async function openApp(path: string) {
  window.history.pushState({}, '', path)
  window.scrollTo = () => undefined
  const { default: App } = await import('../src/App')
  render(<App />)
}

async function openLockStep(priceSats: number) {
  const trade = await lockedLiveTrade({ listing: { priceSats } })
  const stored = acceptedOnly(trade)
  localStorage.setItem('bfire:schemaVersion', JSON.stringify(PROTOCOL_VERSION))
  localStorage.setItem('bfire:sandbox', 'false')
  localStorage.setItem('bfire:session', JSON.stringify(trade.buyer))
  localStorage.setItem('bfire:onboarding', JSON.stringify({ complete: true, pubkey: trade.buyer.pubkey, completedAt: 1 }))
  localStorage.setItem('bfire:trades', JSON.stringify([stored]))
  collect.mockImplementation(async (input: { role: string; amountSats: number; pubkey: string }) => ({
    ...input,
    address: 'ark1test',
    coins: [],
  }))
  await openApp('/trades/trade_locked_live')
  await tick(200)
  return stored
}

async function confirmPay() {
  fireEvent.click(await screen.findByRole('button', { name: /^Pay and lock/ }))
  expect(screen.getByRole('dialog').textContent).toMatch(/48 hours.*both people lose everything/)
  fireEvent.click(screen.getByRole('button', { name: 'Confirm and pay' }))
  await tick()
}

async function payCurrentInvoice(newBalance: number) {
  balance = newBalance
  const id = `swap-${invoices.length}`
  // The app connects the watcher after it gets the invoice. The real watcher also reads the current state. This one does not.
  await waitFor(() => expect(watchedId).toBe(id))
  await act(async () => watcher!({ id, phase: 'credited', outcome: 'claimed' }))
  await tick(150)
}

describe('pay and lock', () => {
  it('locks the deposit once when the payment arrives', async () => {
    await openLockStep(10_000)
    expect(invoices).toEqual([])
    await confirmPay()
    expect(invoices).toEqual([20_000])
    expect(collect).not.toHaveBeenCalled()
    await payCurrentInvoice(20_000)
    await waitFor(() => expect(collect).toHaveBeenCalledOnce())
    await tick(200)
    expect(collect).toHaveBeenCalledOnce()
    expect(invoices).toEqual([20_000])
  })

  it('waits for each part to reach the balance before it asks for the next one', async () => {
    await openLockStep(300_000)
    await confirmPay()
    expect(invoices).toEqual([400_000])
    expect(screen.getByText(/2 payments left/)).toBeTruthy()
    // The operator reports the credit before the balance updates. A second invoice now would double-charge.
    await payCurrentInvoice(0)
    expect(invoices).toHaveLength(1)
    balance = 400_000
    await waitFor(() => expect(invoices).toEqual([400_000, 200_000]), { timeout: 5_000 })
    expect(collect).not.toHaveBeenCalled()
    await payCurrentInvoice(600_000)
    await waitFor(() => expect(collect).toHaveBeenCalledOnce())
  }, 15_000)

  it('does not lock after the user stops the automatic lock', async () => {
    await openLockStep(10_000)
    await confirmPay()
    fireEvent.click(screen.getByRole('button', { name: 'Stop automatic lock' }))
    await payCurrentInvoice(20_000)
    expect(collect).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /^Lock / })).toBeTruthy()
  })
})

describe('before a trade', () => {
  beforeEach(() => localStorage.setItem('bfire:sandbox', JSON.stringify(true)))

  it('leads the item page with what the buyer gets', async () => {
    await openApp(listingSharePath(sampleListings()[0]!))
    await screen.findByRole('button', { name: 'Make an offer' })
    const promises = document.querySelector('[data-item-promises]')!
    expect(promises.textContent).toMatch(/Ships within 2 days.*You pay when you have it.*Your deposit comes back/s)
  })

  it('shows the full lock amount and the deadline before the offer goes out', async () => {
    const listing = sampleListings()[0]!
    await openApp(listingSharePath(listing))
    fireEvent.click(await screen.findByRole('button', { name: 'Make an offer' }))
    await screen.findByRole('button', { name: 'Send offer' })
    const builder = document.querySelector('[data-offer-builder]')!
    expect(builder.querySelector('[data-offer-total]')!.textContent).toContain((listing.priceSats * 2).toLocaleString('en-US'))
    expect(builder.textContent).toMatch(/14 days.*both people lose everything they locked/)
  })

  it('starts a practice trade with no account', async () => {
    await openApp(listingSharePath(sampleListings()[0]!))
    fireEvent.click(await screen.findByRole('button', { name: 'Make an offer' }))
    expect(await screen.findByRole('button', { name: 'Send offer' })).toBeTruthy()
    expect(localStorage.getItem('bfire:session')).toBeNull()
  })

  it('still asks for an account in Live mode', async () => {
    localStorage.setItem('bfire:schemaVersion', JSON.stringify(PROTOCOL_VERSION))
    localStorage.setItem('bfire:sandbox', 'false')
    await openApp('/trades')
    expect(await screen.findByRole('heading', { name: 'Create your account' })).toBeTruthy()
  })
})

describe('progress labels', () => {
  it('names a step as done only after it is done', async () => {
    const trade = await lockedLiveTrade()
    const labels = (stored: StoredTrade) => tradeMilestones(stored.trade).map((item) => item.label)
    expect(labels(acceptedOnly(trade)).slice(0, 2)).toEqual(['Offer agreed', 'Lock both deposits'])
    expect(labels(trade.stored('buyer'))[1]).toBe('Both deposits locked')
    const offered = { ...acceptedOnly(trade).trade, stage: 'offered' as const, acceptedAt: null, handshake: [] }
    expect(tradeMilestones(offered)[0]!.label).toBe('Offer sent')
    expect(tradeMilestones({ ...offered, stage: 'idle' })[0]!.label).toBe('Send the offer')
  })
})
