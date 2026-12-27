import { describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey, finalizeEvent } from 'nostr-tools/pure'
import { lockVaultSecrets } from '../src/lib/vaultCrypto'
import {
  IDENTITY_ALT,
  buildBfireIdentityUnsignedEvent,
  createVaultSecrets,
  latestBfireIdentity,
  parseBfireIdentityEvent,
  rotateTradeKey,
  tradePubkeyFromSecrets,
} from '../src/nostr/identity'
import { DEFAULT_RELAYS, IDENTITY_D, IDENTITY_KIND } from '../src/protocol/constants'

function signedIdentity(secret = generateSecretKey(), lock: 'none' | 'passphrase' = 'none') {
  const tradeSecret = generateSecretKey()
  const tradePubkey = getPublicKey(tradeSecret)
  const unsigned = buildBfireIdentityUnsignedEvent({
    tradePubkey,
    lock,
    relays: ['wss://relay.primal.net', 'wss://nos.lol'],
    encryptedVault: 'cipher-text',
    createdAt: 1_700_000_100,
  })
  return { event: finalizeEvent(unsigned, secret), tradePubkey, pubkey: getPublicKey(secret) }
}

describe('bfire identity', () => {
  it('creates a kind 30078 identity event with the locked tags', () => {
    const tradePubkey = getPublicKey(generateSecretKey())
    const unsigned = buildBfireIdentityUnsignedEvent({
      tradePubkey,
      lock: 'none',
      relays: ['wss://relay.damus.io'],
      encryptedVault: 'vault-cipher',
      createdAt: 42,
    })
    expect(unsigned.kind).toBe(IDENTITY_KIND)
    expect(unsigned.tags).toEqual(
      expect.arrayContaining([
        ['d', IDENTITY_D],
        ['tp', tradePubkey, 'v1'],
        ['lock', 'none'],
        ['alt', IDENTITY_ALT],
        ...DEFAULT_RELAYS.map((relay) => ['relay', relay]),
      ]),
    )
    expect(unsigned.tags.some((tag) => tag[0] === 'relay' && tag[1] === 'wss://relay.damus.io')).toBe(false)
    expect(unsigned.content).toBe('vault-cipher')
  })

  it('parses trade pubkey, lock, and relays from a signed event', () => {
    const { event, tradePubkey } = signedIdentity(generateSecretKey(), 'passphrase')
    const parsed = parseBfireIdentityEvent(event)
    expect(parsed?.tradePubkey).toBe(tradePubkey)
    expect(parsed?.lock).toBe('passphrase')
    expect(parsed?.relays).toEqual(['wss://relay.primal.net', 'wss://nos.lol'])
    expect(parsed?.content).toBe('cipher-text')
  })

  it('picks the newest valid identity event for a pubkey', () => {
    const secret = generateSecretKey()
    const first = signedIdentity(secret)
    const secondUnsigned = buildBfireIdentityUnsignedEvent({
      tradePubkey: first.tradePubkey,
      lock: 'none',
      relays: ['wss://nos.lol'],
      encryptedVault: 'newer',
      createdAt: first.event.created_at + 10,
    })
    const second = finalizeEvent(secondUnsigned, secret)
    const latest = latestBfireIdentity([first.event, second], first.pubkey)
    expect(latest?.content).toBe('newer')
  })

  it('rotates the trade key while preserving arkSeedHex and recording rotatedFrom', async () => {
    const current = createVaultSecrets(100)
    const rotated = rotateTradeKey(current, 200)
    expect(rotated.secrets.arkSeedHex).toBe(current.arkSeedHex)
    expect(rotated.secrets.tradeSecretHex).not.toBe(current.tradeSecretHex)
    expect(rotated.secrets.rotatedFrom).toBe(tradePubkeyFromSecrets(current))
    expect(rotated.tradePubkey).toBe(tradePubkeyFromSecrets(rotated.secrets))
    const envelope = await lockVaultSecrets(rotated.secrets)
    expect(envelope.lock).toBe('none')
  })
})
