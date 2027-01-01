import { useSyncExternalStore } from 'react'
import { parseArkadeNetwork } from '../protocol/constants'
import { loadJson, saveJson, STORAGE_KEYS } from './storage'

const listeners = new Set<() => void>()
let queryRead = false

/** Read the Mutinynet link once. Mainnet ignores the query. A later read never turns the beta back on. */
export function readV03TradesQueryOnce(): void {
  if (queryRead) return
  queryRead = true
  if (typeof window === 'undefined') return
  const network = parseArkadeNetwork(typeof import.meta !== 'undefined' ? import.meta.env?.VITE_ARKADE_NETWORK : undefined)
  if (network !== 'mutinynet') return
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
  readV03TradesQueryOnce()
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

/** Same switch as Settings → For experts → v0.3 trades. Off by default. */
export function useV03Trades(): boolean {
  return useSyncExternalStore(subscribeV03Trades, v03TradesEnabled, () => false)
}

readV03TradesQueryOnce()

/** Tests reset the one-time query read. */
export function resetV03TradesQueryForTests(): void {
  queryRead = false
}
