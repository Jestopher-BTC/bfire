import { describe, expect, it } from 'vitest'
import { bytesToHex } from '../src/lib/bytes'
import {
  lockVaultSecrets,
  TamperedVaultError,
  unlockVaultSecrets,
  WrongPassphraseError,
  type VaultSecrets,
} from '../src/lib/vaultCrypto'

function sampleSecrets(): VaultSecrets {
  return {
    tradeSecretHex: bytesToHex(new Uint8Array(32).fill(1)),
    arkSeedHex: bytesToHex(new Uint8Array(32).fill(2)),
    createdAt: 1_700_000_000,
  }
}

describe('vaultCrypto', () => {
  it('round-trips a vault with lock none', async () => {
    const secrets = sampleSecrets()
    const envelope = await lockVaultSecrets(secrets)
    expect(envelope.v).toBe(2)
    expect(envelope.lock).toBe('none')
    expect(envelope.secrets).toEqual(secrets)
    await expect(unlockVaultSecrets(envelope)).resolves.toEqual(secrets)
  })

  it('round-trips a vault with a passphrase lock', async () => {
    const secrets = sampleSecrets()
    const envelope = await lockVaultSecrets(secrets, { passphrase: 'correct horse', iterations: 1_000 })
    expect(envelope.lock).toBe('passphrase')
    expect(typeof envelope.secrets).toBe('string')
    expect(envelope.kdf?.alg).toBe('pbkdf2-sha256')
    await expect(unlockVaultSecrets(envelope, 'correct horse')).resolves.toEqual(secrets)
  })

  it('throws a typed error for the wrong passphrase', async () => {
    const envelope = await lockVaultSecrets(sampleSecrets(), { passphrase: 'correct horse', iterations: 1_000 })
    await expect(unlockVaultSecrets(envelope, 'wrong passphrase')).rejects.toBeInstanceOf(WrongPassphraseError)
    await expect(unlockVaultSecrets(envelope, 'wrong passphrase')).rejects.toMatchObject({ code: 'wrong_passphrase' })
  })

  it('fails when the ciphertext is tampered with', async () => {
    const envelope = await lockVaultSecrets(sampleSecrets(), { passphrase: 'correct horse', iterations: 1_000 })
    const raw = envelope.secrets
    if (typeof raw !== 'string') throw new Error('expected ciphertext')
    const tampered = {
      ...envelope,
      secrets: `${raw.slice(0, -2)}aa`,
    }
    await expect(unlockVaultSecrets(tampered, 'correct horse')).rejects.toBeInstanceOf(WrongPassphraseError)
  })

  it('fails when a lock-none vault is missing secrets', async () => {
    await expect(
      unlockVaultSecrets({
        v: 2,
        lock: 'none',
        secrets: 'not-an-object' as unknown as VaultSecrets,
      }),
    ).rejects.toBeInstanceOf(Error)
    expect(TamperedVaultError).toBeDefined()
  })
})
