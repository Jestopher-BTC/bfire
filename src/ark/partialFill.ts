import { ARKADE_DUST_SATS } from '../protocol/constants'
import {
  DEFAULT_LIGHTNING_SOLVER_LIMITS,
  type LightningSolverLimits,
} from './solverLimits'

export interface LockupNeed {
  lockSats: number
  balanceSats: number
  dustSats: number
  remainingSats: number
  leftoverSats: number
  dustTopUpSats: number
  canLock: boolean
}

export interface FillProgress {
  fundedSats: number
  targetSats: number
  remainingSats: number
  complete: boolean
}

export interface FillChunkPlan {
  remainingSats: number
  defaultChunkSats: number
  presets: number[]
  solverMinSats: number
  solverMaxSats: number
}

function wholeSats(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0
}

/**
 * How many more sats the embedded wallet still needs before a lockup is dust-safe.
 * Leftover change after lock must be 0 or at least the operator dust floor (330 on mainnet).
 */
export function lockupNeed(input: {
  lockSats: number
  balanceSats: number
  dustSats?: number
}): LockupNeed {
  const lockSats = wholeSats(input.lockSats)
  const balanceSats = wholeSats(input.balanceSats)
  const dustSats = wholeSats(input.dustSats ?? ARKADE_DUST_SATS) || ARKADE_DUST_SATS
  const leftoverSats = balanceSats - lockSats
  if (lockSats <= 0) {
    return {
      lockSats,
      balanceSats,
      dustSats,
      remainingSats: 0,
      leftoverSats: balanceSats,
      dustTopUpSats: 0,
      canLock: false,
    }
  }
  if (leftoverSats >= 0 && (leftoverSats === 0 || leftoverSats >= dustSats)) {
    return {
      lockSats,
      balanceSats,
      dustSats,
      remainingSats: 0,
      leftoverSats,
      dustTopUpSats: 0,
      canLock: true,
    }
  }
  if (leftoverSats > 0 && leftoverSats < dustSats) {
    const dustTopUpSats = dustSats - leftoverSats
    return {
      lockSats,
      balanceSats,
      dustSats,
      remainingSats: dustTopUpSats,
      leftoverSats,
      dustTopUpSats,
      canLock: false,
    }
  }
  return {
    lockSats,
    balanceSats,
    dustSats,
    remainingSats: lockSats - balanceSats,
    leftoverSats,
    dustTopUpSats: 0,
    canLock: false,
  }
}

export function fillProgress(fundedSats: number, targetSats: number): FillProgress {
  const funded = wholeSats(fundedSats)
  const target = wholeSats(targetSats)
  const remainingSats = Math.max(0, target - funded)
  return {
    fundedSats: funded,
    targetSats: target,
    remainingSats,
    complete: target > 0 && remainingSats === 0,
  }
}

export function defaultFillChunk(
  remainingSats: number,
  limits: LightningSolverLimits = DEFAULT_LIGHTNING_SOLVER_LIMITS,
): number {
  const remaining = wholeSats(remainingSats)
  if (remaining <= 0) return 0
  if (remaining < limits.minSats) return limits.minSats
  return Math.min(remaining, limits.maxSats)
}

export function fillChunkPresets(
  remainingSats: number,
  limits: LightningSolverLimits = DEFAULT_LIGHTNING_SOLVER_LIMITS,
): number[] {
  const fallback = defaultFillChunk(remainingSats, limits)
  if (fallback <= 0) return []
  const half = defaultFillChunk(Math.floor(fallback / 2), limits)
  const quarter = defaultFillChunk(Math.floor(fallback / 4), limits)
  return [...new Set([fallback, half, quarter, limits.minSats].filter((value) => value >= limits.minSats))]
}

export function planFillChunk(
  remainingSats: number,
  limits: LightningSolverLimits = DEFAULT_LIGHTNING_SOLVER_LIMITS,
): FillChunkPlan {
  return {
    remainingSats: wholeSats(remainingSats),
    defaultChunkSats: defaultFillChunk(remainingSats, limits),
    presets: fillChunkPresets(remainingSats, limits),
    solverMinSats: limits.minSats,
    solverMaxSats: limits.maxSats,
  }
}

export function chooseFillChunk(
  requestedSats: number,
  remainingSats: number,
  limits: LightningSolverLimits = DEFAULT_LIGHTNING_SOLVER_LIMITS,
): number {
  const requested = wholeSats(requestedSats)
  const fallback = defaultFillChunk(remainingSats, limits)
  if (requested <= 0) return fallback
  if (requested < limits.minSats) return limits.minSats
  return Math.min(requested, limits.maxSats)
}

export function canLockWithBalance(input: {
  lockSats: number
  balanceSats: number
  dustSats?: number
}): boolean {
  return lockupNeed(input).canLock
}
