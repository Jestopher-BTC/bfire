import { beforeAll, describe, expect, it } from 'vitest'
import { freeRenewalRemainingSec } from '../../src/ark/bondEscrow1/feeRule'
import { expiryError, EXPIRY_MARGIN_SEC } from '../../src/ark/bondEscrow1/terms'
import { Table } from './desks'
import { makeWorld, type World } from './world'

const MUTINYNET_FEE = "inputType == 'vtxo' && expiry - now() > 518656.0 ? amount * 0.002 : 0.0"
const MAINNET_FEE = "inputType == 'vtxo' && expiry - now() > 2505216.0 ? amount * 0.002 : 0.0"
const MUTINYNET_LIFE = 600_814

let w: World
beforeAll(async () => { w = await makeWorld() })

describe('operator free-renewal threshold', () => {
  it('reads the Mutinynet and mainnet fee expressions', () => {
    expect(freeRenewalRemainingSec(MUTINYNET_FEE)).toBe(518_656)
    expect(freeRenewalRemainingSec(MAINNET_FEE)).toBe(2_505_216)
    expect(freeRenewalRemainingSec('')).toBeNull()
    expect(freeRenewalRemainingSec('amount * 0.002')).toBeNull()
  })
})

describe('pre-lock own-coin refresh', () => {
  it('renews only coins whose remaining life is at most the fee threshold', async () => {
    const t = new Table(w)
    t.operator.batchLifetimeSec = MUTINYNET_LIFE
    const threshold = t.operator.feeThresholdSec!
    const aged = t.now + threshold
    const fresh = t.now + threshold + 1
    const keys = [...t.operator.ledger.coins.keys()]
    t.operator.expiry.set(keys[0]!, aged)
    t.operator.expiry.set(keys[1]!, fresh)
    t.buyer.desk.startOwnCoinRefresh()
    await t.buyer.desk.waitForOwnCoinRefresh()
    expect(t.buyer.desk.coinRefreshFailed()).toBe(false)
    expect(t.operator.refreshed.has(keys[0]!)).toBe(true)
    expect(t.operator.expiry.get(keys[0]!)).toBe(t.now + MUTINYNET_LIFE)
    expect(t.operator.refreshed.has(keys[1]!)).toBe(false)
    expect(t.operator.expiry.get(keys[1]!)).toBe(fresh)
  })

  it('does not renew coins that a lock already reserved', async () => {
    const t = new Table(w)
    const id = await t.lock()
    const reserved = (await t.buyer.store.trade(id))!.attempts.flatMap((attempt) => attempt.coins.map((coin) => `${coin.txid}:${coin.vout}`))
    expect(reserved.length).toBeGreaterThan(0)
    t.buyer.desk.startOwnCoinRefresh()
    await t.buyer.desk.waitForOwnCoinRefresh()
    for (const key of reserved) expect(t.operator.refreshed.has(key)).toBe(false)
  }, 60_000)

  it('serializes refresh with the lock path so a reserved coin is not spent twice', async () => {
    const t = new Table(w)
    let release!: () => void
    t.operator.refreshHold = new Promise((resolve) => { release = resolve })
    t.buyer.desk.startOwnCoinRefresh()
    const id = await t.start()
    await t.run(async () => (await t.seller.state()) === 'offered')
    const accepting = t.seller.desk.accept(id)
    // Accept renews coins that expire before the deadline. It waits on the same coins lock as refresh.
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(t.seller.desk.refreshingCoins() || t.buyer.desk.refreshingCoins()).toBe(true)
    release()
    await accepting
    await t.buyer.desk.waitForOwnCoinRefresh()
    await t.seller.desk.waitForOwnCoinRefresh()
    await t.run(t.both('locked'))
    expect(await t.buyer.state()).toBe('locked')
  }, 60_000)

  it('falls back to the current coins when the batch is missed, and still locks', async () => {
    const t = new Table(w)
    t.operator.renewWorks = false
    const deadline = w.params.deadline
    const expiry = deadline + EXPIRY_MARGIN_SEC + 18 * 3600
    t.expireCoinsAt(expiry)
    t.buyer.desk.startOwnCoinRefresh()
    await t.buyer.desk.waitForOwnCoinRefresh()
    expect(t.buyer.desk.coinRefreshFailed()).toBe(true)
    const id = await t.lock()
    expect(await t.buyer.state()).toBe('locked')
    const view = await t.buyer.view()
    expect(view.record.fundsExpireAt).toBe(expiry)
    expect(expiryError(deadline + 86_400, view.record.fundsExpireAt)).toMatch(/Latest possible deadline/)
    expect(id).toBe(view.record.id)
  }, 60_000)

  it('gives a refreshed coin a full batch lifetime so a +1 day extension can fit', async () => {
    const t = new Table(w)
    t.operator.batchLifetimeSec = MUTINYNET_LIFE
    const deadline = t.now + 3 * 86_400
    // Remaining life is under the Mutinynet fee threshold, still long enough to lock a 3-day trade,
    // and too short for a +1 day extension.
    const aged = t.now + 450_000
    expect(aged - t.now).toBeLessThanOrEqual(t.operator.feeThresholdSec!)
    expect(aged).toBeGreaterThanOrEqual(deadline + EXPIRY_MARGIN_SEC)
    expect(expiryError(deadline + 86_400, aged)).toMatch(/Latest possible deadline/)
    t.expireCoinsAt(aged)
    t.buyer.desk.startOwnCoinRefresh()
    t.seller.desk.startOwnCoinRefresh()
    await t.buyer.desk.waitForOwnCoinRefresh()
    await t.seller.desk.waitForOwnCoinRefresh()
    await t.seller.desk.addListing(t.listing)
    const id = await t.buyer.desk.offer(t.listing, { ...t.terms(), params: { ...t.terms().params, deadline } })
    await t.run(async () => (await t.seller.state()) === 'offered')
    await t.seller.desk.accept(id)
    await t.run(t.both('locked'))
    const view = await t.buyer.view()
    expect(view.record.fundsExpireAt).toBeGreaterThan(deadline + EXPIRY_MARGIN_SEC + 86_400)
    expect(expiryError(deadline + 86_400, view.record.fundsExpireAt)).toBeNull()
  }, 60_000)
})
