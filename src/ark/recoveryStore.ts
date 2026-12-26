import { loadJson, saveJson, STORAGE_KEYS } from '../lib/storage'
import type { VaultPendingSwap, VaultRecovery, VaultTradeArkBackup } from '../lib/vaultCrypto'

export type PendingSwapRecord = VaultPendingSwap
export type TradeArkBackupRecord = VaultTradeArkBackup

const TERMINAL_SWAP = new Set(['settled', 'paid', 'claimed', 'refunded', 'cancelled', 'failed', 'lapsed'])

export function isPendingSwapOpen(record: PendingSwapRecord): boolean {
  return !TERMINAL_SWAP.has(record.status)
}

export function loadPendingSwaps(): PendingSwapRecord[] {
  const stored = loadJson<PendingSwapRecord[]>(STORAGE_KEYS.pendingSwaps, [])
  return Array.isArray(stored) ? stored.filter((item) => item && typeof item.id === 'string') : []
}

export function savePendingSwaps(records: PendingSwapRecord[]): void {
  saveJson(STORAGE_KEYS.pendingSwaps, records)
}

export function upsertPendingSwap(record: PendingSwapRecord): PendingSwapRecord[] {
  const next = [record, ...loadPendingSwaps().filter((item) => item.id !== record.id)]
  savePendingSwaps(next)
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
    savePendingSwaps(merged)
  }
  if (recovery.tradeArkBackups?.length) {
    const merged = [...recovery.tradeArkBackups]
    for (const local of loadTradeArkBackups()) {
      if (!merged.some((item) => item.tradeId === local.tradeId)) merged.push(local)
    }
    saveTradeArkBackups(merged)
  }
}
