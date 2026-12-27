import { loadJson, saveJson, STORAGE_KEYS } from '../lib/storage'
import {
  markChunk,
  nextPayableChunk,
  payoutProgress,
  planPartialPayout,
  planPartialPayoutFromQuotes,
  stepDownReceiveForBudget,
  type LivePayQuoteFn,
  type PayoutChunk,
  type PayoutPlan,
} from './partialPayout'
import {
  DEFAULT_LIGHTNING_SOLVER_LIMITS,
  isBudgetFailure,
  isInvoiceExpiredFailure,
  isLiquidityFailure,
  swapOutWalletCost,
  type LightningSolverLimits,
} from './solverLimits'
import { SHORT_EXPIRY_INVOICE_MESSAGE } from './invoiceExpiry'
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

function uniqueChunkId(chunks: PayoutChunk[], base: string): string {
  const used = new Set(chunks.map((chunk) => chunk.id))
  if (!used.has(base)) return base
  let index = 2
  while (used.has(`${base}-${index}`)) index += 1
  return `${base}-${index}`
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
    if ((chunk.status !== 'submitted' && chunk.status !== 'settled') || !chunk.swapId) return chunk
    const swap = pending.find((item) => item.id === chunk.swapId)
    if (swap && !isPendingSwapOpen(swap) && (swap.status === 'paid' || swap.status === 'settled' || swap.status === 'claimed')) {
      if (chunk.status !== 'settled') {
        changed = true
        return { ...chunk, status: 'settled' as const, error: undefined }
      }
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

function quoteFnFromAdapter(adapter: SwapAdapter | undefined, destination: string): LivePayQuoteFn | undefined {
  if (!adapter?.quotePayLightning) return undefined
  return async (receiveSats: number) => {
    const quote = await adapter.quotePayLightning!(destination, receiveSats)
    return {
      receiveSats: quote.receiveSats,
      feeSats: quote.feeSats,
      walletCostSats: quote.walletCostSats,
    }
  }
}

export async function startPayoutSweep(input: {
  destination: string
  balanceSats: number
  requestedReceiveSats?: number
  drain?: boolean
  limits?: LightningSolverLimits
  dustSats?: number
  adapter?: SwapAdapter
  retryFailed?: boolean
}): Promise<PayoutSweepRecord> {
  const existing = reconcilePayoutSweep(loadPayoutSweep())
  if (
    existing &&
    existing.destination === input.destination &&
    existing.chunks.some((chunk) => chunk.status === 'pending' || chunk.status === 'failed' || chunk.status === 'submitted')
  ) {
    if (!input.retryFailed) return existing
    const limits = input.limits ?? DEFAULT_LIGHTNING_SOLVER_LIMITS
    const quote = quoteFnFromAdapter(input.adapter, input.destination)
    const nextChunks: PayoutChunk[] = []
    for (const chunk of existing.chunks) {
      if (chunk.status !== 'failed' && chunk.status !== 'pending') {
        nextChunks.push(chunk)
        continue
      }
      if (chunk.error && (isBudgetFailure(new Error(chunk.error)) || isInvoiceExpiredFailure(new Error(chunk.error)))) {
        if (isInvoiceExpiredFailure(new Error(chunk.error))) {
          nextChunks.push(chunk)
          continue
        }
        let feeSats = Math.max(0, chunk.walletCostSats - chunk.receiveSats)
        if (quote) {
          try {
            const live = await quote(chunk.receiveSats)
            feeSats = live.feeSats
          } catch {
            // Keep the last known fee if the live quote is unavailable.
          }
        }
        const stepped = stepDownReceiveForBudget({
          receiveSats: chunk.receiveSats,
          balanceSats: input.balanceSats,
          feeSats,
          limits,
          dustSats: input.dustSats,
        })
        if (stepped.receiveSats >= limits.minSats) {
          nextChunks.push({
            ...chunk,
            receiveSats: stepped.receiveSats,
            walletCostSats: stepped.walletCostSats,
            status: 'pending',
            error: undefined,
          })
          continue
        }
      }
      nextChunks.push({ ...chunk, status: chunk.status === 'failed' ? 'pending' : chunk.status })
    }
    const retried = { ...existing, chunks: nextChunks, updatedAt: nowSec() }
    savePayoutSweep(retried)
    return retried
  }
  const id = `sweep-${nowSec()}`
  const quote = quoteFnFromAdapter(input.adapter, input.destination)
  const plan: PayoutPlan = quote
    ? await planPartialPayoutFromQuotes({
        balanceSats: input.balanceSats,
        requestedReceiveSats: input.requestedReceiveSats,
        drain: input.drain,
        limits: input.limits,
        dustSats: input.dustSats,
        sweepId: id,
        quote,
      })
    : planPartialPayout({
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
  balanceSats?: number
}): Promise<PayoutSweepRecord> {
  let record = input.record ?? loadPayoutSweep()
  if (!record) throw new Error('No payout sweep is in progress.')
  const limits = input.limits ?? DEFAULT_LIGHTNING_SOLVER_LIMITS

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
      if (isInvoiceExpiredFailure(error) || /expires too quickly/i.test(message)) {
        const friendly = /expires too quickly/i.test(message) ? message : SHORT_EXPIRY_INVOICE_MESSAGE
        record = {
          ...record,
          chunks: markChunk(record.chunks, next.id, { status: 'failed', error: friendly }),
          updatedAt: nowSec(),
        }
        savePayoutSweep(record)
        throw new Error(friendly)
      }
      if (isBudgetFailure(error)) {
        let feeSats = Math.max(0, next.walletCostSats - next.receiveSats)
        if (input.adapter.quotePayLightning) {
          try {
            const live = await input.adapter.quotePayLightning(record.destination, next.receiveSats)
            feeSats = live.feeSats
          } catch {
            // Step down with the last known fee.
          }
        }
        const stepped = stepDownReceiveForBudget({
          receiveSats: next.receiveSats,
          balanceSats: input.balanceSats ?? next.walletCostSats,
          feeSats,
          limits,
        })
        if (stepped.receiveSats >= limits.minSats && stepped.receiveSats < next.receiveSats) {
          record = {
            ...record,
            chunks: markChunk(record.chunks, next.id, {
              receiveSats: stepped.receiveSats,
              walletCostSats: stepped.walletCostSats,
              status: 'pending',
              error: message,
            }),
            updatedAt: nowSec(),
          }
          savePayoutSweep(record)
          continue
        }
      }
      if (isLiquidityFailure(error)) {
        const smaller = Math.max(limits.minSats, Math.floor(next.receiveSats / 2))
        const remainder = next.receiveSats - smaller
        if (smaller >= limits.minSats && smaller < next.receiveSats && remainder >= limits.minSats) {
          const stepped: PayoutChunk[] = []
          for (const chunk of record.chunks) {
            if (chunk.id !== next.id) {
              stepped.push(chunk)
              continue
            }
            stepped.push({
              ...chunk,
              receiveSats: smaller,
              walletCostSats: swapOutWalletCost(smaller, limits.feeBps),
              status: 'pending',
              error: message,
            })
            stepped.push({
              id: uniqueChunkId([...record.chunks, ...stepped], `${chunk.id}-rest`),
              receiveSats: remainder,
              walletCostSats: swapOutWalletCost(remainder, limits.feeBps),
              status: 'pending',
            })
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
