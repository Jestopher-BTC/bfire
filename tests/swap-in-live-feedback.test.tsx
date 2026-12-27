/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { LightningFundingPanel } from '../src/components/LightningFundingPanel'
import { ArkadeWalletPanel } from '../src/components/ArkadeWalletPanel'
import { ActionFeedbackProvider } from '../src/state/ActionFeedback'
import { ActionToast } from '../src/components/ActionToast'
import { upsertPendingSwap } from '../src/ark/recoveryStore'
import type { SwapInProgress } from '../src/ark/swapInProgress'

const watchers: Array<(progress: SwapInProgress) => void> = []

vi.mock('../src/state/AppState', () => ({
  useAppState: () => mockAppState,
}))

vi.mock('../src/ark/swap', () => ({
  createSwapAdapter: vi.fn(async () => ({
    mode: 'live',
    network: 'bitcoin',
    receiveLightning: async (amountSats: number) => {
      upsertPendingSwap({
        id: 'swap-live-in',
        direction: 'in',
        invoice: 'lnbc20000n1bfireliveinvoice',
        amountSats: amountSats + 10,
        netSats: amountSats,
        status: 'pending',
        createdAt: 1,
        updatedAt: 1,
      })
      return {
        invoice: 'lnbc20000n1bfireliveinvoice',
        amountSats,
        netSats: amountSats,
        invoiceSats: amountSats + 10,
        feeSats: 10,
        mode: 'live' as const,
        swapId: 'swap-live-in',
      }
    },
    payLightning: async () => ({ txid: 'swap-out', mode: 'live' }),
    listSwaps: async () => [],
    recoverSwap: async (id: string) => ({ id, status: 'pending' }),
    watchSwapIn: (_id: string, listener: (progress: SwapInProgress) => void) => {
      watchers.push(listener)
      listener({ id: 'swap-live-in', phase: 'waiting', outcome: 'open' })
      return () => {
        const index = watchers.indexOf(listener)
        if (index >= 0) watchers.splice(index, 1)
      }
    },
    dispose: async () => {},
  })),
}))

let mockAppState: Record<string, unknown> = {}

function emit(progress: SwapInProgress) {
  for (const listener of [...watchers]) listener(progress)
}

afterEach(() => {
  cleanup()
  localStorage.clear()
  watchers.length = 0
})

describe('live swap-in payment feedback', () => {
  it('advances the trade QR card from pending to paid, claiming, and credited while refreshing balance', async () => {
    const refreshArkWallet = vi.fn(async () => {})
    mockAppState = {
      sandbox: false,
      arkWallet: { wallet: {}, network: 'bitcoin' },
      arkStatus: { balanceSats: 0, network: 'bitcoin' },
      arkOpening: false,
      refreshArkWallet,
    }
    upsertPendingSwap({
      id: 'swap-live-in',
      direction: 'in',
      invoice: 'lnbc20000n1bfireliveinvoice',
      amountSats: 2_010,
      netSats: 2_000,
      status: 'pending',
      createdAt: 1,
      updatedAt: 1,
    })

    render(
      <ActionFeedbackProvider>
        <LightningFundingPanel lockSats={2_000} />
        <ActionToast />
      </ActionFeedbackProvider>,
    )

    expect(await screen.findByText('Waiting for payment', { selector: '[data-swap-in-toast] strong' })).toBeTruthy()
    expect(screen.getByText('lnbc20000n1bfireliveinvoice')).toBeTruthy()

    await waitFor(() => {
      expect(watchers.length).toBeGreaterThan(0)
    })

    act(() => {
      emit({
        id: 'swap-live-in',
        phase: 'paid',
        outcome: 'funded',
        protocolState: 'claimable',
      })
    })
    expect(await screen.findByText('Payment received!', { selector: '[data-swap-in-toast] strong' })).toBeTruthy()
    expect(screen.getByText(/Lightning payment received — claiming to your BFire wallet/, { selector: '[data-swap-in-toast] p' })).toBeTruthy()
    expect(screen.getByText(/Lightning payment received — claiming to your BFire wallet/, { selector: '.action-toast p' })).toBeTruthy()

    act(() => {
      emit({
        id: 'swap-live-in',
        phase: 'claiming',
        outcome: 'funded',
        protocolState: 'claimed',
      })
    })
    expect(screen.getByText('Claiming', { selector: '[data-swap-in-step="claiming"]' })).toBeTruthy()
    expect(screen.getByText('Payment received!', { selector: '[data-swap-in-toast] strong' })).toBeTruthy()

    act(() => {
      emit({
        id: 'swap-live-in',
        phase: 'credited',
        outcome: 'claimed',
        protocolState: 'settled',
      })
    })
    expect(await screen.findByText('Credited & ready!', { selector: '[data-swap-in-toast] strong' })).toBeTruthy()
    expect(screen.getByText('2,000 sats credited to your BFire wallet — ready to lock', { selector: '[data-swap-in-toast] p' })).toBeTruthy()
    await waitFor(() => {
      expect(refreshArkWallet).toHaveBeenCalled()
    })
  })

  it('shows a retry action when the live swap-in fails', async () => {
    mockAppState = {
      sandbox: false,
      arkWallet: { wallet: {}, network: 'bitcoin' },
      arkStatus: { balanceSats: 0, network: 'bitcoin' },
      arkOpening: false,
      refreshArkWallet: vi.fn(),
    }
    upsertPendingSwap({
      id: 'swap-live-in',
      direction: 'in',
      invoice: 'lnbc20000n1bfireliveinvoice',
      amountSats: 2_010,
      netSats: 2_000,
      status: 'pending',
      createdAt: 1,
      updatedAt: 1,
    })
    render(
      <ActionFeedbackProvider>
        <LightningFundingPanel lockSats={2_000} />
      </ActionFeedbackProvider>,
    )
    await waitFor(() => {
      expect(watchers.length).toBeGreaterThan(0)
    })
    act(() => {
      emit({
        id: 'swap-live-in',
        phase: 'failed',
        outcome: 'failed',
        failure: 'Solver claim window closed',
      })
    })
    expect(await screen.findByText('Swap failed', { selector: '[data-swap-in-toast] strong' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Create a new invoice' })).toBeTruthy()
  })
})

describe('payout swap-in QR restore', () => {
  it('restores an active unpaid swap-in invoice and QR card after reload', async () => {
    mockAppState = {
      sandbox: false,
      session: { arkPubkey: 'aa'.repeat(32) },
      arkWallet: {
        wallet: {},
        network: 'bitcoin',
        notifyIncomingFunds: async () => () => {},
      },
      arkStatus: {
        connected: true,
        network: 'bitcoin',
        operator: 'https://arkade.computer',
        address: 'ark1qqexample',
        boardingAddress: 'bc1qexample',
        balanceSats: 0,
        boardingSats: 0,
      },
      arkError: '',
      arkOpening: false,
      refreshArkWallet: vi.fn(),
    }
    upsertPendingSwap({
      id: 'swap-payout-reload',
      direction: 'in',
      invoice: 'lnbc15000n1bfirepayoutreload',
      amountSats: 1_553,
      netSats: 1_500,
      status: 'pending',
      createdAt: 1,
      updatedAt: 1,
    })

    render(
      <MemoryRouter>
        <ActionFeedbackProvider>
          <ArkadeWalletPanel />
        </ActionFeedbackProvider>
      </MemoryRouter>,
    )

    const invoiceCard = await screen.findByText('lnbc15000n1bfirepayoutreload', {
      selector: '[data-lightning-invoice] .mono',
    })
    expect(invoiceCard).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Add funds over Lightning' })).toBeTruthy()
    await waitFor(() => {
      expect(screen.getByAltText('Lightning invoice QR code')).toBeTruthy()
    })
    expect(screen.getByText('Waiting for payment', { selector: '[data-swap-in-toast] strong' })).toBeTruthy()
  })
})
