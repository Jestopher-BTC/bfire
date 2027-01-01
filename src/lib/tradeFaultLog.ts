import { diagLog } from './diagLog'

const MINUTE_MS = 60_000

interface Seen {
  fault: string
  at: number
}

const lastFault = new Map<string, Seen>()
const lastAway = new Map<string, number>()

function errorParts(error: unknown): { error?: string; errorName?: string } {
  if (error instanceof Error) return { error: error.message, errorName: error.name }
  if (error === undefined) return {}
  return { error: String(error) }
}

function shouldLog(tradeId: string, fault: string, now: number): boolean {
  const previous = lastFault.get(tradeId)
  if (!previous) return true
  if (previous.fault !== fault) return true
  return now - previous.at >= MINUTE_MS
}

/** Structured warn when a trade fault is set. The same fault for the same trade logs at most once per change or per minute. */
export function logTradeFault(input: {
  tradeId: string
  fault: string
  call?: string
  error?: unknown
  now?: number
}): void {
  const now = input.now ?? Date.now()
  if (!shouldLog(input.tradeId, input.fault, now)) return
  lastFault.set(input.tradeId, { fault: input.fault, at: now })
  diagLog(
    'trade',
    'v03-fault',
    {
      tradeId: input.tradeId,
      fault: input.fault,
      ...(input.call ? { call: input.call } : {}),
      ...errorParts(input.error),
    },
    'warn',
  )
}

/** Log once when a trade fault goes away. */
export function logTradeFaultCleared(tradeId: string, previous: string | undefined, now = Date.now()): void {
  if (!previous) return
  lastFault.delete(tradeId)
  diagLog('trade', 'v03-fault-cleared', { tradeId, fault: previous }, 'warn')
  void now
}

/** Log once when the operator answers again after `operatorAway` was set. */
export function logOperatorAwayCleared(tradeId: string, awaySince: number | undefined, now = Date.now()): void {
  if (awaySince === undefined) return
  const previous = lastAway.get(tradeId)
  if (previous === awaySince) return
  lastAway.set(tradeId, awaySince)
  diagLog('trade', 'v03-operator-back', { tradeId, awaySince }, 'warn')
  void now
}

export function resetTradeFaultLogForTests(): void {
  lastFault.clear()
  lastAway.clear()
}
