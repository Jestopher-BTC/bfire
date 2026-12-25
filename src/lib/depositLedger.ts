import type { Role } from '../types'

export interface DepositLedgerAmounts {
  itemSats: number
  bondSats: number
  totalSats: number
}

export function depositLedgerAmounts(itemSats: number, bondSats: number, role: Role): DepositLedgerAmounts {
  const item = Number.isFinite(itemSats) ? Math.max(0, Math.round(itemSats)) : 0
  const bond = Number.isFinite(bondSats) ? Math.max(0, Math.round(bondSats)) : 0
  if (role === 'seller') {
    return { itemSats: 0, bondSats: bond, totalSats: bond }
  }
  return { itemSats: item, bondSats: bond, totalSats: item + bond }
}

export function depositLedgerTotalLabel(locked = false): string {
  return locked ? 'Total locked' : 'Total to lock'
}
