import { partialPresetDelta } from '../protocol/payoff'
import type { Role } from '../types'

export interface DepositLedgerAmounts {
  itemSats: number
  bondSats: number
  totalSats: number
}

export interface PartialRefundLedgerAmounts {
  itemSats: number
  discountSats: number
  remainingItemSats: number
  buyerBondSats: number
  sellerBondSats: number
  buyerPayoutSats: number
  sellerPayoutSats: number
  totalLockedSats: number
}

export interface PartialRefundLineLabels {
  percent: number | null
  buyerAddLabel: string
  sellerAddLabel: string
}

function wholeSats(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0
}

export function depositLedgerAmounts(itemSats: number, bondSats: number, role: Role): DepositLedgerAmounts {
  const item = wholeSats(itemSats)
  const bond = wholeSats(bondSats)
  if (role === 'seller') {
    return { itemSats: 0, bondSats: bond, totalSats: bond }
  }
  return { itemSats: item, bondSats: bond, totalSats: item + bond }
}

export function depositLedgerTotalLabel(locked = false): string {
  return locked ? 'Total locked' : 'Total to lock'
}

export function partialRefundLedgerAmounts(
  itemSats: number,
  buyerBondSats: number,
  sellerBondSats: number,
  discountSats: number,
): PartialRefundLedgerAmounts {
  const item = wholeSats(itemSats)
  const buyerBond = wholeSats(buyerBondSats)
  const sellerBond = wholeSats(sellerBondSats)
  const discount = Math.min(item, wholeSats(discountSats))
  const remaining = item - discount
  return {
    itemSats: item,
    discountSats: discount,
    remainingItemSats: remaining,
    buyerBondSats: buyerBond,
    sellerBondSats: sellerBond,
    buyerPayoutSats: buyerBond + discount,
    sellerPayoutSats: sellerBond + remaining,
    totalLockedSats: item + buyerBond + sellerBond,
  }
}

export function cleanDiscountPercent(itemSats: number, discountSats: number): number | null {
  const item = wholeSats(itemSats)
  const discount = wholeSats(discountSats)
  if (item < 2 || discount < 1 || discount >= item) return null
  const rounded = Math.round((discount / item) * 100)
  if (rounded < 1 || rounded > 99) return null
  if (partialPresetDelta(item, rounded) !== discount) return null
  return rounded
}

export function partialRefundLineLabels(itemSats: number, discountSats: number): PartialRefundLineLabels {
  const percent = cleanDiscountPercent(itemSats, discountSats)
  if (percent !== null) {
    return {
      percent,
      buyerAddLabel: `${percent}% item discount`,
      sellerAddLabel: `${100 - percent}% item payment`,
    }
  }
  return {
    percent: null,
    buyerAddLabel: 'Partial refund',
    sellerAddLabel: 'Remaining item payment',
  }
}

export function partialRefundTotalLabel(role: Role, viewerRole?: Role, tutorial = false): string {
  if (tutorial) return role === 'buyer' ? 'Returned to you' : 'Paid to trader'
  if (viewerRole === role) return role === 'buyer' ? 'Returned to you' : 'Paid to you'
  return role === 'buyer' ? 'Returned to buyer' : 'Paid to seller'
}
