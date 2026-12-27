/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { PROTOCOL_VERSION } from '../src/protocol/constants'
import type { StoredTrade } from '../src/types'
import { lockedLiveTrade, type LockedLiveTrade } from './helpers/lockedLiveTrade'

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
vi.mock('../src/ark/wallet', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/ark/wallet')>()),
  ensureArkWallet: vi.fn(async () => ({ refresh: async () => ({ balanceSats: 0 }) })),
  disposeArkWallet: vi.fn(async () => undefined),
  getActiveArkWallet: () => null,
}))

const verifyLiveFunding = vi.fn()
vi.mock('../src/ark/verifyLive', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/ark/verifyLive')>()),
  verifyLiveFunding: (...args: unknown[]) => verifyLiveFunding(...args),
}))

const saved = () => (JSON.parse(localStorage.getItem('bfire:trades')!) as StoredTrade[])[0]!

beforeEach(() => localStorage.clear())
afterEach(() => cleanup())

async function openAsSeller(trade: LockedLiveTrade) {
  localStorage.setItem('bfire:schemaVersion', JSON.stringify(PROTOCOL_VERSION))
  localStorage.setItem('bfire:sandbox', 'false')
  localStorage.setItem('bfire:session', JSON.stringify(trade.seller))
  localStorage.setItem('bfire:trades', JSON.stringify([trade.stored('seller')]))
  const { AppStateProvider } = await import('../src/state/AppState')
  const { BtcPriceProvider } = await import('../src/state/BtcPrice')
  const { ActionFeedbackProvider } = await import('../src/state/ActionFeedback')
  const { TradePage } = await import('../src/pages/Trade')
  render(
    <MemoryRouter initialEntries={['/trades/trade_locked_live']}>
      <AppStateProvider>
        <BtcPriceProvider>
          <ActionFeedbackProvider>
            <Routes>
              <Route path="/trades/:id" element={<TradePage />} />
            </Routes>
          </ActionFeedbackProvider>
        </BtcPriceProvider>
      </AppStateProvider>
    </MemoryRouter>,
  )
}

function markShipped() {
  fireEvent.click(screen.getByRole('button', { name: /Add (shipping|handoff) update \(optional\)/i }))
  fireEvent.click(screen.getByRole('button', { name: 'Confirm handoff' }))
}

it('stops the seller from shipping when the operator does not confirm the escrow', async () => {
  verifyLiveFunding.mockResolvedValue({ status: 'rejected', reason: 'No escrow funding transaction was provided' })
  await openAsSeller(await lockedLiveTrade())
  await waitFor(() => expect(screen.getByText('The escrow check failed')).toBeTruthy())
  markShipped()
  await waitFor(() => expect(screen.getAllByText(/Do not ship/).length).toBeGreaterThan(1))
  expect(saved().trade.stage).toBe('locked')
})

it('lets the seller ship after the operator confirms the escrow', async () => {
  verifyLiveFunding.mockResolvedValue({ status: 'verified' })
  await openAsSeller(await lockedLiveTrade())
  await waitFor(() => expect(saved().escrowCheck?.status).toBe('verified'))
  await waitFor(() => expect(document.querySelector('[data-escrow-check]')).toBeNull())
  markShipped()
  await waitFor(() => expect(saved().trade.stage).toBe('handoff'))
})
