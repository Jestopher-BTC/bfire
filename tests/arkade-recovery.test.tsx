/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { fundMadEscrow } from '../src/ark/escrow'
import { restoreLocalSession } from '../src/nostr/auth'
import { nsecFromSecret, randomSecretHex } from '../src/nostr/keys'
import { lockVaultSecrets, unlockVaultSecrets } from '../src/lib/vaultCrypto'
import { applyVaultRecovery, loadPendingSwaps, upsertPendingSwap } from '../src/ark/recoveryStore'
import { createTradeArkBackup, deriveTradeArkKeypair, restoreTradeArkBackup } from '../src/ark/keys'
import { getPublicKey } from 'nostr-tools/pure'
import { hexToBytes } from '../src/lib/bytes'
import { assertLiveForfeitDestination } from '../src/ark/liveEscrow'
import { ArkadeWalletPanel } from '../src/components/ArkadeWalletPanel'

vi.mock('../src/state/AppState', () => ({
  useAppState: () => mockAppState,
}))

vi.mock('../src/ark/swap', () => ({
  createSwapAdapter: vi.fn(async () => ({
    mode: 'live',
    network: 'mutinynet',
    receiveLightning: async (amountSats: number) => ({
      invoice: 'lntb10530n1bfireswapinvoice',
      amountSats,
      netSats: amountSats,
      invoiceSats: 1053,
      feeSats: 53,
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

describe('nsec restore does not mint an Arkade seed', () => {
  it('leaves the Arkade seed empty until the vault is recovered', async () => {
    const restored = await restoreLocalSession(nsecFromSecret(randomSecretHex()), '')
    expect(restored.arkSecretHex).toBe('')
    expect(restored.arkPubkey).toBe('')
  })
})

describe('MAD escrow guardrails', () => {
  it('refuses a one-sided escrow send', async () => {
    await expect(fundMadEscrow({} as never, 'ark1qqexample', 1000)).rejects.toThrow(/One-sided escrow/)
  })

  it('refuses a live Lightning forfeit destination on mainnet', () => {
    expect(() =>
      assertLiveForfeitDestination({ forfeit: 'opensats@npub.cash', forfeitAddress: 'opensats@npub.cash' }, 'bitcoin'),
    ).toThrow(/ark1/)
  })
})

describe('vault recovery and NIP-44 trade-key backup', () => {
  it('round-trips pending swaps and trade Ark backups through the vault', async () => {
    upsertPendingSwap({
      id: 'swap-1',
      direction: 'in',
      invoice: 'lntb10530n1example',
      amountSats: 1053,
      status: 'pending',
      createdAt: 1,
      updatedAt: 1,
    })
    const secrets = {
      tradeSecretHex: '11'.repeat(32),
      arkSeedHex: '22'.repeat(32),
      createdAt: 1,
      recovery: {
        pendingSwaps: loadPendingSwaps(),
      },
    }
    const locked = await lockVaultSecrets(secrets)
    const opened = await unlockVaultSecrets(locked)
    expect(opened.recovery?.pendingSwaps?.[0]?.id).toBe('swap-1')
    applyVaultRecovery(opened.recovery)
    expect(loadPendingSwaps()[0]?.invoice).toBe('lntb10530n1example')

    const nostrSecretHex = '33'.repeat(32)
    const nostrPubkey = getPublicKey(hexToBytes(nostrSecretHex))
    const keypair = await deriveTradeArkKeypair({ tradeId: 'trade-live', nostrSecretHex })
    const backup = createTradeArkBackup({ keypair, nostrSecretHex, nostrPubkey })
    const restored = restoreTradeArkBackup({ ciphertext: backup.ciphertext, nostrSecretHex, nostrPubkey })
    expect(restored.secretHex).toBe(keypair.secretHex)
  })
})

describe('ArkadeWalletPanel on Payout live mode', () => {
  it('renders the live network badge and Lightning swap-in controls', () => {
    mockAppState = {
      sandbox: false,
      session: { arkPubkey: 'aa'.repeat(32) },
      arkWallet: null,
      arkStatus: {
        connected: true,
        network: 'mutinynet',
        operator: 'https://mutinynet.arkade.sh',
        address: 'tark1qqexample',
        boardingAddress: 'tb1qexample',
        balanceSats: 0,
        boardingSats: 0,
      },
      arkError: '',
      arkOpening: false,
      refreshArkWallet: vi.fn(),
    }
    render(
      <MemoryRouter>
        <ArkadeWalletPanel />
      </MemoryRouter>,
    )
    expect(screen.getByRole('heading', { name: 'Arkade wallet' })).toBeTruthy()
    expect(screen.getByText('Mutinynet')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Create Lightning swap-in invoice' })).toBeTruthy()
    expect(screen.getByText(/Pending swaps and recovery/)).toBeTruthy()
    expect(screen.getByText(/Recovery and diagnostics/)).toBeTruthy()
  })

  it('shows net sats to receive and the full invoice amount including solver fee', async () => {
    mockAppState = {
      sandbox: false,
      session: { arkPubkey: 'aa'.repeat(32) },
      arkWallet: {
        wallet: {},
        network: 'mutinynet',
        notifyIncomingFunds: async () => () => {},
      },
      arkStatus: {
        connected: true,
        network: 'mutinynet',
        operator: 'https://mutinynet.arkade.sh',
        address: 'tark1qqexample',
        boardingAddress: 'tb1qexample',
        balanceSats: 0,
        boardingSats: 0,
      },
      arkError: '',
      arkOpening: false,
      refreshArkWallet: vi.fn(),
    }
    render(
      <MemoryRouter>
        <ArkadeWalletPanel />
      </MemoryRouter>,
    )
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Lightning swap amount in sats'), '1000')
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Create Lightning swap-in invoice' })).not.toHaveProperty('disabled', true)
    })
    await user.click(screen.getByRole('button', { name: 'Create Lightning swap-in invoice' }))
    expect(await screen.findByText(/You receive 1,000 sats\. Pay 1,053 sats including the solver fee/)).toBeTruthy()
    expect(screen.getByText(/in this Arkade wallet/)).toBeTruthy()
    expect(screen.getByText(/Invoice amount/)).toBeTruthy()
    expect(screen.getByText(/includes 53 sats solver fee/)).toBeTruthy()
    expect(screen.getByText('lntb10530n1bfireswapinvoice')).toBeTruthy()
  })
})
