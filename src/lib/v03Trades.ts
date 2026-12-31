import { loadJson, saveJson, STORAGE_KEYS } from './storage'

const listeners = new Set<() => void>()

function applyQuery(): void {
  if (typeof window === 'undefined') return
  const value = new URLSearchParams(window.location.search).get('v03Trades')
  if (value === '1' || value === 'true') saveJson(STORAGE_KEYS.v03Trades, true)
  if (value === '0' || value === 'false') saveJson(STORAGE_KEYS.v03Trades, false)
}

/**
 * Testers turn this on. It is off by default.
 * Package 6 reuses the same switch for v0.3 offer screens.
 * The switch controls only new v0.3 writes. It never hides or stops an open trade.
 */
export function v03TradesEnabled(): boolean {
  applyQuery()
  return loadJson<boolean>(STORAGE_KEYS.v03Trades, false) === true
}

export function setV03TradesEnabled(on: boolean): void {
  saveJson(STORAGE_KEYS.v03Trades, on === true)
  for (const listener of listeners) listener()
}

export function subscribeV03Trades(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
