import { loadJson, saveJson, STORAGE_KEYS } from '../lib/storage'
import {
  markChunk,
  nextPayableChunk,
  payoutProgress,
  planPartialPayout,
  stepDownChunk,
  type PayoutChunk,
  type PayoutPlan,
} from './partialPayout'
import { isLiquidityFailure, swapOutWalletCost, type LightningSolverLimits } from './solverLimits'
import { isPendingSwapOpen, loadPendingSwaps } from './recoveryStore'
import type { SwapAdapter } from './swap'

export interface PayoutSweepRecord {
  id: string
  destination: string
  drain: boolean
  chunks: PayoutChunk[]
  createdAt: number
  updatedAt: number
}

function nowSec(): number {
  return Math.floor(Date.now() / 1000)
}

export function loadPayoutSweep(): PayoutSweepRecord | null {
  const stored = loadJson<PayoutSweepRecord | null>(STORAGE_KEYS.payoutSweep, null)
  if (!stored || typeof stored.id !== 'string' || !Array.isArray(stored.chunks)) return null
  return stored
}

export function savePayoutSweep(record: PayoutSweepRecord | null): void {
  if (!record) {
    saveJson(STORAGE_KEYS.payoutSweep, null)
    return
  }
  saveJson(STORAGE_KEYS.payoutSweep, record)
}

export function reconcilePayoutSweep(record: PayoutSweepRecord | null = loadPayoutSweep()): PayoutSweepRecord | null {
  if (!record) return null
  const pending = loadPendingSwaps()
  let changed = false
  const chunks = record.chunks.map((chunk) => {
    if (chunk.status !== 'submitted' || !chunk.swapId) return chunk
    const swap = pending.find((item) => item.id === chunk.swapId)
    if (swap && !isPendingSwapOpen(swap)) {
      changed = true
      return { ...chunk, status: 'settled' as const, error: undefined }
    }
    return chunk
  })
  if (!changed) return record
  const next = { ...record, chunks, updatedAt: nowSec() }
  savePayoutSweep(next)
  return next
}

export function payoutSweepInFlight(record: PayoutSweepRecord | null = loadPayoutSweep()): boolean {
  const current = reconcilePayoutSweep(record)
  return Boolean(current?.chunks.some((chunk) => chunk.status === 'pending' || chunk.status === 'failed' || chunk.status === 'submitted'))
}

export function startPayoutSweep(input: {
  destination: string
  balanceSats: number
  requestedReceiveSats?: number
  drain?: boolean
  limits?: LightningSolverLimits
  dustSats?: number
}): PayoutSweepRecord {
  const existing = reconcilePayoutSweep(loadPayoutSweep())
  if (
    existing &&
    existing.destination === input.destination &&
    existing.chunks.some((chunk) => chunk.status === 'pending' || chunk.status === 'failed' || chunk.status === 'submitted')
  ) {
    return existing
  }
  const id = `sweep-${nowSec()}`
  const plan: PayoutPlan = planPartialPayout({
    balanceSats: input.balanceSats,
    requestedReceiveSats: input.requestedReceiveSats,
    drain: input.drain,
    limits: input.limits,
    dustSats: input.dustSats,
    sweepId: id,
  })
  const record: PayoutSweepRecord = {
    id,
    destination: input.destination,
    drain: Boolean(input.drain),
    chunks: plan.chunks,
    createdAt: nowSec(),
    updatedAt: nowSec(),
  }
  savePayoutSweep(record)
  return record
}

export async function runPayoutSweep(input: {
  adapter: SwapAdapter
  record?: PayoutSweepRecord | null
  limits?: LightningSolverLimits
}): Promise<PayoutSweepRecord> {
  let record = input.record ?? loadPayoutSweep()
  if (!record) throw new Error('No payout sweep is in progress.')
  const limits = input.limits

  while (true) {
    const next = nextPayableChunk(record.chunks)
    if (!next) break
    if (next.status === 'submitted' || next.status === 'settled') continue
    try {
      const paid = await input.adapter.payLightning(record.destination, next.receiveSats)
      const swapId = paid.swapId ?? paid.txid
      record = {
        ...record,
        chunks: markChunk(record.chunks, next.id, {
          status: 'submitted',
          swapId,
          error: undefined,
        }),
        updatedAt: nowSec(),
      }
      savePayoutSweep(record)
      try {
        await input.adapter.listSwaps()
      } catch {
        // Settlement confirmation is best-effort; the submitted chunk will not be paid twice.
      }
      record = reconcilePayoutSweep(record) ?? record
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Lightning payout failed'
      if (isLiquidityFailure(error)) {
        const smaller = stepDownChunk(next.receiveSats, limits)
        if (smaller > 0) {
          const remainder = next.receiveSats - smaller
          const stepped: PayoutChunk[] = []
          for (const chunk of record.chunks) {
            if (chunk.id !== next.id) {
              stepped.push(chunk)
              continue
            }
            stepped.push({
              ...chunk,
              receiveSats: smaller,
              walletCostSats: swapOutWalletCost(smaller, limits?.feeBps),
              status: 'pending',
              error: message,
            })
            if (remainder > 0) {
              stepped.push({
                id: `${chunk.id}-rest`,
                receiveSats: remainder,
                walletCostSats: swapOutWalletCost(remainder, limits?.feeBps),
                status: 'pending',
              })
            }
          }
          record = { ...record, chunks: stepped, updatedAt: nowSec() }
          savePayoutSweep(record)
          continue
        }
      }
      record = {
        ...record,
        chunks: markChunk(record.chunks, next.id, { status: 'failed', error: message }),
        updatedAt: nowSec(),
      }
      savePayoutSweep(record)
      throw error instanceof Error ? error : new Error(message)
    }
  }
  return record
}

export function sweepProgress(record: PayoutSweepRecord | null) {
  return payoutProgress(record?.chunks ?? [])
}
