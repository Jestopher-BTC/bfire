import { SingleKey, toXOnly } from '@arkade-os/sdk'
import { decrypt, encrypt, getConversationKey } from 'nostr-tools/nip44'
import { bytesToHex, hexToBytes, utf8 } from '../lib/bytes'
import { randomSecretHex } from '../nostr/keys'

export interface TradeArkKeypair {
  tradeId: string
  secretHex: string
  pubkey: string
  source: 'random' | 'derived'
}

export interface TradeArkBackupPlain {
  bf: '0.2'
  type: 'trade.ark.backup'
  tradeId: string
  secretHex: string
  pubkey: string
  createdAt: number
}

const TRADE_KEY_LABEL = 'bfire-ark-trade-v1'

async function hmacSha256(secret: Uint8Array, message: string): Promise<Uint8Array> {
  const keyBytes = new Uint8Array(secret.byteLength)
  keyBytes.set(secret)
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const messageBytes = utf8(message)
  const messageCopy = new Uint8Array(messageBytes.byteLength)
  messageCopy.set(messageBytes)
  const mac = await crypto.subtle.sign('HMAC', key, messageCopy)
  return new Uint8Array(mac)
}

function isValidSecret(bytes: Uint8Array): boolean {
  if (bytes.length !== 32) return false
  return bytes.some((byte) => byte !== 0)
}

export async function pubkeyFromArkSecret(secretHex: string): Promise<string> {
  const identity = SingleKey.fromHex(secretHex)
  return bytesToHex(await identity.xOnlyPublicKey())
}

export async function randomTradeArkKeypair(tradeId: string): Promise<TradeArkKeypair> {
  const secretHex = randomSecretHex()
  return {
    tradeId,
    secretHex,
    pubkey: await pubkeyFromArkSecret(secretHex),
    source: 'random',
  }
}

/**
 * Derive a per-trade Arkade key from the user's Nostr session secret.
 * Refreshing the browser or restoring the session recovers the same key.
 */
export async function deriveTradeArkKeypair(input: {
  tradeId: string
  nostrSecretHex: string
}): Promise<TradeArkKeypair> {
  const secret = hexToBytes(input.nostrSecretHex)
  for (let counter = 0; counter < 8; counter++) {
    const candidate = await hmacSha256(secret, `${TRADE_KEY_LABEL}:${input.tradeId}:${counter}`)
    if (!isValidSecret(candidate)) continue
    try {
      const secretHex = bytesToHex(candidate)
      return {
        tradeId: input.tradeId,
        secretHex,
        pubkey: await pubkeyFromArkSecret(secretHex),
        source: 'derived',
      }
    } catch {
      // HMAC output was outside the secp256k1 scalar range; try the next counter.
    }
  }
  throw new Error('Could not derive a valid Arkade trade key')
}

export function identityFromSecret(secretHex: string): SingleKey {
  return SingleKey.fromHex(secretHex)
}

export function xonlyFromPubkey(pubkey: string): Uint8Array {
  const clean = pubkey.toLowerCase().replace(/^0x/, '')
  const bytes = hexToBytes(clean.length === 66 ? clean.slice(2) : clean)
  return toXOnly(bytes, 'Arkade pubkey')
}

export function createTradeArkBackup(input: {
  keypair: TradeArkKeypair
  nostrSecretHex: string
  nostrPubkey: string
}): { ciphertext: string; createdAt: number } {
  const secret = hexToBytes(input.nostrSecretHex)
  const conversation = getConversationKey(secret, input.nostrPubkey)
  const createdAt = Math.floor(Date.now() / 1000)
  const plain: TradeArkBackupPlain = {
    bf: '0.2',
    type: 'trade.ark.backup',
    tradeId: input.keypair.tradeId,
    secretHex: input.keypair.secretHex,
    pubkey: input.keypair.pubkey,
    createdAt,
  }
  return {
    ciphertext: encrypt(JSON.stringify(plain), conversation),
    createdAt,
  }
}

export function restoreTradeArkBackup(input: {
  ciphertext: string
  nostrSecretHex: string
  nostrPubkey: string
}): TradeArkBackupPlain {
  const secret = hexToBytes(input.nostrSecretHex)
  const conversation = getConversationKey(secret, input.nostrPubkey)
  const plain = JSON.parse(decrypt(input.ciphertext, conversation)) as TradeArkBackupPlain
  if (plain.bf !== '0.2' || plain.type !== 'trade.ark.backup') {
    throw new Error('Not a BFire trade Arkade backup')
  }
  if (!plain.tradeId || !plain.secretHex || !plain.pubkey) {
    throw new Error('Trade Arkade backup is missing required fields')
  }
  return plain
}
