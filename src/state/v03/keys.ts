import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { getPublicKey } from 'nostr-tools/pure'
import { bytesToHex, hexToBytes, utf8 } from '../../lib/bytes'

/**
 * All v0.3 keys come from the wallet seed and a name. The stored record has only the name, so a record or a backup never
 * shows a key, and the seed alone brings the keys back.
 */
export class KeyRing {
  private readonly seed: Uint8Array
  constructor(seedHex: string) {
    if (!/^[0-9a-f]{64}$/.test(seedHex)) throw new Error('The wallet seed is not valid')
    this.seed = hexToBytes(seedHex)
  }
  /** HMAC-SHA256 gives an independent key for each name. The chance of an invalid key is below 2^-127. */
  secret(name: string): Uint8Array {
    return hmac(sha256, this.seed, utf8(`bfire/v0.3/${name}`))
  }
  secretHex = (name: string) => bytesToHex(this.secret(name))
  publicKey = (name: string) => getPublicKey(this.secret(name))
}

const random = () => bytesToHex(crypto.getRandomValues(new Uint8Array(16)))
export const newTradeKeyName = () => `trade/${random()}`
export const newContractKeyName = () => `contract/${random()}`
/** The `d` tag is public, so a restored device finds the key of each listing again. */
export const listingKeyName = (d: string) => `listing/${d}`
