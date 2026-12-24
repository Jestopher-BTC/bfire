import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { npubEncode } from 'nostr-tools/nip19'
import { bytesToHex, hexToBytes } from '../lib/bytes'

export function randomSecretHex(): string {
  return bytesToHex(generateSecretKey())
}

export function pubkeyFromSecret(secretHex: string): string {
  return getPublicKey(hexToBytes(secretHex))
}

export function npubFromPubkey(pubkey: string): string {
  return npubEncode(pubkey)
}

export function randomId(prefix: string): string {
  return `${prefix}_${bytesToHex(crypto.getRandomValues(new Uint8Array(8)))}`
}
