import type { Event as NostrEvent, EventTemplate } from 'nostr-tools'
import { verifyEvent } from 'nostr-tools/pure'
import {
  parseVaultEnvelope,
  unlockVaultSecrets,
  type VaultEnvelopeV2,
  type VaultLock,
  type VaultSecrets,
} from '../lib/vaultCrypto'
import { DEFAULT_RELAYS, IDENTITY_D, IDENTITY_KIND } from '../protocol/constants'
import { activeRelays } from './relayList'
import { publishEvent, queryEvents, type RelayClient } from './relays'
import { pubkeyFromSecret, randomSecretHex } from './keys'
import { applyVaultRecovery } from '../ark/recoveryStore'
import type { Session, VaultLock as SessionVaultLock } from '../types'

export const IDENTITY_ALT = 'BFire identity: trade key binding + encrypted vault'
export const TRADE_KEY_VERSION = 'v1'

export interface BfireIdentityRecord {
  event: NostrEvent
  pubkey: string
  tradePubkey: string
  lock: VaultLock
  relays: string[]
  content: string
  createdAt: number
}

export interface RotateTradeKeyResult {
  secrets: VaultSecrets
  tradePubkey: string
  previousTradePubkey: string
}

function tagValues(event: NostrEvent, name: string): string[] {
  return event.tags.filter((tag) => tag[0] === name && typeof tag[1] === 'string' && tag[1]).map((tag) => tag[1])
}

function firstTag(event: NostrEvent, name: string): string {
  return tagValues(event, name)[0] ?? ''
}

export function parseBfireIdentityEvent(event: NostrEvent): BfireIdentityRecord | null {
  if (!event || event.kind !== IDENTITY_KIND) return null
  if (!verifyEvent(event)) return null
  if (firstTag(event, 'd') !== IDENTITY_D) return null
  const tp = event.tags.find((tag) => tag[0] === 'tp')
  const tradePubkey = tp?.[1] ?? ''
  if (!/^[0-9a-f]{64}$/i.test(tradePubkey)) return null
  if (tp?.[2] && tp[2] !== TRADE_KEY_VERSION) return null
  const lockTag = firstTag(event, 'lock')
  const lock: VaultLock = lockTag === 'passphrase' ? 'passphrase' : 'none'
  if (lockTag && lockTag !== 'none' && lockTag !== 'passphrase') return null
  if (!event.content) return null
  return {
    event,
    pubkey: event.pubkey,
    tradePubkey: tradePubkey.toLowerCase(),
    lock,
    relays: tagValues(event, 'relay'),
    content: event.content,
    createdAt: event.created_at,
  }
}

export function latestBfireIdentity(events: NostrEvent[], pubkey: string): BfireIdentityRecord | null {
  let best: BfireIdentityRecord | null = null
  for (const event of events) {
    if (event.pubkey !== pubkey) continue
    const parsed = parseBfireIdentityEvent(event)
    if (!parsed) continue
    if (!best || parsed.createdAt > best.createdAt) best = parsed
  }
  return best
}

export async function fetchBfireIdentity(
  pubkey: string,
  relays: string[] = DEFAULT_RELAYS,
  client?: RelayClient,
): Promise<BfireIdentityRecord | null> {
  const targets = activeRelays(relays)
  const filter = { kinds: [IDENTITY_KIND], authors: [pubkey], '#d': [IDENTITY_D], limit: 8 }
  const events = client
    ? await queryEvents(filter, 5000, targets, client)
    : await queryEvents(filter, 5000, targets)
  return latestBfireIdentity(events, pubkey)
}

export function buildBfireIdentityUnsignedEvent(input: {
  tradePubkey: string
  lock: VaultLock
  relays: string[]
  encryptedVault: string
  createdAt?: number
}): EventTemplate {
  const relays = activeRelays(input.relays)
  return {
    kind: IDENTITY_KIND,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
    tags: [
      ['d', IDENTITY_D],
      ['tp', input.tradePubkey.toLowerCase(), TRADE_KEY_VERSION],
      ['lock', input.lock],
      ...relays.map((relay) => ['relay', relay]),
      ['alt', IDENTITY_ALT],
    ],
    content: input.encryptedVault,
  }
}

export async function publishBfireIdentity(
  signedEvent: NostrEvent,
  relays: string[] = DEFAULT_RELAYS,
  client?: RelayClient,
) {
  const parsed = parseBfireIdentityEvent(signedEvent)
  if (!parsed) throw new Error('That identity record is not a valid BFire vault event.')
  const targets = activeRelays(parsed.relays.length ? parsed.relays : relays)
  return client ? publishEvent(signedEvent, targets, client) : publishEvent(signedEvent, targets)
}

export function createVaultSecrets(now = Math.floor(Date.now() / 1000)): VaultSecrets {
  return {
    tradeSecretHex: randomSecretHex(),
    arkSeedHex: randomSecretHex(),
    createdAt: now,
  }
}

export function tradePubkeyFromSecrets(secrets: VaultSecrets): string {
  return pubkeyFromSecret(secrets.tradeSecretHex)
}

export function rotateTradeKey(current: VaultSecrets, now = Math.floor(Date.now() / 1000)): RotateTradeKeyResult {
  const previousTradePubkey = pubkeyFromSecret(current.tradeSecretHex)
  const tradeSecretHex = randomSecretHex()
  return {
    previousTradePubkey,
    tradePubkey: pubkeyFromSecret(tradeSecretHex),
    secrets: {
      tradeSecretHex,
      arkSeedHex: current.arkSeedHex,
      createdAt: now,
      rotatedFrom: previousTradePubkey,
      ...(current.recovery ? { recovery: current.recovery } : {}),
    },
  }
}

export function parseEncryptedVaultPlaintext(plaintext: string): VaultEnvelopeV2 {
  return parseVaultEnvelope(JSON.parse(plaintext) as unknown)
}

export function vaultRelaysFromIdentity(record: BfireIdentityRecord, fallback: string[] = DEFAULT_RELAYS): string[] {
  return activeRelays(record.relays.length ? record.relays : fallback)
}

export function applyVaultToSession(session: Session, secrets: VaultSecrets, lock: SessionVaultLock): Session {
  if (secrets.recovery) applyVaultRecovery(secrets.recovery)
  return {
    ...session,
    tradeSecretHex: secrets.tradeSecretHex,
    tradePubkey: pubkeyFromSecret(secrets.tradeSecretHex),
    arkSecretHex: secrets.arkSeedHex,
    arkPubkey: pubkeyFromSecret(secrets.arkSeedHex),
    vaultLock: lock,
    vaultUnlocked: true,
  }
}

export async function deriveSharedVaultKeys(envelope: VaultEnvelopeV2, passphrase?: string) {
  const secrets = await unlockVaultSecrets(envelope, passphrase)
  return {
    secrets,
    tradePubkey: pubkeyFromSecret(secrets.tradeSecretHex),
    arkSeedHex: secrets.arkSeedHex,
    arkPubkey: pubkeyFromSecret(secrets.arkSeedHex),
  }
}
