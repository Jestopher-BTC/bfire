import { beforeEach, describe, expect, it, vi } from 'vitest'
import { assertFundingCoinsOutliveDeadline, coinOutlivesDeadline } from '../src/ark/coinLife'
import { collectLiveFundingShare } from '../src/ark/liveTrade'
import { assertSafeDeadline } from '../src/ark/liveTerms'
import type { ManagedArkWallet } from '../src/ark/wallet'
import { DEFAULT_TIMEOUT_SEC, MAX_TRADE_TIMEOUT_SEC } from '../src/protocol/constants'
import { agreedTradeTimeoutAt } from '../src/protocol/tradeRuntime'
import { dueStepAlert, formatDeadlineDate, readTradeSchedule } from '../src/lib/tradeSchedule'
import { sampleListings } from '../src/sandbox/samples'
import type { StoredTrade, TradeState } from '../src/types'

const DAY = 24 * 60 * 60
const NOW = 1_800_000_000
const DEADLINE = NOW + 14 * DAY
const at = (sec: number) => new Date(sec * 1000)

const coin = (txid: string, value: number, expiresAt?: Date) => ({
  txid: txid.repeat(64).slice(0, 64),
  vout: 0,
  value,
  expiresAt,
  forfeitTapLeafScript: [{ version: 0xc0, internalKey: new Uint8Array(32), merklePath: [] }, new Uint8Array([0x51, 0xc0])],
  tapTree: new Uint8Array([1]),
})

describe('coin expiry', () => {
  it('needs 48 hours after the deadline', () => {
    expect(coinOutlivesDeadline({ expiresAt: at(DEADLINE + 2 * DAY) }, DEADLINE)).toBe(true)
    expect(coinOutlivesDeadline({ expiresAt: at(DEADLINE + 2 * DAY - 1) }, DEADLINE)).toBe(false)
    expect(coinOutlivesDeadline({}, DEADLINE)).toBe(false)
  })

  const mine = coin('a', 1_000, at(NOW + 30 * DAY))
  const check = (vtxos: unknown[]) =>
    assertFundingCoinsOutliveDeadline({
      buyerCoins: [mine],
      sellerCoins: [{ txid: 'b'.repeat(64), vout: 0 }],
      timeoutAt: DEADLINE,
      indexer: { getVtxos: async () => ({ vtxos }) } as never,
    })

  it('checks the coins of both people before signing', async () => {
    await expect(check([mine, coin('b', 1_000, at(NOW + 30 * DAY))])).resolves.toBeUndefined()
    await expect(check([mine, coin('b', 1_000, at(NOW + 10 * DAY))])).rejects.toThrow(/seller's coins expire/)
  })

  it('refuses a coin the operator does not show, or shows as spent or swept', async () => {
    await expect(check([mine])).rejects.toThrow(/does not show/)
    await expect(check([mine, { ...coin('b', 1_000, at(NOW + 30 * DAY)), isSwept: true }])).rejects.toThrow(/does not show/)
    await expect(check([mine, { ...coin('b', 1_000, at(NOW + 30 * DAY)), isSpent: true }])).rejects.toThrow(/does not show/)
  })
})

describe('choosing coins to lock', () => {
  const renew = vi.fn()
  let vtxos: ReturnType<typeof coin>[]
  const collect = () =>
    collectLiveFundingShare({
      wallet: {
        getAddress: async () => 'ark1test',
        wallet: { getVtxos: async () => vtxos },
        renewCoinsExpiringBefore: renew,
      } as unknown as ManagedArkWallet,
      role: 'buyer',
      amountSats: 10_000,
      pubkey: 'c'.repeat(64),
      operator: { dust: 330n } as never,
      timeoutAt: DEADLINE,
    })

  beforeEach(() => {
    renew.mockReset()
  })

  it('uses coins that last and leaves the wallet alone', async () => {
    vtxos = [coin('a', 10_000, at(NOW + 5 * DAY)), coin('b', 20_000, at(NOW + 30 * DAY))]
    expect((await collect()).coins.map((item) => item.txid[0])).toEqual(['b'])
    expect(renew).not.toHaveBeenCalled()
  })

  it('refreshes coins that expire too soon, then locks the fresh ones', async () => {
    vtxos = [coin('a', 10_000, at(NOW + 5 * DAY))]
    renew.mockImplementation(async () => {
      vtxos = [coin('d', 10_000, at(NOW + 30 * DAY))]
      return 'txid'
    })
    expect((await collect()).coins.map((item) => item.txid[0])).toEqual(['d'])
    expect(renew).toHaveBeenCalledExactlyOnceWith(DEADLINE + 2 * DAY)
  })

  it('stops with a clear message when the refresh fails', async () => {
    vtxos = [coin('a', 10_000, at(NOW + 5 * DAY))]
    renew.mockRejectedValue(new Error('round failed'))
    await expect(collect()).rejects.toThrow(/refresh failed \(round failed\)\. No sats moved/)
  })

  it('does not refresh when the balance is too small', async () => {
    vtxos = [coin('a', 500, at(NOW + 5 * DAY))]
    await expect(collect()).rejects.toThrow(/Need 10000 sats/)
    expect(renew).not.toHaveBeenCalled()
  })
})

describe('agreed deadline', () => {
  const stored = (timeoutSec: number, timeoutAt: number | null = null) =>
    ({ events: [], trade: { acceptedAt: NOW, timeoutAt, listing: { timeoutSec } } }) as unknown as StoredTrade

  it('gives new listings 14 days and keeps the 48 hours of older ones', () => {
    expect(DEFAULT_TIMEOUT_SEC).toBe(14 * DAY)
    expect(agreedTradeTimeoutAt(stored(DEFAULT_TIMEOUT_SEC))).toBe(DEADLINE)
    expect(agreedTradeTimeoutAt(stored(2 * DAY))).toBe(NOW + 2 * DAY)
    expect(agreedTradeTimeoutAt(stored(90 * DAY))).toBe(NOW + MAX_TRADE_TIMEOUT_SEC)
    expect(() => assertSafeDeadline(DEADLINE, NOW)).not.toThrow()
    expect(() => assertSafeDeadline(DEADLINE + DAY, NOW)).toThrow(/not safe/)
  })

  it('keeps the deadline of an escrow that locked under the old 7 day limit', () => {
    expect(agreedTradeTimeoutAt(stored(30 * DAY, NOW + 7 * DAY))).toBe(NOW + 7 * DAY)
  })
})

describe('step schedule', () => {
  const trade = (patch: Partial<TradeState> = {}, events: [string, number][] = [['trade.fund_finalize', NOW]]) =>
    ({
      stage: 'locked',
      timeoutAt: DEADLINE,
      clock: NOW,
      clockAt: NOW,
      shipped: false,
      listing: { ...sampleListings()[0]!, fulfillment: 'shipping', timeoutSec: DEFAULT_TIMEOUT_SEC },
      handshake: events.map(([type, createdAt]) => ({ type, createdAt })),
      ...patch,
    }) as unknown as TradeState

  it('gives the seller 2 days to ship, then starts a new clock when they ship', () => {
    expect(readTradeSchedule(trade(), NOW)).toMatchObject({ step: 'deliver', owner: 'seller', dueAt: NOW + 2 * DAY, status: 'on-track' })
    const shipped = trade({ shipped: true, stage: 'handoff' }, [
      ['trade.fund_finalize', NOW],
      ['trade.fulfill', NOW + DAY],
      ['trade.fulfill', NOW + 5 * DAY],
    ])
    // A second shipping note must not give the seller more time.
    expect(readTradeSchedule(shipped, NOW + 5 * DAY)).toMatchObject({ step: 'arrive', owner: 'buyer', dueAt: NOW + 6 * DAY })
    const arrived = { ...shipped, receivedAt: NOW + 4 * DAY }
    expect(readTradeSchedule(arrived, NOW + 5 * DAY)).toMatchObject({ step: 'check', owner: 'buyer', dueAt: NOW + 6 * DAY })
  })

  it('shows the month and day of a deadline', () => {
    expect(formatDeadlineDate(DEADLINE)).toMatch(/^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}/)
  })

  it('marks a missed step late and tells both people', () => {
    const soon = readTradeSchedule(trade(), NOW + 2 * DAY - 3600)!
    expect(dueStepAlert(soon, 'seller')).toBe('step-soon')
    expect(dueStepAlert(soon, 'buyer')).toBeNull()
    const late = readTradeSchedule(trade(), NOW + 3 * DAY)!
    expect(late.status).toBe('late')
    expect(dueStepAlert(late, 'seller')).toBe('step-late')
    expect(dueStepAlert(late, 'buyer')).toBe('step-late')
  })

  it('ends every step 2 days before the final deadline', () => {
    const lateShip = trade({ shipped: true, stage: 'handoff' }, [['trade.fund_finalize', NOW], ['trade.fulfill', NOW + 10 * DAY]])
    expect(readTradeSchedule(lateShip, NOW + 10 * DAY)!.dueAt).toBe(DEADLINE - 2 * DAY)
  })

  it('stays out of older 48 hour trades and finished trades', () => {
    const old = trade()
    expect(readTradeSchedule({ ...old, listing: { ...old.listing, timeoutSec: 2 * DAY } }, NOW)).toBeNull()
    expect(readTradeSchedule(trade({ stage: 'closed' }), NOW)).toBeNull()
  })
})
