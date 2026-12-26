/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { LightningFundingPanel } from '../src/components/LightningFundingPanel'
import { upsertPendingSwap } from '../src/ark/recoveryStore'

vi.mock('../src/state/AppState', () => ({
  useAppState: () => mockAppState,
}))

vi.mock('../src/ark/swap', () => ({
  createSwapAdapter: vi.fn(async () => ({
    mode: 'live',
    network: 'bitcoin',
    receiveLightning: async (amountSats: number) => ({
      invoice: 'lnbc1reloadinvoice',
      amountSats,
      netSats: amountSats,
      invoiceSats: amountSats + 10,
      feeSats: 10,
      mode: 'live',
    }),
    payLightning: async () => ({ txid: 'swap-out', mode: 'live' }),
    listSwaps: async () => [],
    recoverSwap: async (id: string) => ({ id, status: 'pending' }),
    dispose: async () => {},
  })),
}))

let mockAppState: Record<string, unknown> = {}

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('live trade funding UI regressions', () => {
  it('re-displays a pending swap-in BOLT11 invoice and QR after reload', async () => {
    mockAppState = {
      sandbox: false,
      arkWallet: { wallet: {}, network: 'bitcoin' },
      arkStatus: { balanceSats: 0, network: 'bitcoin' },
      arkOpening: false,
      refreshArkWallet: vi.fn(),
    }
    upsertPendingSwap({
      id: 'swap-reload',
      direction: 'in',
      invoice: 'lnbc20000n1bfirereloadinvoice',
      amountSats: 2_070,
      netSats: 2_000,
      status: 'pending',
      createdAt: 1,
      updatedAt: 1,
    })
    render(<LightningFundingPanel lockSats={2_000} />)
    expect(await screen.findByText('lnbc20000n1bfirereloadinvoice')).toBeTruthy()
    await waitFor(() => {
      expect(screen.getByAltText('Lightning invoice QR code')).toBeTruthy()
    })
  })

  it('shows a syncing state instead of flashing 0 sats while the wallet hydrates', () => {
    mockAppState = {
      sandbox: false,
      arkWallet: null,
      arkStatus: null,
      arkOpening: true,
      refreshArkWallet: vi.fn(),
    }
    render(<LightningFundingPanel lockSats={2_000} />)
    expect(screen.getByText(/Syncing wallet balance/)).toBeTruthy()
    expect(screen.queryByText('0 sats')).toBeNull()
  })
})
