import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { decode, npubEncode } from 'nostr-tools/nip19'
import { bytesToHex, hexToBytes } from '../../../src/lib/bytes'
import { persistIdentity, loadState, type StoredIdentity } from './store'

export interface AgentIdentity {
  secretHex: string
  pubkey: string
  npub: string
}

function identityFromSecret(secretHex: string): AgentIdentity {
  const pubkey = getPublicKey(hexToBytes(secretHex))
  return { secretHex, pubkey, npub: npubEncode(pubkey) }
}

export function secretHexFromNsec(value: string): string {
  const decoded = decode(value.trim())
  if (decoded.type !== 'nsec' || !(decoded.data instanceof Uint8Array) || decoded.data.length !== 32) {
    throw new Error('BFIRE_MCP_NOSTR_NSEC must be a valid nsec1 recovery key.')
  }
  return bytesToHex(decoded.data)
}

export function loadOrCreateIdentity(env: NodeJS.ProcessEnv = process.env): AgentIdentity {
  const fromEnv = env.BFIRE_MCP_NOSTR_NSEC?.trim()
  if (fromEnv) {
    const identity = identityFromSecret(secretHexFromNsec(fromEnv))
    persistIdentity({ secretHex: identity.secretHex, pubkey: identity.pubkey, createdAt: Math.floor(Date.now() / 1000) }, env)
    return identity
  }
  const stored = loadState(env).identity
  if (stored?.secretHex && stored.pubkey) return identityFromSecret(stored.secretHex)
  const secretHex = bytesToHex(generateSecretKey())
  const identity = identityFromSecret(secretHex)
  const record: StoredIdentity = {
    secretHex: identity.secretHex,
    pubkey: identity.pubkey,
    createdAt: Math.floor(Date.now() / 1000),
  }
  persistIdentity(record, env)
  return identity
}

export function publicIdentity(identity: AgentIdentity) {
  return { pubkey: identity.pubkey, npub: identity.npub }
}
