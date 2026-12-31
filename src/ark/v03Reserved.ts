import { reservedCoins } from '../state/v03/record'
import { BrowserStore } from '../state/v03/store'
import { loadJson, saveJson, STORAGE_KEYS } from '../lib/storage'
import { v03OpenTradesMarked } from '../lib/v03OpenTrades'
import { v03TradesEnabled } from '../lib/v03Trades'
import type { Session } from '../types'

const DISK_KEY = 'v03ReservedCoins'

/** Coins that a v0.3 lock still needs. The last list stays until the store is read. */
let reserved = new Set<string>()
let ready = false
let deskLoaded = false
const deskListeners = new Set<() => void>()

export function reservedV03Coins(): ReadonlySet<string> {
  return reserved
}

export function setReservedV03Coins(keys: Iterable<string>): void {
  reserved = new Set(keys)
  saveJson(DISK_KEY, [...reserved])
  ready = true
}

export function clearReservedV03Coins(): void {
  reserved = new Set()
  saveJson(DISK_KEY, [])
  ready = true
}

export function setV03DeskLoaded(on: boolean): void {
  if (deskLoaded === on) return
  deskLoaded = on
  for (const listener of deskListeners) listener()
}

export function v03DeskLoaded(): boolean {
  return deskLoaded
}

export function subscribeV03DeskLoaded(listener: () => void): () => void {
  deskListeners.add(listener)
  return () => void deskListeners.delete(listener)
}

function restoreLastList(): void {
  const saved = loadJson<unknown>(DISK_KEY, [])
  if (Array.isArray(saved)) reserved = new Set(saved.filter((item): item is string => typeof item === 'string'))
}

/** Keep the last list, then read the store before the first payment. */
export async function ensureReservedCoinsReady(): Promise<void> {
  if (ready) return
  restoreLastList()
  const session = loadJson<Session | null>(STORAGE_KEYS.session, null)
  const user = session?.pubkey ?? ''
  if (!user || (!v03OpenTradesMarked(user) && !v03TradesEnabled())) {
    ready = true
    return
  }
  try {
    const store = new BrowserStore(user)
    setReservedV03Coins(reservedCoins(await store.trades()))
  } catch {
    // Keep the last list if the store cannot be read yet.
    ready = true
  }
}

/** Same array when nothing is reserved, so every spend path stays byte-for-byte the same. */
export function coinsFreeForWallet<T extends { txid: string; vout: number }>(vtxos: T[]): T[] {
  if (reserved.size === 0) return vtxos
  return vtxos.filter((vtxo) => !reserved.has(`${vtxo.txid}:${vtxo.vout}`))
}

restoreLastList()

export function resetReservedV03ForTests(): void {
  reserved = new Set()
  ready = false
  deskLoaded = false
}

/** Drop the in-memory list so the next payment must use the last saved list. */
export function dropReservedMemoryForTests(): void {
  reserved = new Set()
  ready = false
}
