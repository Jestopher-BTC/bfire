import {
  isSwapResumable,
  loadPendingSwaps,
  PENDING_SWAPS_CHANGED_EVENT,
  type PendingSwapRecord,
} from '../ark/recoveryStore'

export { PENDING_SWAPS_CHANGED_EVENT }
import { formatSats } from './format'
import { loadJson, saveJson, STORAGE_KEYS } from './storage'

export const SWAP_REFUND_WALLET_PATH = '/wallet'

type RefundSwap = Pick<PendingSwapRecord, 'id' | 'status' | 'refundLocktime' | 'amountSats' | 'netSats'>

/** Refund locktimes are Unix seconds; tolerate millisecond values just like the Wallet display does. */
export function refundLocktimeSec(locktime: unknown): number | null {
  if (typeof locktime !== 'number' || !Number.isFinite(locktime) || locktime <= 0) return null
  return locktime > 1e12 ? Math.floor(locktime / 1000) : Math.floor(locktime)
}

/** An open (resumable) swap whose refund locktime has passed, so Resume / refund can recover it. */
export function isSwapRefundReady(swap: RefundSwap, nowSec = Math.floor(Date.now() / 1000)): boolean {
  if (!isSwapResumable(swap)) return false
  const locktime = refundLocktimeSec(swap.refundLocktime)
  return locktime != null && nowSec >= locktime
}

export function refundReadySwaps(swaps: RefundSwap[] = loadPendingSwaps(), nowSec = Math.floor(Date.now() / 1000)): RefundSwap[] {
  return swaps.filter((swap) => isSwapRefundReady(swap, nowSec))
}

/** Seconds until the next open swap reaches its refund locktime, or null when none is waiting. */
export function secondsUntilNextRefundUnlock(
  swaps: RefundSwap[] = loadPendingSwaps(),
  nowSec = Math.floor(Date.now() / 1000),
): number | null {
  let next: number | null = null
  for (const swap of swaps) {
    if (!isSwapResumable(swap)) continue
    const locktime = refundLocktimeSec(swap.refundLocktime)
    if (locktime == null || locktime <= nowSec) continue
    if (next == null || locktime < next) next = locktime
  }
  return next == null ? null : next - nowSec
}

function notifiedIds(): string[] {
  const raw = loadJson<unknown>(STORAGE_KEYS.swapRefundNotified, [])
  return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : []
}

export function hasNotifiedSwapRefund(swapId: string): boolean {
  return notifiedIds().includes(swapId)
}

export function markSwapRefundNotified(swapIds: string[]): void {
  saveJson(STORAGE_KEYS.swapRefundNotified, [...new Set([...notifiedIds(), ...swapIds])])
}

/**
 * Refund-ready swaps that have not been announced yet. Marks them announced before returning,
 * so a reload, a second check, or a Nostr vault sync can never announce the same swap twice.
 */
export function claimUnnotifiedRefundReadySwaps(nowSec = Math.floor(Date.now() / 1000)): RefundSwap[] {
  const notified = new Set(notifiedIds())
  const fresh = refundReadySwaps(loadPendingSwaps(), nowSec).filter((swap) => !notified.has(swap.id))
  if (fresh.length) markSwapRefundNotified(fresh.map((swap) => swap.id))
  return fresh
}

export function swapRefundSats(swap: RefundSwap): number {
  const sats = swap.amountSats
  return typeof sats === 'number' && Number.isFinite(sats) ? sats : 0
}

export function swapRefundCopy(swaps: RefundSwap[]): { title: string; body: string } {
  if (swaps.length === 1) {
    return {
      title: 'Swap refund ready',
      body: formatSats(swapRefundSats(swaps[0])) + ' can now be refunded in Wallet.',
    }
  }
  const total = swaps.reduce((sum, swap) => sum + swapRefundSats(swap), 0)
  return {
    title: 'Swap refunds ready',
    body: swaps.length + ' swaps (' + formatSats(total) + ') can now be refunded in Wallet.',
  }
}
