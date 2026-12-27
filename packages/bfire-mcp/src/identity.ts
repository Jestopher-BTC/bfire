import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { decode, npubEncode } from 'nostr-tools/nip19'
import { bytesToHex, hexToBytes } from '../../../src/lib/bytes'
import { persistIdentity, loadState, type StoredIdentity } from './store'

export interface AgentIdentity {
  secretHex: string
  pubkey: string
  npub: string
  tradeSecretHex: string
  tradePubkey: string
}

function tradeKeysFromStored(stored: StoredIdentity | null): { tradeSecretHex: string; tradePubkey: string } {
  if (stored?.tradeSecretHex && stored.tradePubkey) {
    const tradePubkey = getPublicKey(hexToBytes(stored.tradeSecretHex))
    if (tradePubkey !== stored.tradePubkey) {
      throw new Error('state.json identity.tradePubkey does not match identity.tradeSecretHex.')
    }
    return { tradeSecretHex: stored.tradeSecretHex, tradePubkey }
  }
  const tradeSecretHex = bytesToHex(generateSecretKey())
  return { tradeSecretHex, tradePubkey: getPublicKey(hexToBytes(tradeSecretHex)) }
}

function identityFromSecret(secretHex: string, trade: { tradeSecretHex: string; tradePubkey: string }): AgentIdentity {
  const pubkey = getPublicKey(hexToBytes(secretHex))
  return { secretHex, pubkey, npub: npubEncode(pubkey), ...trade }
}

function persistAgentIdentity(identity: AgentIdentity, createdAt: number, env: NodeJS.ProcessEnv): void {
  const record: StoredIdentity = {
    secretHex: identity.secretHex,
    pubkey: identity.pubkey,
    createdAt,
    tradeSecretHex: identity.tradeSecretHex,
    tradePubkey: identity.tradePubkey,
  }
  persistIdentity(record, env)
}

export function secretHexFromNsec(value: string): string {
  const decoded = decode(value.trim())
  if (decoded.type !== 'nsec' || !(decoded.data instanceof Uint8Array) || decoded.data.length !== 32) {
    throw new Error('BFIRE_MCP_NOSTR_NSEC must be a valid nsec1 recovery key.')
  }
  return bytesToHex(decoded.data)
}

export function loadOrCreateIdentity(env: NodeJS.ProcessEnv = process.env): AgentIdentity {
  const stored = loadState(env).identity
  const trade = tradeKeysFromStored(stored)
  const fromEnv = env.BFIRE_MCP_NOSTR_NSEC?.trim()
  if (fromEnv) {
    const identity = identityFromSecret(secretHexFromNsec(fromEnv), trade)
    persistAgentIdentity(identity, stored?.createdAt ?? Math.floor(Date.now() / 1000), env)
    return identity
  }
  if (stored?.secretHex && stored.pubkey) {
    const identity = identityFromSecret(stored.secretHex, trade)
    if (identity.pubkey !== stored.pubkey) {
      throw new Error('state.json identity.pubkey does not match identity.secretHex.')
    }
    if (!stored.tradeSecretHex || !stored.tradePubkey) persistAgentIdentity(identity, stored.createdAt, env)
    return identity
  }
  const secretHex = bytesToHex(generateSecretKey())
  const identity = identityFromSecret(secretHex, trade)
  persistAgentIdentity(identity, Math.floor(Date.now() / 1000), env)
  return identity
}

export function publicIdentity(identity: AgentIdentity) {
  return { pubkey: identity.pubkey, npub: identity.npub, tradePubkey: identity.tradePubkey }
}
