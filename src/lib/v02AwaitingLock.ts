import { loadJson, STORAGE_KEYS } from './storage'
import { tradeAwaitingEscrowLock } from './tradeReservation'
import type { StoredTrade } from '../types'

/** Read the live trades now. A v0.3 lock or coin move must not use a cached copy. */
export function currentV02TradesAwaitingLock(): boolean {
  const trades = loadJson<StoredTrade[]>(STORAGE_KEYS.trades, [])
  return Array.isArray(trades) && trades.some((item) => tradeAwaitingEscrowLock(item))
}
