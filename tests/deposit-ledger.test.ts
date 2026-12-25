import { describe, expect, it } from 'vitest'
import { depositLedgerAmounts, depositLedgerTotalLabel } from '../src/lib/depositLedger'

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
