/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from 'vitest'
import { applyVaultRecovery, loadPendingSwaps, upsertPendingSwap } from '../src/ark/recoveryStore'
import { lockVaultSecrets, unlockVaultSecrets } from '../src/lib/vaultCrypto'
import { flushPendingSwapVault, setVaultPersistListener } from '../src/ark/vaultPersist'

afterEach(() => {
  localStorage.clear()
  setVaultPersistListener(null)
})

describe('continuous pending-swap vault persistence', () => {
  it('notifies the vault listener when a swap is created or changes status', async () => {
    const seen: string[] = []
    setVaultPersistListener(() => {
      seen.push(loadPendingSwaps()[0]?.status ?? '')
    })
    upsertPendingSwap({
      id: 'swap-live',
      direction: 'in',
      invoice: 'lnbc1example',
      amountSats: 1200,
      status: 'pending',
      createdAt: 1,
      updatedAt: 1,
    })
    await flushPendingSwapVault()
    expect(seen).toContain('pending')
    upsertPendingSwap({
      id: 'swap-live',
      direction: 'in',
      invoice: 'lnbc1example',
      amountSats: 1200,
      status: 'settled',
      createdAt: 1,
      updatedAt: 2,
    })
    await flushPendingSwapVault()
    expect(seen).toContain('settled')
  })

  it('rehydrates pending swaps from the encrypted vault recovery payload', async () => {
    upsertPendingSwap({
      id: 'swap-resume',
      direction: 'out',
      invoice: 'lnbc1resume',
      amountSats: 2500,
      status: 'pending',
      createdAt: 3,
      updatedAt: 3,
    })
    const locked = await lockVaultSecrets({
      tradeSecretHex: '11'.repeat(32),
      arkSeedHex: '22'.repeat(32),
      createdAt: 3,
      recovery: { pendingSwaps: loadPendingSwaps() },
    })
    localStorage.clear()
    expect(loadPendingSwaps()).toEqual([])
    const opened = await unlockVaultSecrets(locked)
    applyVaultRecovery(opened.recovery)
    expect(loadPendingSwaps()[0]?.id).toBe('swap-resume')
    expect(loadPendingSwaps()[0]?.invoice).toBe('lnbc1resume')
  })
})
