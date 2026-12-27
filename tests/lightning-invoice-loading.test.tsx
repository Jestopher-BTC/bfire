/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { LightningFundingPanel } from '../src/components/LightningFundingPanel'
import { ArkadeWalletPanel } from '../src/components/ArkadeWalletPanel'
import { ActionFeedbackProvider } from '../src/state/ActionFeedback'
import {
  LIGHTNING_INVOICE_TIMEOUT_MESSAGE,
  withLightningInvoiceTimeout,
} from '../src/lib/lightningInvoiceTimeout'

type ReceiveResult = {
  invoice: string
  amountSats: number
  netSats: number
  invoiceSats: number
  feeSats: number
  mode: 'live'
  swapId: string
}

let receiveImpl: (amountSats: number) => Promise<ReceiveResult> = async (amountSats) => invoiceFor(amountSats)

vi.mock('../src/state/AppState', () => ({
  useAppState: () => mockAppState,
}))

vi.mock('../src/ark/swap', () => ({
  createSwapAdapter: vi.fn(async () => ({
    mode: 'live',
    network: 'bitcoin',
    receiveLightning: (amountSats: number) => receiveImpl(amountSats),
    payLightning: async () => ({ txid: 'swap-out', mode: 'live' }),
    listSwaps: async () => [],
    recoverSwap: async (id: string) => ({ id, status: 'pending' }),
    watchSwapIn: () => () => {},
    dispose: async () => {},
  })),
}))

let mockAppState: Record<string, unknown> = {}

function invoiceFor(amountSats: number): ReceiveResult {
  return {
    invoice: 'lnbc20000n1bfireloadinginvoice',
    amountSats,
    netSats: amountSats,
    invoiceSats: amountSats + 10,
    feeSats: 10,
    mode: 'live',
    swapId: 'swap-loading-in',
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function liveWalletState() {
  return {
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
    trades: [],
  }
}

afterEach(() => {
  cleanup()
  localStorage.clear()
  receiveImpl = async (amountSats) => invoiceFor(amountSats)
})

describe('Lightning invoice loading states', () => {
  it('shows a loading card on the trade funding panel, then the invoice QR after the solver quote resolves', async () => {
    const pending = deferred<ReceiveResult>()
    receiveImpl = () => pending.promise
    mockAppState = {
      sandbox: false,
      arkWallet: { wallet: {}, network: 'bitcoin' },
      arkStatus: { balanceSats: 0, network: 'bitcoin' },
      arkOpening: false,
      refreshArkWallet: vi.fn(),
    }

    render(
      <ActionFeedbackProvider>
        <LightningFundingPanel lockSats={2_000} autoPay />
      </ActionFeedbackProvider>,
    )

    const loading = await screen.findByRole('status')
    expect(loading.getAttribute('aria-busy')).toBe('true')
    expect(screen.getByText('Creating Lightning invoice…')).toBeTruthy()
    expect(screen.getByText('Requesting quote from Lightning solver…')).toBeTruthy()
    expect(document.querySelector('[data-lightning-invoice-loading="true"]')).toBeTruthy()
    expect(document.querySelector('.lightning-spinner')).toBeTruthy()
    expect(document.querySelector('.lightning-qr-skeleton')).toBeTruthy()

    pending.resolve(invoiceFor(2_000))
    expect(await screen.findByText('lnbc20000n1bfireloadinginvoice')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy invoice' })).toBeTruthy()
    await waitFor(() => {
      expect(screen.getByAltText('Lightning invoice QR code')).toBeTruthy()
    })
    expect(document.querySelector('[data-lightning-invoice-loading="true"]')).toBeNull()
  })

  it('shows a retryable error when trade invoice generation fails', async () => {
    receiveImpl = async () => {
      throw new Error('Lightning solver unreachable')
    }
    mockAppState = {
      sandbox: false,
      arkWallet: { wallet: {}, network: 'bitcoin' },
      arkStatus: { balanceSats: 0, network: 'bitcoin' },
      arkOpening: false,
      refreshArkWallet: vi.fn(),
    }

    render(
      <ActionFeedbackProvider>
        <LightningFundingPanel lockSats={2_000} autoPay />
      </ActionFeedbackProvider>,
    )

    expect(await screen.findByText('Lightning solver unreachable')).toBeTruthy()
    expect(document.querySelector('[data-lightning-invoice-error="true"]')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
  })

  it('disables the wallet Add funds button while the invoice quote is pending, then shows the QR card', async () => {
    const pending = deferred<ReceiveResult>()
    receiveImpl = () => pending.promise
    mockAppState = liveWalletState()
    const user = userEvent.setup()

    render(
      <MemoryRouter>
        <ActionFeedbackProvider>
          <ArkadeWalletPanel />
        </ActionFeedbackProvider>
      </MemoryRouter>,
    )

    await user.type(screen.getByLabelText('Swap-in amount in sats'), '2000')
    const create = await screen.findByRole('button', { name: 'Create Lightning swap-in invoice' })
    await waitFor(() => {
      expect(create).not.toHaveProperty('disabled', true)
    })
    await user.click(create)

    const busyButton = await screen.findByRole('button', { name: /Creating Lightning invoice/ })
    expect(busyButton).toHaveProperty('disabled', true)
    expect(busyButton.getAttribute('aria-busy')).toBe('true')
    const loading = screen.getByRole('status', { name: 'Creating Lightning invoice…' })
    expect(loading.getAttribute('aria-busy')).toBe('true')
    expect(screen.getByText('Requesting quote from Lightning solver…')).toBeTruthy()

    await user.click(busyButton)
    pending.resolve(invoiceFor(2_000))

    expect(await screen.findByText('lnbc20000n1bfireloadinginvoice')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy invoice' })).toBeTruthy()
    await waitFor(() => {
      expect(screen.getByAltText('Lightning invoice QR code')).toBeTruthy()
    })
    expect(screen.getByRole('button', { name: 'Create Lightning swap-in invoice' })).toBeTruthy()
  })

  it('shows a wallet invoice error and retries after a rejected solver quote', async () => {
    receiveImpl = async () => {
      throw new Error('Lightning solver unreachable')
    }
    mockAppState = liveWalletState()
    const user = userEvent.setup()

    render(
      <MemoryRouter>
        <ActionFeedbackProvider>
          <ArkadeWalletPanel />
        </ActionFeedbackProvider>
      </MemoryRouter>,
    )

    await user.type(screen.getByLabelText('Swap-in amount in sats'), '2000')
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Create Lightning swap-in invoice' })).not.toHaveProperty('disabled', true)
    })
    await user.click(screen.getByRole('button', { name: 'Create Lightning swap-in invoice' }))

    expect(await screen.findByText('Lightning solver unreachable', { selector: '[data-lightning-invoice-error="true"] .error' })).toBeTruthy()
    expect(screen.getAllByText('Lightning solver unreachable').length).toBeGreaterThan(0)
    const retry = screen.getByRole('button', { name: 'Try again' })
    receiveImpl = async (amountSats) => invoiceFor(amountSats)
    await user.click(retry)
    expect(await screen.findByText('lnbc20000n1bfireloadinginvoice')).toBeTruthy()
  })
})

describe('Lightning invoice timeout helper', () => {
  it('rejects with a retryable timeout message', async () => {
    vi.useFakeTimers()
    const hung = new Promise<string>(() => {})
    const result = withLightningInvoiceTimeout(hung, 20)
    const assertion = expect(result).rejects.toThrow(LIGHTNING_INVOICE_TIMEOUT_MESSAGE)
    await vi.advanceTimersByTimeAsync(20)
    await assertion
    vi.useRealTimers()
  })
})
