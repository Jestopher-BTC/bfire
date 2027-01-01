import { loadJson, saveJson } from './storage'

const KEY = 'v03FeeWallet'
const listeners = new Set<() => void>()

function markerKey(user: string): string {
  return `${KEY}:${user}`
}

/** Cheap startup check. Does not open the v0.3 database. */
export function v03FeeWalletMarked(user: string): boolean {
  if (!user) return false
  return loadJson<number>(markerKey(user), 0) > 0
}

/** The desk writes this after it reads the fee wallet. Only a device that already loaded v0.3 can set it. */
export function setV03FeeWalletMarked(user: string, hasCoins: boolean): void {
  if (!user) return
  saveJson(markerKey(user), hasCoins ? 1 : 0)
  for (const listener of listeners) listener()
}

export function subscribeV03FeeWallet(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
