import { loadJson, saveJson, STORAGE_KEYS } from '../lib/storage'
import type { VaultPendingSwap, VaultRecovery, VaultTradeArkBackup } from '../lib/vaultCrypto'
import { notifyPendingSwapVaultChange } from './vaultPersist'

/** Fired on this window whenever the saved Lightning swaps change. */
export const PENDING_SWAPS_CHANGED_EVENT = 'bfire:pending-swaps-changed'

export type PendingSwapRecord = VaultPendingSwap
export type TradeArkBackupRecord = VaultTradeArkBackup

const TERMINAL_SWAP = new Set(['settled', 'paid', 'claimed', 'refunded', 'cancelled', 'failed', 'lapsed'])

export function isPendingSwapOpen(record: PendingSwapRecord): boolean {
  return !TERMINAL_SWAP.has(record.status)
}

const FINISHED_SWAP_UI = new Set([...TERMINAL_SWAP, 'expired', 'canceled', 'completed', 'success'])

/**
 * Whether the Wallet should offer "Resume / refund" for a swap. Finished swaps (claimed,
 * paid, settled, refunded, failed, lapsed, expired, canceled) have nothing left to resume;
 * open ones (pending, funded, recovering, refundable, ...) still do.
 */
export function isSwapResumable(record: Pick<PendingSwapRecord, 'status'>): boolean {
  return !FINISHED_SWAP_UI.has(String(record.status ?? '').toLowerCase())
}

export function openPendingSwapIn(): PendingSwapRecord | null {
  return (
    loadPendingSwaps().find(
      (item) => item.direction === 'in' && isPendingSwapOpen(item) && typeof item.invoice === 'string' && item.invoice.trim(),
    ) ?? null
  )
}

export function loadPendingSwaps(): PendingSwapRecord[] {
  const stored = loadJson<PendingSwapRecord[]>(STORAGE_KEYS.pendingSwaps, [])
  return Array.isArray(stored) ? stored.filter((item) => item && typeof item.id === 'string') : []
}

function announcePendingSwapsChanged(): void {
  if (typeof window === 'undefined') return
  try {
    window.dispatchEvent(new Event(PENDING_SWAPS_CHANGED_EVENT))
  } catch {
    // Non-browser contexts have nothing to announce to.
  }
}

export function savePendingSwaps(records: PendingSwapRecord[]): void {
  saveJson(STORAGE_KEYS.pendingSwaps, records)
  notifyPendingSwapVaultChange()
  announcePendingSwapsChanged()
}

export function upsertPendingSwap(record: PendingSwapRecord): PendingSwapRecord[] {
  const previous = loadPendingSwaps().find((item) => item.id === record.id)
  const next = [record, ...loadPendingSwaps().filter((item) => item.id !== record.id)]
  savePendingSwaps(next)
  if (!previous || previous.status !== record.status || previous.updatedAt !== record.updatedAt) {
    notifyPendingSwapVaultChange()
  }
  return next
}

export function loadTradeArkBackups(): TradeArkBackupRecord[] {
  const stored = loadJson<TradeArkBackupRecord[]>(STORAGE_KEYS.tradeArkBackups, [])
  return Array.isArray(stored) ? stored.filter((item) => item && typeof item.tradeId === 'string') : []
}

export function saveTradeArkBackups(records: TradeArkBackupRecord[]): void {
  saveJson(STORAGE_KEYS.tradeArkBackups, records)
}

export function upsertTradeArkBackup(record: TradeArkBackupRecord): TradeArkBackupRecord[] {
  const next = [record, ...loadTradeArkBackups().filter((item) => item.tradeId !== record.tradeId)]
  saveTradeArkBackups(next)
  return next
}

export function currentVaultRecovery(): VaultRecovery | undefined {
  const pendingSwaps = loadPendingSwaps()
  const tradeArkBackups = loadTradeArkBackups()
  if (!pendingSwaps.length && !tradeArkBackups.length) return undefined
  return {
    ...(pendingSwaps.length ? { pendingSwaps } : {}),
    ...(tradeArkBackups.length ? { tradeArkBackups } : {}),
  }
}

export function applyVaultRecovery(recovery: VaultRecovery | undefined): void {
  if (!recovery) return
  if (recovery.pendingSwaps?.length) {
    const merged = [...recovery.pendingSwaps]
    for (const local of loadPendingSwaps()) {
      if (!merged.some((item) => item.id === local.id)) merged.push(local)
    }
    saveJson(STORAGE_KEYS.pendingSwaps, merged)
    announcePendingSwapsChanged()
  }
  if (recovery.tradeArkBackups?.length) {
    const merged = [...recovery.tradeArkBackups]
    for (const local of loadTradeArkBackups()) {
      if (!merged.some((item) => item.tradeId === local.tradeId)) merged.push(local)
    }
    saveTradeArkBackups(merged)
  }
}
