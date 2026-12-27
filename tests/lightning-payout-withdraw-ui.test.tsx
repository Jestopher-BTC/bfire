/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { LightningPayoutPanel } from '../src/components/LightningPayoutPanel'

const { payLightning, quotePayLightning } = vi.hoisted(() => ({
  payLightning: vi.fn(async (_destination: string, _amountSats?: number) => ({
    txid: 'swap-out',
    mode: 'live' as const,
    swapId: 'swap-out',
  })),
  quotePayLightning: vi.fn(async (destination: string, amountSats?: number) => {
    const receiveSats = amountSats ?? 0
    const feeSats = Math.ceil((receiveSats * 35) / 10_000)
    return {
      destination,
      invoice: destination,
      receiveSats,
      walletCostSats: receiveSats + feeSats,
      feeSats,
    }
  }),
}))

vi.mock('../src/state/AppState', () => ({
  useAppState: () => mockAppState,
}))

vi.mock('../src/ark/swap', () => ({
  createSwapAdapter: vi.fn(async () => ({
    mode: 'live',
    network: 'bitcoin',
    payLightning,
    quotePayLightning,
    listSwaps: async () => [],
    recoverSwap: async (id: string) => ({ id, status: 'pending' }),
    dispose: async () => {},
  })),
}))

let mockAppState: Record<string, unknown> = {}

const TYPED_ADDRESS = 'buyer-return@cash.app'
const SAVED_ADDRESS = 'jestoph@cash.app'
const OTHER_ADDRESS = 'seller-refund@strike.me'
const INVOICE_WITH_AMOUNT = 'lnbcrt10000n1bfiredemomockinvoice'

function payoutState(options: { lud16?: string; balanceSats?: number } = {}) {
  return {
    sandbox: false,
    session: { lud16: options.lud16 ?? '', pubkey: 'me', arkPubkey: 'aa'.repeat(32) },
    arkWallet: { wallet: {}, network: 'bitcoin' },
    arkStatus: {
      connected: true,
      network: 'bitcoin',
      operator: 'https://arkade.sh',
      address: 'ark1qqexample',
      boardingAddress: 'bc1qexample',
      balanceSats: options.balanceSats ?? 5_000,
      boardingSats: 0,
    },
    arkOpening: false,
    refreshArkWallet: vi.fn(),
    trades: [],
  }
}

function destinationInput() {
  return screen.getByLabelText('Lightning Address or BOLT11 invoice') as HTMLInputElement
}

function partialAmountInput() {
  return screen.getByLabelText('Partial payout amount in sats') as HTMLInputElement
}

async function waitForAdapterReady() {
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Send partial payout' })).toBeTruthy()
  })
}

afterEach(() => {
  cleanup()
  localStorage.clear()
  payLightning.mockClear()
  quotePayLightning.mockClear()
})

describe('Lightning payout withdraw UI', () => {
  it('lets a user with no saved lud16 withdraw the full balance to a typed Lightning Address', async () => {
    const user = userEvent.setup()
    mockAppState = payoutState({ lud16: '' })
    render(<LightningPayoutPanel />)
    await waitForAdapterReady()

    expect(screen.queryByRole('button', { name: /Withdraw to / })).toBeNull()
    expect((screen.getByRole('button', { name: 'Withdraw' }) as HTMLButtonElement).disabled).toBe(true)

    await user.type(destinationInput(), `  ${TYPED_ADDRESS}  `)

    const withdraw = await screen.findByRole('button', { name: `Withdraw to ${TYPED_ADDRESS}` })
    await waitFor(() => {
      expect((withdraw as HTMLButtonElement).disabled).toBe(false)
    })

    await user.click(withdraw)

    await waitFor(() => {
      expect(payLightning).toHaveBeenCalled()
    })
    expect(payLightning.mock.calls.every((call) => call[0] === TYPED_ADDRESS)).toBe(true)
    expect(payLightning.mock.calls.some((call) => (call[1] ?? 0) > 0)).toBe(true)
    expect(destinationInput().value.trim()).toBe(TYPED_ADDRESS)
  })

  it('sweeps to a typed Lightning Address even when a different lud16 is saved', async () => {
    const user = userEvent.setup()
    mockAppState = payoutState({ lud16: SAVED_ADDRESS })
    render(<LightningPayoutPanel />)
    await waitForAdapterReady()

    expect(destinationInput().value).toBe(SAVED_ADDRESS)
    expect(screen.getByRole('button', { name: `Withdraw to ${SAVED_ADDRESS}` })).toBeTruthy()

    await user.tripleClick(destinationInput())
    await user.keyboard(OTHER_ADDRESS)

    const withdraw = await screen.findByRole('button', { name: `Withdraw to ${OTHER_ADDRESS}` })
    expect(screen.queryByRole('button', { name: `Withdraw to ${SAVED_ADDRESS}` })).toBeNull()
    await waitFor(() => {
      expect((withdraw as HTMLButtonElement).disabled).toBe(false)
    })

    await user.click(withdraw)

    await waitFor(() => {
      expect(payLightning).toHaveBeenCalled()
    })
    expect(payLightning.mock.calls.every((call) => call[0] === OTHER_ADDRESS)).toBe(true)
    expect(payLightning.mock.calls.some((call) => call[0] === SAVED_ADDRESS)).toBe(false)
    expect(destinationInput().value).toBe(OTHER_ADDRESS)
  })

  it('pays a pasted BOLT11 invoice with an embedded amount without a partial amount', async () => {
    const user = userEvent.setup()
    mockAppState = payoutState({ lud16: '' })
    render(<LightningPayoutPanel />)
    await waitForAdapterReady()

    await user.click(destinationInput())
    await user.paste(INVOICE_WITH_AMOUNT)

    expect(partialAmountInput().value).toBe('')
    const pay = await screen.findByRole('button', { name: 'Pay 1,000 sats invoice' })
    await waitFor(() => {
      expect((pay as HTMLButtonElement).disabled).toBe(false)
    })
    expect((screen.getByRole('button', { name: 'Send partial payout' }) as HTMLButtonElement).disabled).toBe(true)

    await user.click(pay)

    await waitFor(() => {
      expect(payLightning).toHaveBeenCalledWith(INVOICE_WITH_AMOUNT, 1000)
    })
  })

  it('keeps Pay invoice disabled when the wallet cannot cover the invoice amount', async () => {
    const user = userEvent.setup()
    mockAppState = payoutState({ lud16: '', balanceSats: 0 })
    render(<LightningPayoutPanel />)
    await waitForAdapterReady()

    await user.click(destinationInput())
    await user.paste(INVOICE_WITH_AMOUNT)

    const pay = await screen.findByRole('button', { name: 'Pay 1,000 sats invoice' })
    expect((pay as HTMLButtonElement).disabled).toBe(true)
    expect(payLightning).not.toHaveBeenCalled()
  })

  it('keeps withdraw disabled and explains what to enter when the destination is empty or invalid', async () => {
    const user = userEvent.setup()
    mockAppState = payoutState({ lud16: '' })
    render(<LightningPayoutPanel />)
    await waitForAdapterReady()

    const guidance =
      'Enter a Lightning Address or BOLT11 invoice to withdraw. You can also save a Lightning Address below for one-tap withdraw.'
    expect(screen.getByText(guidance)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Withdraw' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Send partial payout' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole('button', { name: /Withdraw to / })).toBeNull()
    expect(screen.queryByRole('button', { name: /Pay / })).toBeNull()

    await user.type(destinationInput(), 'not-a-lightning-destination')

    expect(screen.getByText(guidance)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Withdraw' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Send partial payout' }) as HTMLButtonElement).disabled).toBe(true)
    expect(payLightning).not.toHaveBeenCalled()
  })
})
