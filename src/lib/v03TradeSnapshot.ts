import type { TradeSummary } from '../state/v03/desk'

let trades: TradeSummary[] = []
const listeners = new Set<() => void>()

/** Last v0.3 trade list the desk published. Shell reads this without loading the desk. */
export function setV03TradeSnapshot(next: TradeSummary[]): void {
  trades = next
  for (const listener of listeners) listener()
}

export function getV03TradeSnapshot(): TradeSummary[] {
  return trades
}

export function subscribeV03TradeSnapshot(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
