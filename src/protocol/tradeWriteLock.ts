const chains = new Map<string, Promise<void>>()

/** Serialize local trade-event writes per trade so concurrent handlers cannot mint the same seq. */
export function withTradeWriteLock<T>(tradeId: string, fn: () => T | Promise<T>): Promise<T> {
  const previous = chains.get(tradeId) ?? Promise.resolve()
  let release: () => void = () => undefined
  const current = new Promise<void>((resolve) => {
    release = resolve
  })
  const queued = previous.then(() => current)
  chains.set(tradeId, queued)
  return previous.then(fn, fn).finally(() => {
    release()
    if (chains.get(tradeId) === queued) chains.delete(tradeId)
  })
}

/** Test helper: drop in-flight queues so Vitest cases start from a clean slate. */
export function resetTradeWriteLocksForTests(): void {
  chains.clear()
}
