import { describe, expect, it } from 'vitest'
import {
  cleanDiscountPercent,
  depositLedgerAmounts,
  depositLedgerTotalLabel,
  partialRefundLedgerAmounts,
  partialRefundLineLabels,
  partialRefundTotalLabel,
} from '../src/lib/depositLedger'
import { TUTORIAL_ITEMS, tutorialBondSats, tutorialDiscountSats } from '../src/lib/tutorial'

describe('deposit ledger math', () => {
  it('adds item price and refundable bond for the buyer lock total', () => {
    expect(depositLedgerAmounts(18_000, 18_000, 'buyer')).toEqual({
      itemSats: 18_000,
      bondSats: 18_000,
      totalSats: 36_000,
    })
    expect(depositLedgerAmounts(95_000, 14_250, 'buyer').totalSats).toBe(109_250)
  })

  it('uses only the matched bond for the seller lock total', () => {
    expect(depositLedgerAmounts(18_000, 18_000, 'seller')).toEqual({
      itemSats: 0,
      bondSats: 18_000,
      totalSats: 18_000,
    })
  })

  it('rounds and floors invalid amounts before adding', () => {
    expect(depositLedgerAmounts(10.6, 4.4, 'buyer')).toEqual({
      itemSats: 11,
      bondSats: 4,
      totalSats: 15,
    })
    expect(depositLedgerAmounts(Number.NaN, -20, 'buyer').totalSats).toBe(0)
  })

  it('labels the sum from the lock state', () => {
    expect(depositLedgerTotalLabel()).toBe('Total to lock')
    expect(depositLedgerTotalLabel(true)).toBe('Total locked')
  })
})

describe('partial refund ledger math', () => {
  it('returns both bonds in full and splits the item price so payouts equal the locked pot', () => {
    const amounts = partialRefundLedgerAmounts(18_000, 18_000, 18_000, 1_800)
    expect(amounts).toEqual({
      itemSats: 18_000,
      discountSats: 1_800,
      remainingItemSats: 16_200,
      buyerBondSats: 18_000,
      sellerBondSats: 18_000,
      buyerPayoutSats: 19_800,
      sellerPayoutSats: 34_200,
      totalLockedSats: 54_000,
    })
    expect(amounts.buyerPayoutSats + amounts.sellerPayoutSats).toBe(18_000 + 18_000 + 18_000)
    expect(amounts.buyerPayoutSats + amounts.sellerPayoutSats).toBe(amounts.totalLockedSats)
  })

  it('holds the locked-pot invariant for every tutorial item at a 10% discount', () => {
    for (const item of TUTORIAL_ITEMS) {
      const bond = tutorialBondSats(item.sats)
      const discount = tutorialDiscountSats(item.sats)
      const amounts = partialRefundLedgerAmounts(item.sats, bond, bond, discount)
      expect(amounts.buyerPayoutSats + amounts.sellerPayoutSats).toBe(item.sats + bond + bond)
      expect(amounts.buyerPayoutSats).toBe(bond + discount)
      expect(amounts.sellerPayoutSats).toBe(bond + (item.sats - discount))
      expect(cleanDiscountPercent(item.sats, discount)).toBe(10)
    }
  })

  it('holds the invariant when buyer and seller bonds differ', () => {
    const amounts = partialRefundLedgerAmounts(100_000, 15_000, 15_000, 12_345)
    expect(amounts.buyerPayoutSats + amounts.sellerPayoutSats).toBe(100_000 + 15_000 + 15_000)
    const uneven = partialRefundLedgerAmounts(50_000, 10_000, 25_000, 7_500)
    expect(uneven.buyerPayoutSats + uneven.sellerPayoutSats).toBe(uneven.totalLockedSats)
  })

  it('uses a clean percent label when the discount round-trips, otherwise generic partial-refund labels', () => {
    expect(partialRefundLineLabels(18_000, 1_800)).toEqual({
      percent: 10,
      buyerAddLabel: '10% item discount',
      sellerAddLabel: '90% item payment',
    })
    expect(partialRefundLineLabels(420_000, 15_000)).toEqual({
      percent: null,
      buyerAddLabel: 'Partial refund',
      sellerAddLabel: 'Remaining item payment',
    })
    expect(cleanDiscountPercent(420_000, 42_000)).toBe(10)
  })

  it('labels payout totals from the tutorial or the viewer role', () => {
    expect(partialRefundTotalLabel('buyer', undefined, true)).toBe('Returned to you')
    expect(partialRefundTotalLabel('seller', undefined, true)).toBe('Paid to trader')
    expect(partialRefundTotalLabel('buyer', 'buyer')).toBe('Returned to you')
    expect(partialRefundTotalLabel('seller', 'buyer')).toBe('Paid to seller')
    expect(partialRefundTotalLabel('buyer', 'seller')).toBe('Returned to buyer')
    expect(partialRefundTotalLabel('seller', 'seller')).toBe('Paid to you')
  })
})
