const listeners = new Set<() => void>()
let epoch = 0

export function reputationCacheEpoch(): number {
  return epoch
}

export function subscribeReputationInvalidation(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function invalidateReputationSnapshots(_pubkeys?: string[]): void {
  epoch += 1
  for (const listener of listeners) listener()
}
