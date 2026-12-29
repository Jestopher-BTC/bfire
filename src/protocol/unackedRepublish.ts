/** Delays between unacked republish attempts. The last delay repeats. */
export const UNACKED_REPUBLISH_DELAYS_MS = [30_000, 120_000, 600_000, 1_800_000] as const

export const UNACKED_REPUBLISH_CAP_MS = UNACKED_REPUBLISH_DELAYS_MS[UNACKED_REPUBLISH_DELAYS_MS.length - 1]

/** `step` is the number of scheduled republishes already done since the last new local message. */
export function unackedRepublishDelayMs(step: number): number {
  const index = Math.max(0, Math.min(Math.floor(step), UNACKED_REPUBLISH_DELAYS_MS.length - 1))
  return UNACKED_REPUBLISH_DELAYS_MS[index]!
}

export function nextUnackedRepublishAt(anchorAt: number, step: number): number {
  return anchorAt + unackedRepublishDelayMs(step)
}

/** Scheduled republish rounds that fit in `windowMs` after the initial send. */
export function scheduledUnackedRepublishes(windowMs: number): number {
  let elapsed = 0
  let step = 0
  let count = 0
  while (elapsed + unackedRepublishDelayMs(step) <= windowMs) {
    elapsed += unackedRepublishDelayMs(step)
    count += 1
    step += 1
  }
  return count
}

/**
 * #139 republished on a 12s loop, but the 15s send cooldown let a retry through
 * only on the next tick, so a stuck message went out about every 24s.
 */
export const PREVIOUS_REPUBLISH_PERIOD_MS = 24_000

/** Gift wraps created for one trade message: the peer and this device. */
export const WRAPS_PER_TRADE_MESSAGE = 2

export function stuckMessageEventMath(windowMs: number): {
  previousRepublishRounds: number
  previousNewEventIds: number
  scheduledRepublishRounds: number
  reusedEventIds: number
} {
  const previousRepublishRounds = Math.floor(windowMs / PREVIOUS_REPUBLISH_PERIOD_MS)
  return {
    previousRepublishRounds,
    previousNewEventIds: previousRepublishRounds * WRAPS_PER_TRADE_MESSAGE,
    scheduledRepublishRounds: scheduledUnackedRepublishes(windowMs),
    reusedEventIds: WRAPS_PER_TRADE_MESSAGE,
  }
}
