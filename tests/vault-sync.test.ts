import { describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { lockVaultSecrets } from '../src/lib/vaultCrypto'
import { createVaultSecrets, deriveSharedVaultKeys, tradePubkeyFromSecrets } from '../src/nostr/identity'
import { pubkeyFromSecret } from '../src/nostr/keys'

describe('shared vault unlock', () => {
  it('lets a laptop and a phone derive the same trade key and ark seed', async () => {
    const identitySecret = generateSecretKey()
    const identityPubkey = getPublicKey(identitySecret)
    const secrets = createVaultSecrets()
    const envelope = await lockVaultSecrets(secrets)

    const laptop = await deriveSharedVaultKeys(envelope)
    const phone = await deriveSharedVaultKeys(envelope)

    expect(laptop.tradePubkey).toBe(phone.tradePubkey)
    expect(laptop.arkSeedHex).toBe(phone.arkSeedHex)
    expect(laptop.tradePubkey).toBe(tradePubkeyFromSecrets(secrets))
    expect(laptop.arkPubkey).toBe(pubkeyFromSecret(secrets.arkSeedHex))
    expect(identityPubkey).toHaveLength(64)
  })
})
