import { bytesToHex, hexToBytes, utf8 } from '../../lib/bytes'
import { isObject } from '../../protocol/v03/canonical'
import type { KeyRing } from './keys'
import type { ListingRecord, TradeRecord } from './record'
import type { TradeStore } from './store'

const LABEL = 'bfire-v03-backup/1'

const cipherKey = (keys: KeyRing, use: KeyUsage) =>
  crypto.subtle.importKey('raw', keys.secret('backup') as Uint8Array<ArrayBuffer>, 'AES-GCM', false, [use])

/**
 * All trades as text, encrypted with a key from the wallet seed. The copies on the relays also bring a trade back.
 * A backup still helps if those relays no longer have the copies. Make a new backup after each lock and each change
 * of the terms.
 */
export async function exportBackup(store: TradeStore, keys: KeyRing): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const text = JSON.stringify({ trades: await store.trades(), listings: await store.listings() })
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(LABEL) as Uint8Array<ArrayBuffer> }, await cipherKey(keys, 'encrypt'), utf8(text) as Uint8Array<ArrayBuffer>)
  return JSON.stringify({ type: LABEL, iv: bytesToHex(iv), data: bytesToHex(new Uint8Array(data)) })
}

export async function openBackup(text: string, keys: KeyRing): Promise<{ trades: TradeRecord[]; listings: ListingRecord[] }> {
  let file: unknown
  try {
    file = JSON.parse(text)
  } catch {
    throw new Error('This file is not a BFire backup')
  }
  if (!isObject(file) || file.type !== LABEL || typeof file.iv !== 'string' || typeof file.data !== 'string') throw new Error('This file is not a BFire backup')
  let plain: ArrayBuffer
  try {
    plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: hexToBytes(file.iv) as Uint8Array<ArrayBuffer>, additionalData: utf8(LABEL) as Uint8Array<ArrayBuffer> },
      await cipherKey(keys, 'decrypt'), hexToBytes(file.data) as Uint8Array<ArrayBuffer>,
    )
  } catch {
    throw new Error('This backup is damaged, or it belongs to a different wallet')
  }
  return JSON.parse(new TextDecoder().decode(plain)) as { trades: TradeRecord[]; listings: ListingRecord[] }
}
