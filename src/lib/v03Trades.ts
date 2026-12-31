import { loadJson, saveJson, STORAGE_KEYS } from './storage'

/**
 * Testers turn this on. It is off by default.
 * Package 6 reuses the same switch for v0.3 offer screens.
 * The switch controls only new v0.3 writes. It never hides or stops an open trade.
 */
export function v03TradesEnabled(): boolean {
  return loadJson<boolean>(STORAGE_KEYS.v03Trades, false) === true
}

export function setV03TradesEnabled(on: boolean): void {
  saveJson(STORAGE_KEYS.v03Trades, on === true)
}
