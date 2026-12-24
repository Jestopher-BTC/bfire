import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { decode, nsecEncode, npubEncode } from 'nostr-tools/nip19'
import { bytesToHex, hexToBytes } from '../lib/bytes'

export const INVALID_RECOVERY_KEY_MESSAGE = 'That recovery key is not valid. Paste a key that starts with nsec1.'

export function randomSecretHex(): string {
  return bytesToHex(generateSecretKey())
}

export function pubkeyFromSecret(secretHex: string): string {
  return getPublicKey(hexToBytes(secretHex))
}

export function npubFromPubkey(pubkey: string): string {
  return npubEncode(pubkey)
}

export function nsecFromSecret(secretHex: string): string {
  return nsecEncode(hexToBytes(secretHex))
}

export function secretHexFromNsec(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) throw new Error(INVALID_RECOVERY_KEY_MESSAGE)
  try {
    const decoded = decode(trimmed)
    if (decoded.type !== 'nsec') throw new Error(INVALID_RECOVERY_KEY_MESSAGE)
    const data = decoded.data
    if (!(data instanceof Uint8Array) || data.length !== 32) throw new Error(INVALID_RECOVERY_KEY_MESSAGE)
    return bytesToHex(data)
  } catch (error) {
    if (error instanceof Error && error.message === INVALID_RECOVERY_KEY_MESSAGE) throw error
    throw new Error(INVALID_RECOVERY_KEY_MESSAGE)
  }
}

export function randomId(prefix: string): string {
  return `${prefix}_${bytesToHex(crypto.getRandomValues(new Uint8Array(8)))}`
}
