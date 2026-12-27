import type { StoredTrade } from '../types'

/**
 * One escrow-funding run per trade at a time. The funding effect re-fires on every trade
 * update, and during deposit locking updates arrive in bursts. Overlapping runs signed and
 * submitted the same funding transaction concurrently; the losing run then saw its coins
 * already spent and surfaced a red error even though the lock was succeeding.
 * A call that arrives while a run is active schedules exactly one follow-up pass afterwards.
 */
const liveEscrowRuns = new Map<string, { promise: Promise<StoredTrade>; rerun: boolean }>()

export function resetLiveEscrowRunsForTests(): void {
  liveEscrowRuns.clear()
}

export function runLiveEscrowExclusively(
  tradeId: string,
  run: () => Promise<StoredTrade>,
  latest: () => StoredTrade,
): Promise<StoredTrade> {
  const active = liveEscrowRuns.get(tradeId)
  if (active) {
    active.rerun = true
    return active.promise
  }
  const entry = { promise: Promise.resolve(latest()), rerun: false }
  entry.promise = (async () => {
    try {
      let result: StoredTrade
      let failure: unknown
      let failed = false
      try {
        result = await run()
      } catch (error) {
        failed = true
        failure = error
        result = latest()
      }
      while (entry.rerun) {
        entry.rerun = false
        try {
          result = await run()
          failed = false
        } catch (error) {
          failed = true
          failure = error
        }
      }
      if (failed) throw failure
      return result
    } finally {
      liveEscrowRuns.delete(tradeId)
    }
  })()
  liveEscrowRuns.set(tradeId, entry)
  return entry.promise
}
