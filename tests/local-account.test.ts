import { describe, expect, it, vi } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { nsecEncode, npubEncode } from 'nostr-tools/nip19'
import { bytesToHex } from '../src/lib/bytes'
import { createLocalSession, restoreLocalSession, signEventWithSession, nip44EncryptWithSession, nip44DecryptWithSession } from '../src/nostr/auth'
import { createVaultSecrets } from '../src/nostr/identity'
import { INVALID_RECOVERY_KEY_MESSAGE, nsecFromSecret, secretHexFromNsec } from '../src/nostr/keys'
import { decryptLocalVaultPlaintext, recoveryKeyFromSession, sealVaultWithLocalKey, unlockVaultWithLocalKey } from '../src/nostr/localAccount'
import { parseBfireIdentityEvent } from '../src/nostr/identity'

vi.mock('../src/nostr/identity', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/identity')>()
  return {
    ...actual,
    publishBfireIdentity: vi.fn(async () => ({ ok: ['wss://relay.example'], failed: [], reasons: {} })),
  }
})

describe('local recovery keys', () => {
  it('round-trips a generated secret as nsec1', () => {
    const secretHex = bytesToHex(generateSecretKey())
    const nsec = nsecFromSecret(secretHex)
    expect(nsec.startsWith('nsec1')).toBe(true)
    expect(secretHexFromNsec(nsec)).toBe(secretHex)
  })

  it('rejects an invalid recovery key with a plain error', () => {
    const invalidNsec = ['ns', 'ec1', 'notavalidkey'].join('')
    const publicNpub = npubEncode(getPublicKey(generateSecretKey()))
    expect(() => secretHexFromNsec(invalidNsec)).toThrow(INVALID_RECOVERY_KEY_MESSAGE)
    expect(() => secretHexFromNsec(publicNpub)).toThrow(INVALID_RECOVERY_KEY_MESSAGE)
  })
})

describe('local account vault', () => {
  it('creates a local session, seals a v0.2 vault without an external signer, and unlocks it', async () => {
    const session = await createLocalSession('')
    expect(session.method).toBe('local')
    expect(session.secretHex).toHaveLength(64)
    expect(recoveryKeyFromSession(session)?.startsWith('nsec1')).toBe(true)

    const secrets = createVaultSecrets()
    const sealed = await sealVaultWithLocalKey(session, secrets, ['wss://relay.example'])
    expect(sealed.session.vaultUnlocked).toBe(true)
    expect(sealed.session.tradeSecretHex).toBe(secrets.tradeSecretHex)
    expect(sealed.session.arkSecretHex).toBe(secrets.arkSeedHex)
    expect(sealed.envelope.v).toBe(2)
    expect(sealed.envelope.lock).toBe('none')

    const restored = await restoreLocalSession(nsecFromSecret(session.secretHex!), '')
    expect(restored.pubkey).toBe(session.pubkey)
    expect(restored.method).toBe('local')
    expect(restored.arkSecretHex).toBe('')
    expect(restored.arkPubkey).toBe('')

    const cipher = await nip44EncryptWithSession(session, session.pubkey, 'vault-plain')
    await expect(nip44DecryptWithSession(session, session.pubkey, cipher)).resolves.toBe('vault-plain')
    const signed = await signEventWithSession(session, {
      kind: 1,
      created_at: 1,
      tags: [],
      content: 'local',
    })
    expect(signed.pubkey).toBe(session.pubkey)
  })

  it('unlocks a sealed identity record with the same local key', async () => {
    const session = await createLocalSession('')
    const secrets = createVaultSecrets()
    const sealed = await sealVaultWithLocalKey(session, secrets, ['wss://relay.example'])
    const { publishBfireIdentity } = await import('../src/nostr/identity')
    const published = vi.mocked(publishBfireIdentity).mock.calls.at(-1)?.[0]
    expect(published).toBeTruthy()
    const identity = parseBfireIdentityEvent(published!)
    expect(identity?.pubkey).toBe(session.pubkey)
    const plaintext = await decryptLocalVaultPlaintext(session, identity!)
    expect(plaintext).toContain('"v":2')
    const unlocked = await unlockVaultWithLocalKey(session, identity!)
    expect(unlocked.tradeSecretHex).toBe(secrets.tradeSecretHex)
    expect(unlocked.arkSecretHex).toBe(secrets.arkSeedHex)
    expect(sealed.session.tradePubkey).toBe(unlocked.tradePubkey)
  })

  it('restores a session from a valid nsec and rejects an invalid one', async () => {
    const secret = generateSecretKey()
    const nsec = nsecEncode(secret)
    const restored = await restoreLocalSession(nsec, 'jesse@strike.me')
    expect(restored.secretHex).toBe(bytesToHex(secret))
    expect(restored.lud16).toBe('jesse@strike.me')
    expect(restored.arkSecretHex).toBe('')
    await expect(restoreLocalSession(['ns', 'ec1', 'deadbeef'].join(''), '')).rejects.toThrow(INVALID_RECOVERY_KEY_MESSAGE)
  })
})
