import { loadJson, saveJson } from './storage'

const KEY = 'v03OpenTrades'
const listeners = new Set<() => void>()

function markerKey(user: string): string {
  return `${KEY}:${user}`
}

/** Cheap startup check. Does not open the v0.3 database. */
export function v03OpenTradesMarked(user: string): boolean {
  if (!user) return false
  return loadJson<number>(markerKey(user), 0) > 0
}

/** A restore in progress is open work, even when no trade record is open yet. */
export function v03OpenWorkCount(openTrades: number, restoring: boolean): number {
  return restoring ? Math.max(openTrades, 1) : openTrades
}

/** The desk writes this after it reads the store. */
export function setV03OpenTradeCount(user: string, count: number): void {
  if (!user) return
  saveJson(markerKey(user), Math.max(0, count))
  for (const listener of listeners) listener()
}

export function subscribeV03OpenTrades(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
