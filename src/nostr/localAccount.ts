import { nip44DecryptWithSession, nip44EncryptWithSession, sessionUsesLocalKey, signEventWithSession } from './auth'
import {
  applyVaultToSession,
  buildBfireIdentityUnsignedEvent,
  parseEncryptedVaultPlaintext,
  publishBfireIdentity,
  tradePubkeyFromSecrets,
  type BfireIdentityRecord,
} from './identity'
import { nsecFromSecret } from './keys'
import { lockVaultSecrets, unlockVaultSecrets, vaultEnvelopeJson, type VaultEnvelopeV2, type VaultSecrets } from '../lib/vaultCrypto'
import type { Session } from '../types'

export function recoveryKeyFromSession(session: Session | null | undefined): string | null {
  if (!session?.secretHex) return null
  return nsecFromSecret(session.secretHex)
}

function requireLocalSession(session: Session): Session {
  if (!sessionUsesLocalKey(session) || !session.secretHex) {
    throw new Error('This account needs a local recovery key on this device.')
  }
  return session
}

export async function sealVaultWithLocalKey(
  session: Session,
  secrets: VaultSecrets,
  relays: string[],
  passphrase?: string,
): Promise<{ session: Session; envelope: VaultEnvelopeV2 }> {
  const local = requireLocalSession(session)
  const { currentVaultRecovery } = await import('../ark/recoveryStore')
  const recovery = currentVaultRecovery()
  const envelope = await lockVaultSecrets(
    recovery ? { ...secrets, recovery } : secrets,
    passphrase?.trim() ? { passphrase } : undefined,
  )
  const encryptedVault = await nip44EncryptWithSession(local, local.pubkey, vaultEnvelopeJson(envelope))
  const unsigned = buildBfireIdentityUnsignedEvent({
    tradePubkey: tradePubkeyFromSecrets(secrets),
    lock: envelope.lock,
    relays,
    encryptedVault,
  })
  const signed = await signEventWithSession(local, unsigned)
  try {
    await publishBfireIdentity(signed, relays)
  } catch {
    // Keep the local vault even if a relay is down during first setup.
  }
  return {
    session: applyVaultToSession(local, secrets, envelope.lock),
    envelope,
  }
}

export async function decryptLocalVaultPlaintext(session: Session, identity: BfireIdentityRecord): Promise<string> {
  const local = requireLocalSession(session)
  return nip44DecryptWithSession(local, local.pubkey, identity.content)
}

export async function unlockVaultWithLocalKey(
  session: Session,
  identity: BfireIdentityRecord,
  passphrase?: string,
): Promise<Session> {
  const plaintext = await decryptLocalVaultPlaintext(session, identity)
  const parsed = parseEncryptedVaultPlaintext(plaintext)
  const opened = await unlockVaultSecrets(parsed, passphrase)
  return applyVaultToSession(session, opened, parsed.lock)
}
