import { ARKADE_DUST_SATS } from '../protocol/constants'
import {
  DEFAULT_LIGHTNING_SOLVER_LIMITS,
  solverFeeSats,
  swapOutWalletCost,
  type LightningSolverLimits,
} from './solverLimits'

export type PayoutChunkStatus = 'pending' | 'submitted' | 'settled' | 'failed'

export interface PayoutChunk {
  id: string
  receiveSats: number
  walletCostSats: number
  status: PayoutChunkStatus
  swapId?: string
  error?: string
  /** Unix seconds when this chunk was submitted to the solver. */
  submittedAt?: number
}

export interface PayoutPlan {
  chunks: PayoutChunk[]
  receiveSats: number
  walletCostSats: number
  leftoverSats: number
  drain: boolean
}

export interface DrainSize {
  receiveSats: number
  walletCostSats: number
  leftoverSats: number
  exact: boolean
}

function wholeSats(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0
}

function dustSafe(leftover: number, dustSats: number): boolean {
  return leftover === 0 || leftover >= dustSats
}

function maxReceiveForBudget(budgetSats: number, limits: LightningSolverLimits): number {
  let low = 0
  let high = Math.min(limits.maxSats, budgetSats)
  while (low < high) {
    const mid = Math.ceil((low + high + 1) / 2)
    if (swapOutWalletCost(mid, limits.feeBps) <= budgetSats) low = mid
    else high = mid - 1
  }
  return low
}

/**
 * Size a Lightning receive amount so the wallet spends `receive + fee`.
 * Full drains prefer leftover 0. Any leftover must be 0 or at least the dust floor.
 */
export interface LivePayQuote {
  receiveSats: number
  feeSats: number
  walletCostSats: number
}

export type LivePayQuoteFn = (receiveSats: number) => Promise<LivePayQuote> | LivePayQuote

function drainFromCost(receiveSats: number, walletCostSats: number, balanceSats: number): DrainSize {
  const leftoverSats = balanceSats - walletCostSats
  return {
    receiveSats,
    walletCostSats,
    leftoverSats,
    exact: leftoverSats === 0,
  }
}

export function sizeExactDrain(input: {
  balanceSats: number
  limits?: LightningSolverLimits
  dustSats?: number
  quotedFeeSats?: number
}): DrainSize {
  const limits = input.limits ?? DEFAULT_LIGHTNING_SOLVER_LIMITS
  const dustSats = wholeSats(input.dustSats ?? ARKADE_DUST_SATS) || ARKADE_DUST_SATS
  const balanceSats = wholeSats(input.balanceSats)
  if (typeof input.quotedFeeSats === 'number' && Number.isInteger(input.quotedFeeSats) && input.quotedFeeSats >= 0) {
    const receiveSats = balanceSats - input.quotedFeeSats
    if (receiveSats >= limits.minSats && receiveSats <= limits.maxSats) {
      return drainFromCost(receiveSats, receiveSats + input.quotedFeeSats, balanceSats)
    }
  }
  let receiveSats = maxReceiveForBudget(balanceSats, limits)
  while (receiveSats >= limits.minSats) {
    const walletCostSats = swapOutWalletCost(receiveSats, limits.feeBps)
    const leftoverSats = balanceSats - walletCostSats
    if (walletCostSats <= balanceSats && dustSafe(leftoverSats, dustSats)) {
      return drainFromCost(receiveSats, walletCostSats, balanceSats)
    }
    receiveSats -= 1
  }
  return { receiveSats: 0, walletCostSats: 0, leftoverSats: balanceSats, exact: false }
}

export function sizePartialPayout(input: {
  balanceSats: number
  requestedReceiveSats: number
  limits?: LightningSolverLimits
  dustSats?: number
  quotedFeeSats?: number
  quotedCostSats?: number
}): DrainSize {
  const limits = input.limits ?? DEFAULT_LIGHTNING_SOLVER_LIMITS
  const dustSats = wholeSats(input.dustSats ?? ARKADE_DUST_SATS) || ARKADE_DUST_SATS
  const balanceSats = wholeSats(input.balanceSats)
  let receiveSats = Math.min(wholeSats(input.requestedReceiveSats), limits.maxSats)
  if (receiveSats < limits.minSats) {
    return { receiveSats: 0, walletCostSats: 0, leftoverSats: balanceSats, exact: false }
  }
  if (
    receiveSats === wholeSats(input.requestedReceiveSats) &&
    (typeof input.quotedCostSats === 'number' || typeof input.quotedFeeSats === 'number')
  ) {
    const walletCostSats =
      typeof input.quotedCostSats === 'number'
        ? wholeSats(input.quotedCostSats)
        : receiveSats + wholeSats(input.quotedFeeSats ?? 0)
    const leftoverSats = balanceSats - walletCostSats
    if (walletCostSats <= balanceSats && dustSafe(leftoverSats, dustSats)) {
      return drainFromCost(receiveSats, walletCostSats, balanceSats)
    }
  }
  while (receiveSats >= limits.minSats) {
    const walletCostSats =
      receiveSats === wholeSats(input.requestedReceiveSats) && typeof input.quotedCostSats === 'number'
        ? wholeSats(input.quotedCostSats)
        : receiveSats === wholeSats(input.requestedReceiveSats) && typeof input.quotedFeeSats === 'number'
          ? receiveSats + wholeSats(input.quotedFeeSats)
          : swapOutWalletCost(receiveSats, limits.feeBps)
    const leftoverSats = balanceSats - walletCostSats
    if (walletCostSats <= balanceSats && dustSafe(leftoverSats, dustSats)) {
      return drainFromCost(receiveSats, walletCostSats, balanceSats)
    }
    receiveSats -= 1
  }
  return { receiveSats: 0, walletCostSats: 0, leftoverSats: balanceSats, exact: false }
}

async function quoteCost(quote: LivePayQuoteFn, receiveSats: number): Promise<LivePayQuote> {
  const quoted = await quote(receiveSats)
  const feeSats = wholeSats(quoted.feeSats)
  const receive = wholeSats(quoted.receiveSats) || receiveSats
  const walletCostSats = wholeSats(quoted.walletCostSats) || receive + feeSats
  return { receiveSats: receive, feeSats, walletCostSats }
}

/** Size a full-balance drain from live solver quotes so receive + fee equals the wallet with 0 change when possible. */
export async function sizeExactDrainFromQuotes(input: {
  balanceSats: number
  quote: LivePayQuoteFn
  limits?: LightningSolverLimits
  dustSats?: number
}): Promise<DrainSize> {
  const limits = input.limits ?? DEFAULT_LIGHTNING_SOLVER_LIMITS
  const dustSats = wholeSats(input.dustSats ?? ARKADE_DUST_SATS) || ARKADE_DUST_SATS
  const balanceSats = wholeSats(input.balanceSats)
  let receiveSats = Math.min(
    limits.maxSats,
    Math.max(limits.minSats, balanceSats - solverFeeSats(Math.max(1, balanceSats - 1), limits.feeBps)),
  )
  let best: DrainSize | null = null
  const seen = new Set<number>()
  for (let step = 0; step < 16 && receiveSats >= limits.minSats; step += 1) {
    if (seen.has(receiveSats)) receiveSats -= 1
    if (receiveSats < limits.minSats) break
    seen.add(receiveSats)
    const quoted = await quoteCost(input.quote, receiveSats)
    const leftoverSats = balanceSats - quoted.walletCostSats
    if (quoted.walletCostSats <= balanceSats && leftoverSats === 0 && quoted.receiveSats >= limits.minSats) {
      return drainFromCost(quoted.receiveSats, quoted.walletCostSats, balanceSats)
    }
    if (quoted.walletCostSats <= balanceSats && dustSafe(leftoverSats, dustSats)) {
      best = drainFromCost(quoted.receiveSats, quoted.walletCostSats, balanceSats)
    }
    const nextReceive = balanceSats - Math.max(quoted.feeSats, 0)
    if (nextReceive !== receiveSats && nextReceive >= limits.minSats && nextReceive <= limits.maxSats) {
      receiveSats = nextReceive
    } else {
      receiveSats -= 1
    }
  }
  return best ?? { receiveSats: 0, walletCostSats: 0, leftoverSats: balanceSats, exact: false }
}

export async function sizePartialPayoutFromQuotes(input: {
  balanceSats: number
  requestedReceiveSats: number
  quote: LivePayQuoteFn
  limits?: LightningSolverLimits
  dustSats?: number
}): Promise<DrainSize> {
  const limits = input.limits ?? DEFAULT_LIGHTNING_SOLVER_LIMITS
  const dustSats = wholeSats(input.dustSats ?? ARKADE_DUST_SATS) || ARKADE_DUST_SATS
  const balanceSats = wholeSats(input.balanceSats)
  let receiveSats = Math.min(wholeSats(input.requestedReceiveSats), limits.maxSats)
  if (receiveSats < limits.minSats) {
    return { receiveSats: 0, walletCostSats: 0, leftoverSats: balanceSats, exact: false }
  }
  while (receiveSats >= limits.minSats) {
    const quoted = await quoteCost(input.quote, receiveSats)
    const leftoverSats = balanceSats - quoted.walletCostSats
    if (quoted.walletCostSats <= balanceSats && dustSafe(leftoverSats, dustSats)) {
      return drainFromCost(quoted.receiveSats || receiveSats, quoted.walletCostSats, balanceSats)
    }
    if (quoted.walletCostSats > balanceSats) {
      receiveSats = Math.min(receiveSats - 1, Math.max(limits.minSats, balanceSats - quoted.feeSats))
      continue
    }
    receiveSats -= 1
  }
  return { receiveSats: 0, walletCostSats: 0, leftoverSats: balanceSats, exact: false }
}

export function stepDownReceiveForBudget(input: {
  receiveSats: number
  balanceSats: number
  feeSats: number
  limits?: LightningSolverLimits
  dustSats?: number
}): DrainSize {
  const limits = input.limits ?? DEFAULT_LIGHTNING_SOLVER_LIMITS
  const dustSats = wholeSats(input.dustSats ?? ARKADE_DUST_SATS) || ARKADE_DUST_SATS
  const balanceSats = wholeSats(input.balanceSats)
  const feeSats = Math.max(0, wholeSats(input.feeSats))
  let receiveSats = Math.min(wholeSats(input.receiveSats) - 1, balanceSats - feeSats, limits.maxSats)
  while (receiveSats >= limits.minSats) {
    const walletCostSats = receiveSats + feeSats
    const leftoverSats = balanceSats - walletCostSats
    if (walletCostSats <= balanceSats && dustSafe(leftoverSats, dustSats)) {
      return drainFromCost(receiveSats, walletCostSats, balanceSats)
    }
    receiveSats -= 1
  }
  return { receiveSats: 0, walletCostSats: 0, leftoverSats: balanceSats, exact: false }
}

export function chunkReceiveAmounts(
  totalReceiveSats: number,
  limits: LightningSolverLimits = DEFAULT_LIGHTNING_SOLVER_LIMITS,
): number[] {
  const total = wholeSats(totalReceiveSats)
  if (total <= 0) return []
  if (total <= limits.maxSats) return total >= limits.minSats ? [total] : []
  const chunks: number[] = []
  let remaining = total
  while (remaining > 0) {
    if (remaining <= limits.maxSats) {
      if (remaining >= limits.minSats) {
        chunks.push(remaining)
        break
      }
      const last = chunks.pop()
      if (last == null) break
      const combined = last + remaining
      if (combined <= limits.maxSats) {
        chunks.push(combined)
        break
      }
      const adjustedLast = last - (limits.minSats - remaining)
      if (adjustedLast >= limits.minSats) {
        chunks.push(adjustedLast, limits.minSats)
      }
      break
    }
    let next = limits.maxSats
    const leftover = remaining - next
    if (leftover > 0 && leftover < limits.minSats) {
      next = remaining - limits.minSats
    }
    if (next < limits.minSats) break
    chunks.push(next)
    remaining -= next
  }
  return chunks
}

export function stepDownChunk(
  failedReceiveSats: number,
  limits: LightningSolverLimits = DEFAULT_LIGHTNING_SOLVER_LIMITS,
): number {
  const failed = wholeSats(failedReceiveSats)
  if (failed <= limits.minSats) return 0
  const halved = Math.max(limits.minSats, Math.floor(failed / 2))
  return halved < failed ? halved : 0
}

export function planPartialPayout(input: {
  balanceSats: number
  requestedReceiveSats?: number
  drain?: boolean
  limits?: LightningSolverLimits
  dustSats?: number
  sweepId?: string
  sized?: DrainSize
}): PayoutPlan {
  const limits = input.limits ?? DEFAULT_LIGHTNING_SOLVER_LIMITS
  const dustSats = input.dustSats ?? ARKADE_DUST_SATS
  const sized =
    input.sized ??
    (input.drain
      ? sizeExactDrain({ balanceSats: input.balanceSats, limits, dustSats })
      : sizePartialPayout({
          balanceSats: input.balanceSats,
          requestedReceiveSats: input.requestedReceiveSats ?? 0,
          limits,
          dustSats,
        }))
  const amounts = chunkReceiveAmounts(sized.receiveSats, limits)
  const sweepId = input.sweepId ?? 'sweep'
  const chunks = amounts.map((receiveSats, index) => ({
    id: `${sweepId}-${index + 1}`,
    receiveSats,
    walletCostSats:
      amounts.length === 1 && sized.walletCostSats > 0
        ? sized.walletCostSats
        : swapOutWalletCost(receiveSats, limits.feeBps),
    status: 'pending' as const,
  }))
  const receiveSats = chunks.reduce((sum, chunk) => sum + chunk.receiveSats, 0)
  const walletCostSats = chunks.reduce((sum, chunk) => sum + chunk.walletCostSats, 0)
  return {
    chunks,
    receiveSats,
    walletCostSats,
    leftoverSats: Math.max(0, wholeSats(input.balanceSats) - walletCostSats),
    drain: Boolean(input.drain),
  }
}

export async function planPartialPayoutFromQuotes(input: {
  balanceSats: number
  requestedReceiveSats?: number
  drain?: boolean
  limits?: LightningSolverLimits
  dustSats?: number
  sweepId?: string
  quote: LivePayQuoteFn
}): Promise<PayoutPlan> {
  const sized = input.drain
    ? await sizeExactDrainFromQuotes({
        balanceSats: input.balanceSats,
        quote: input.quote,
        limits: input.limits,
        dustSats: input.dustSats,
      })
    : await sizePartialPayoutFromQuotes({
        balanceSats: input.balanceSats,
        requestedReceiveSats: input.requestedReceiveSats ?? 0,
        quote: input.quote,
        limits: input.limits,
        dustSats: input.dustSats,
      })
  return planPartialPayout({ ...input, sized })
}

export function payoutChunkUiStatus(status: PayoutChunkStatus): string {
  return status === 'settled' ? 'paid' : status
}

export function payoutProgress(chunks: PayoutChunk[]): {
  sentSats: number
  totalSats: number
  remainingSats: number
} {
  const totalSats = chunks.reduce((sum, chunk) => sum + chunk.receiveSats, 0)
  const sentSats = chunks
    .filter((chunk) => chunk.status === 'submitted' || chunk.status === 'settled')
    .reduce((sum, chunk) => sum + chunk.receiveSats, 0)
  return { sentSats, totalSats, remainingSats: Math.max(0, totalSats - sentSats) }
}

export function nextPayableChunk(chunks: PayoutChunk[]): PayoutChunk | undefined {
  return chunks.find((chunk) => chunk.status === 'pending' || chunk.status === 'failed')
}

export function markChunk(
  chunks: PayoutChunk[],
  id: string,
  patch: Partial<PayoutChunk>,
): PayoutChunk[] {
  return chunks.map((chunk) => (chunk.id === id ? { ...chunk, ...patch } : chunk))
}

export function retryableChunks(chunks: PayoutChunk[]): PayoutChunk[] {
  return chunks.filter((chunk) => chunk.status === 'pending' || chunk.status === 'failed')
}

export { solverFeeSats }
