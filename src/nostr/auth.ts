import { BunkerSigner, parseBunkerInput } from 'nostr-tools/nip46'
import { SimplePool } from 'nostr-tools/pool'
import type { EventTemplate } from 'nostr-tools'
import { hexToBytes } from '../lib/bytes'
import { DEFAULT_RELAYS } from '../protocol/constants'
import type { Session } from '../types'
import { npubFromPubkey, pubkeyFromSecret, randomSecretHex } from './keys'

declare global {
  interface Window {
    nostr?: {
      getPublicKey(): Promise<string>
      signEvent(event: EventTemplate): Promise<unknown>
      nip44?: {
        encrypt(pubkey: string, plaintext: string): Promise<string>
        decrypt(pubkey: string, ciphertext: string): Promise<string>
      }
    }
  }
}

export async function createEphemeralSession(lud16: string): Promise<Session> {
  const secretHex = randomSecretHex()
  const arkSecretHex = randomSecretHex()
  const pubkey = pubkeyFromSecret(secretHex)
  return {
    method: 'ephemeral',
    pubkey,
    npub: npubFromPubkey(pubkey),
    secretHex,
    lud16,
    arkSecretHex,
    arkPubkey: pubkeyFromSecret(arkSecretHex),
  }
}

export async function connectNip07(lud16: string, existingArk?: string): Promise<Session> {
  if (!window.nostr) throw new Error('No NIP-07 extension found')
  const pubkey = await window.nostr.getPublicKey()
  const arkSecretHex = existingArk ?? randomSecretHex()
  return {
    method: 'nip07',
    pubkey,
    npub: npubFromPubkey(pubkey),
    lud16,
    arkSecretHex,
    arkPubkey: pubkeyFromSecret(arkSecretHex),
  }
}

export async function connectNip46(bunkerUri: string, lud16: string): Promise<Session> {
  const pointer = await parseBunkerInput(bunkerUri)
  if (!pointer) throw new Error('Invalid bunker URI')
  const localSecret = hexToBytes(randomSecretHex())
  const pool = new SimplePool()
  const bunker = BunkerSigner.fromBunker(localSecret, pointer, { pool })
  await bunker.connect()
  const pubkey = await bunker.getPublicKey()
  await bunker.close()
  pool.close(DEFAULT_RELAYS)
  const arkSecretHex = randomSecretHex()
  return {
    method: 'nip46',
    pubkey,
    npub: npubFromPubkey(pubkey),
    lud16,
    arkSecretHex,
    arkPubkey: pubkeyFromSecret(arkSecretHex),
    bunkerUri,
  }
}
