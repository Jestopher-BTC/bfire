import { describe, expect, it } from 'vitest'
import {
  chunkReceiveAmounts,
  markChunk,
  nextPayableChunk,
  payoutProgress,
  planPartialPayout,
  sizeExactDrain,
  sizePartialPayout,
  stepDownChunk,
} from '../src/ark/partialPayout'
import { DEFAULT_LIGHTNING_SOLVER_LIMITS, swapOutWalletCost } from '../src/ark/solverLimits'
import { isLiquidityFailure } from '../src/ark/solverLimits'

describe('partial-payout chunking, drain sizing, and dust guard', () => {
  it('splits payouts above the solver max into chunks', () => {
    expect(chunkReceiveAmounts(50_000, DEFAULT_LIGHTNING_SOLVER_LIMITS)).toEqual([50_000])
    const chunks = chunkReceiveAmounts(850_000, DEFAULT_LIGHTNING_SOLVER_LIMITS)
    expect(chunks.every((amount) => amount <= 400_000 && amount >= 335)).toBe(true)
    expect(chunks.reduce((sum, amount) => sum + amount, 0)).toBe(850_000)
    expect(chunks.length).toBeGreaterThan(2)
  })

  it('steps down after a liquidity failure', () => {
    expect(isLiquidityFailure(new Error('routing liquidity exhausted'))).toBe(true)
    expect(isLiquidityFailure(new Error('invoice_expired'))).toBe(false)
    expect(stepDownChunk(20_000, DEFAULT_LIGHTNING_SOLVER_LIMITS)).toBe(10_000)
    expect(stepDownChunk(335, DEFAULT_LIGHTNING_SOLVER_LIMITS)).toBe(0)
  })

  it('sizes a full-balance drain with 0 change when fees allow', () => {
    const drain = sizeExactDrain({ balanceSats: 10_000, limits: DEFAULT_LIGHTNING_SOLVER_LIMITS, dustSats: 330 })
    expect(drain.receiveSats).toBeGreaterThan(0)
    expect(drain.leftoverSats === 0 || drain.leftoverSats >= 330).toBe(true)
    expect(drain.walletCostSats + drain.leftoverSats).toBe(10_000)
    expect(swapOutWalletCost(drain.receiveSats)).toBe(drain.walletCostSats)
  })

  it('never leaves dust change on a partial payout', () => {
    const partial = sizePartialPayout({
      balanceSats: 10_000,
      requestedReceiveSats: 9_800,
      limits: DEFAULT_LIGHTNING_SOLVER_LIMITS,
      dustSats: 330,
    })
    expect(partial.leftoverSats === 0 || partial.leftoverSats >= 330).toBe(true)
    const plan = planPartialPayout({
      balanceSats: 10_000,
      requestedReceiveSats: 9_800,
      limits: DEFAULT_LIGHTNING_SOLVER_LIMITS,
      dustSats: 330,
    })
    expect(plan.leftoverSats === 0 || plan.leftoverSats >= 330).toBe(true)
  })

  it('does not retry a submitted chunk', () => {
    const plan = planPartialPayout({
      balanceSats: 50_000,
      drain: true,
      limits: DEFAULT_LIGHTNING_SOLVER_LIMITS,
      sweepId: 'sweep-test',
    })
    const submitted = markChunk(plan.chunks, plan.chunks[0]!.id, { status: 'submitted', swapId: 'swap-1' })
    expect(nextPayableChunk(submitted)?.id).not.toBe(plan.chunks[0]!.id)
    const progress = payoutProgress(submitted)
    expect(progress.sentSats).toBe(plan.chunks[0]!.receiveSats)
  })
})
