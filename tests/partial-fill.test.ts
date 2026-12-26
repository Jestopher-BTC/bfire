import { describe, expect, it } from 'vitest'
import {
  canLockWithBalance,
  chooseFillChunk,
  defaultFillChunk,
  fillChunkPresets,
  fillProgress,
  lockupNeed,
  planFillChunk,
} from '../src/ark/partialFill'
import { DEFAULT_LIGHTNING_SOLVER_LIMITS } from '../src/ark/solverLimits'

describe('partial-fill funding progress and chunking', () => {
  it('reports remaining sats needed for a lockup and dust-safe leftover', () => {
    expect(lockupNeed({ lockSats: 10_000, balanceSats: 2_500, dustSats: 330 })).toMatchObject({
      remainingSats: 7_500,
      canLock: false,
    })
    expect(lockupNeed({ lockSats: 10_000, balanceSats: 10_000, dustSats: 330 }).canLock).toBe(true)
    expect(lockupNeed({ lockSats: 10_000, balanceSats: 10_100, dustSats: 330 })).toMatchObject({
      remainingSats: 230,
      dustTopUpSats: 230,
      canLock: false,
    })
    expect(canLockWithBalance({ lockSats: 10_000, balanceSats: 10_330, dustSats: 330 })).toBe(true)
  })

  it('tracks funded / target progress', () => {
    expect(fillProgress(4_000, 10_000)).toEqual({
      fundedSats: 4_000,
      targetSats: 10_000,
      remainingSats: 6_000,
      complete: false,
    })
    expect(fillProgress(10_000, 10_000).complete).toBe(true)
  })

  it('defaults a chunk to min(remaining, solver max) and offers step-down presets', () => {
    expect(defaultFillChunk(12_000, DEFAULT_LIGHTNING_SOLVER_LIMITS)).toBe(12_000)
    expect(defaultFillChunk(500_000, DEFAULT_LIGHTNING_SOLVER_LIMITS)).toBe(400_000)
    expect(defaultFillChunk(100, DEFAULT_LIGHTNING_SOLVER_LIMITS)).toBe(335)
    expect(chooseFillChunk(50_000, 80_000, DEFAULT_LIGHTNING_SOLVER_LIMITS)).toBe(50_000)
    const plan = planFillChunk(80_000, DEFAULT_LIGHTNING_SOLVER_LIMITS)
    expect(plan.defaultChunkSats).toBe(80_000)
    expect(fillChunkPresets(80_000, DEFAULT_LIGHTNING_SOLVER_LIMITS)[0]).toBe(80_000)
    expect(plan.presets).toContain(335)
  })
})
