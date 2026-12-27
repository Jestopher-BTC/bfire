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
import { solverExpiryErrorMessage } from './invoiceExpiry'
import { loadPendingSwaps } from './recoveryStore'
import type { SwapAdapter } from './swap'
import { diagLog } from '../lib/diagLog'
import { sanitizeSwapLogText } from './swapLog'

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

const PAID_SWAP_STATUSES = new Set(['paid', 'settled', 'claimed', 'completed', 'success'])
const UNPAID_TERMINAL_SWAP_STATUSES = new Set([
  'refunded',
  'failed',
  'lapsed',
  'expired',
  'canceled',
  'cancelled',
])

/**
 * A chunk that was submitted moments ago may still be spending the balance the UI is
 * showing, so a second click must not plan a new sweep from that same balance. After this
 * guard the submitted funds have left the wallet and any balance still there is separate.
 */
export const SUBMITTED_SWEEP_GUARD_SEC = 120

let payoutSweepRuns = 0

export function reconcilePayoutSweep(record: PayoutSweepRecord | null = loadPayoutSweep()): PayoutSweepRecord | null {
  if (!record) return null
  const pending = loadPendingSwaps()
  let changed = false
  const chunks = record.chunks.map((chunk) => {
    if ((chunk.status !== 'submitted' && chunk.status !== 'settled') || !chunk.swapId) return chunk
    const swap = pending.find((item) => item.id === chunk.swapId)
    if (!swap) return chunk
    const status = String(swap.status ?? '').toLowerCase()
    if (PAID_SWAP_STATUSES.has(status)) {
      if (chunk.status !== 'settled') {
        changed = true
        return { ...chunk, status: 'settled' as const, error: undefined }
      }
      return chunk
    }
    if (chunk.status === 'submitted' && UNPAID_TERMINAL_SWAP_STATUSES.has(status)) {
      changed = true
      diagLog(
        'arkade',
        'payout-sweep-reconcile',
        { sweepId: record.id, chunkId: chunk.id, swapId: chunk.swapId, status, amountSats: chunk.receiveSats },
        'warn',
      )
      return {
        ...chunk,
        status: 'failed' as const,
        error: `Lightning swap ended as ${status} before the payment completed. Any refunded sats are back in the wallet.`,
      }
    }
    return chunk
  })
  if (!changed) return record
  const next = { ...record, chunks, updatedAt: nowSec() }
  savePayoutSweep(next)
  return next
}

/** Pull the latest solver swap statuses into local storage, then reconcile the sweep. */
export async function refreshPayoutSweepFromSwaps(
  adapter: Pick<SwapAdapter, 'listSwaps'> | undefined,
  record: PayoutSweepRecord | null = loadPayoutSweep(),
): Promise<PayoutSweepRecord | null> {
  if (adapter && record?.chunks.some((chunk) => chunk.status === 'submitted' && chunk.swapId)) {
    try {
      await adapter.listSwaps()
    } catch (error) {
      diagLog(
        'arkade',
        'payout-sweep-refresh',
        { sweepId: record.id, error: sanitizeSwapLogText(error instanceof Error ? error.message : 'listSwaps failed') },
        'warn',
      )
    }
  }
  return reconcilePayoutSweep(loadPayoutSweep() ?? record)
}

function chunkSubmittedAt(chunk: PayoutChunk, record: PayoutSweepRecord): number {
  const stamped = chunk.submittedAt
  return typeof stamped === 'number' ? stamped : record.updatedAt
}

/**
 * True while a sweep still owns wallet funds that have not left yet: a chunk waiting to be
 * paid, a chunk that failed before it was ever submitted, a chunk submitted within the
 * double-click guard, or a sweep run executing right now.
 *
 * A chunk that was submitted (its VTXOs already went into the swap) and is older than the
 * guard does not block: whatever balance the wallet shows now is separate money. A chunk
 * whose submitted swap later ended unpaid (refunded, failed, lapsed, ...) is marked failed
 * but keeps its swapId, and likewise does not block a new withdrawal.
 */
export function payoutSweepBlocksNewWithdrawal(
  record: PayoutSweepRecord | null = loadPayoutSweep(),
  now: number = nowSec(),
): boolean {
  if (payoutSweepRuns > 0) return true
  const current = reconcilePayoutSweep(record)
  if (!current) return false
  return current.chunks.some((chunk) => {
    if (chunk.status === 'pending') return true
    if (chunk.status === 'failed') return !chunk.swapId
    if (chunk.status === 'submitted') return now - chunkSubmittedAt(chunk, current) < SUBMITTED_SWEEP_GUARD_SEC
    return false
  })
}

export function payoutSweepInFlight(record: PayoutSweepRecord | null = loadPayoutSweep()): boolean {
  return payoutSweepBlocksNewWithdrawal(record)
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
  const existing = await refreshPayoutSweepFromSwaps(input.adapter)
  const sameDestination = Boolean(existing && existing.destination === input.destination)
  const unfinished = Boolean(
    existing?.chunks.some((chunk) => chunk.status === 'pending' || chunk.status === 'failed' || chunk.status === 'submitted'),
  )
  const retryable = Boolean(existing?.chunks.some((chunk) => chunk.status === 'pending' || chunk.status === 'failed'))
  const blocks = existing ? payoutSweepBlocksNewWithdrawal(existing) : false
  if (existing && sameDestination && unfinished && (blocks || (input.retryFailed && retryable))) {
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
  const limitsForNew = input.limits ?? DEFAULT_LIGHTNING_SOLVER_LIMITS
  if (existing && !blocks && input.balanceSats < limitsForNew.minSats) {
    // Nothing new can be withdrawn; keep the previous sweep visible instead of replacing it.
    return existing
  }
  if (existing && payoutSweepRuns > 0) return existing
  if (existing && !blocks && unfinished) {
    diagLog('arkade', 'payout-sweep-replaced', {
      sweepId: existing.id,
      chunks: existing.chunks.map((chunk) => ({ chunkId: chunk.id, status: chunk.status, swapId: chunk.swapId })),
      balanceSats: input.balanceSats,
    })
  }
  let id = `sweep-${nowSec()}`
  if (existing?.id === id) id = `${id}-next`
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
  payoutSweepRuns += 1
  try {
    return await runPayoutSweepInner(input)
  } finally {
    payoutSweepRuns -= 1
  }
}

async function runPayoutSweepInner(input: {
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
          submittedAt: nowSec(),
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
      diagLog('arkade', 'payout-sweep-chunk', {
        sweepId: record.id,
        chunkId: next.id,
        swapId,
        status: record.chunks.find((chunk) => chunk.id === next.id)?.status ?? 'submitted',
        amountSats: next.receiveSats,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Lightning payout failed'
      diagLog(
        'arkade',
        'payout-sweep-chunk',
        {
          sweepId: record.id,
          chunkId: next.id,
          status: 'failed',
          amountSats: next.receiveSats,
          error: sanitizeSwapLogText(message),
        },
        'error',
      )
      if (isInvoiceExpiredFailure(error) || /expires too quickly/i.test(message)) {
        const friendly = solverExpiryErrorMessage(error instanceof Error ? error : new Error(message))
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
