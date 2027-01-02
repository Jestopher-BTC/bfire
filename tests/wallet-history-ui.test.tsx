/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { WalletPage } from '../src/pages/Wallet'
import { ActionFeedbackProvider } from '../src/state/ActionFeedback'
import { saveCachedWalletHistory } from '../src/lib/walletHistory'
import { setV03TradeSnapshot } from '../src/lib/v03TradeSnapshot'
import { setV03TradesEnabled } from '../src/lib/v03Trades'
import type { TradeRecord } from '../src/state/v03/record'

vi.mock('../src/state/AppState', () => ({
  useAppState: () => mockAppState,
}))

vi.mock('../src/ark/swap', () => ({
  createSwapAdapter: vi.fn(async () => ({
    mode: 'live',
    network: 'mutinynet',
    receiveLightning: async (amountSats: number) => ({ invoice: 'lnbc1', amountSats, netSats: amountSats, invoiceSats: amountSats, feeSats: 0, mode: 'live' }),
    payLightning: async () => ({ txid: 'swap-out', mode: 'live' }),
    listSwaps: async () => [],
    recoverSwap: async (id: string) => ({ id, status: 'pending' }),
    dispose: async () => {},
  })),
}))

let mockAppState: Record<string, unknown> = {}

const LOCK = '11'.repeat(32)

function lockedRecord(): TradeRecord {
  return {
    v: 1,
    id: 'ab'.repeat(32),
    role: 'buyer',
    peer: 'ff'.repeat(32),
    relays: [],
    tradeKeyName: 'trade',
    contractKeyName: 'contract',
    listing: { tags: [['title', 'Ox']] },
    sent: [],
    received: [],
    lockApproved: true,
    terms: {
      price: 10_000,
      params: { buyerDeposit: 10_000, sellerDeposit: 10_000, advance: 0 },
    } as never,
    attempts: [{ n: 1, coins: [], txid: LOCK, signedAt: 1_700_000_000 }],
    fallbacks: {},
    place: { kind: 'locked', agreementHash: '00'.repeat(32), txid: LOCK },
    fees: {},
    lookAt: 0,
    slowAt: 0,
  }
}

afterEach(() => {
  cleanup()
  localStorage.clear()
  setV03TradeSnapshot([])
  setV03TradesEnabled(false)
})

describe('wallet history UI', () => {
  it('shows available, in escrow, total, and a locked trade row', async () => {
    setV03TradesEnabled(true)
    setV03TradeSnapshot([{ record: lockedRecord(), trade: { state: 'locked' } as never }])
    saveCachedWalletHistory('bb'.repeat(32), [{
      key: { boardingTxid: '', commitmentTxid: '', arkTxid: LOCK },
      type: 'SENT',
      amount: 20_000,
      settled: true,
      createdAt: Date.now(),
      tag: 'offchain',
    }])
    mockAppState = {
      sandbox: false,
      session: { pubkey: 'bb'.repeat(32), lud16: 'jesse@strike.me', arkPubkey: 'aa'.repeat(32) },
      lud16Draft: 'jesse@strike.me',
      setLud16Draft: vi.fn(),
      saveLightningAddress: vi.fn(),
      arkWallet: {
        network: 'mutinynet',
        getTransactionHistory: async () => [{
          key: { boardingTxid: '', commitmentTxid: '', arkTxid: LOCK },
          type: 'SENT',
          amount: 20_000,
          settled: true,
          createdAt: Date.now(),
          tag: 'offchain',
        }],
        notifyIncomingFunds: async () => () => {},
      },
      arkStatus: { connected: true, network: 'mutinynet', operator: 'https://mutinynet.arkade.sh', balanceSats: 4_000, boardingSats: 0 },
      arkError: '',
      arkOpening: false,
      refreshArkWallet: vi.fn(),
      trades: [],
    }
    render(
      <ActionFeedbackProvider>
        <MemoryRouter initialEntries={['/wallet']}>
          <Routes>
            <Route path="/wallet" element={<WalletPage />} />
            <Route path="/v03/:id" element={<h1>Trade</h1>} />
          </Routes>
        </MemoryRouter>
      </ActionFeedbackProvider>,
    )
    expect(await screen.findByRole('heading', { name: 'Transaction history' })).toBeTruthy()
    expect(screen.getByText('Available')).toBeTruthy()
    expect(screen.getAllByText('In escrow').length).toBeGreaterThan(0)
    expect(screen.getByText('Total')).toBeTruthy()
    expect(await screen.findByText('Locked in trade: Ox')).toBeTruthy()
    expect(screen.getByText('Ox')).toBeTruthy()
    expect(screen.getByText('Bought')).toBeTruthy()
    expect(screen.getByText('Open')).toBeTruthy()
    expect(screen.getByText('net')).toBeTruthy()
    expect(screen.getByText('In escrow', { selector: '.history-pill' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'By trade' }).getAttribute('aria-pressed')).toBe('true')
    await userEvent.click(screen.getByRole('button', { name: 'Chronological' }))
    expect(screen.getByRole('button', { name: 'Chronological' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByText('Bought')).toBeNull()
    expect(screen.getByText('Locked in trade: Ox')).toBeTruthy()
    expect(localStorage.getItem('bfire:walletHistoryView')).toBe('"chrono"')
  })
})
