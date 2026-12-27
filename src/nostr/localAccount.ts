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
import type { Event as NostrEvent } from 'nostr-tools'
import type { Session } from '../types'

/** The recovery key opens the vault, but only the vault holds the wallet seed. */
export const VAULT_NOT_BACKED_UP_MESSAGE =
  'No relay saved your encrypted vault. Your recovery key cannot restore this wallet yet. Go to Settings and save the vault again before you add sats.'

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

/** Keep the local vault when relays are down, but report it: until one relay has it, the wallet seed has no backup. */
export async function publishVault(signed: NostrEvent, relays: string[]): Promise<boolean> {
  try {
    return (await publishBfireIdentity(signed, relays)).ok.length > 0
  } catch {
    return false
  }
}

export async function sealVaultWithLocalKey(
  session: Session,
  secrets: VaultSecrets,
  relays: string[],
  passphrase?: string,
): Promise<{ session: Session; envelope: VaultEnvelopeV2; published: boolean }> {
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
  const published = await publishVault(signed, relays)
  return {
    session: applyVaultToSession(local, secrets, envelope.lock),
    envelope,
    published,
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

const PASSPHRASE_SESSION_KEY = 'bfire:vaultPassphrase'

export function rememberVaultPassphrase(passphrase?: string): void {
  try {
    if (passphrase?.trim()) sessionStorage.setItem(PASSPHRASE_SESSION_KEY, passphrase)
    else sessionStorage.removeItem(PASSPHRASE_SESSION_KEY)
  } catch {
    // Private mode can block sessionStorage; continuous reseal then works only for unlocked lock-none vaults.
  }
}

export function recalledVaultPassphrase(): string | undefined {
  try {
    return sessionStorage.getItem(PASSPHRASE_SESSION_KEY) || undefined
  } catch {
    return undefined
  }
}

export async function persistPendingSwapsToVault(session: Session, relays: string[]): Promise<void> {
  if (!sessionUsesLocalKey(session) || !session.vaultUnlocked || !session.tradeSecretHex || !session.arkSecretHex) {
    return
  }
  if (session.vaultLock === 'passphrase' && !recalledVaultPassphrase()) return
  await sealVaultWithLocalKey(
    session,
    {
      tradeSecretHex: session.tradeSecretHex,
      arkSeedHex: session.arkSecretHex,
      createdAt: Math.floor(Date.now() / 1000),
    },
    relays,
    session.vaultLock === 'passphrase' ? recalledVaultPassphrase() : undefined,
  )
}
