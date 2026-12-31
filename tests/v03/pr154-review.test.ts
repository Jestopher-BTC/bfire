/**
 * Grok's review of bfire#154 (trade store, package 4) at bcdeff4. Each test fails on that commit.
 * Run from tests/v03/: npx vitest run tests/v03/pr154-review.test.ts
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { exportBackup, openBackup } from '../../src/state/v03/backup'
import { MAX_OPEN_OFFERS_PER_LISTING } from '../../src/state/v03/record'
import { Table } from './desks'
import { DEADLINE, NOW, makeWorld, type World } from './world'

let w: World
beforeAll(async () => { w = await makeWorld() })

describe('G1: restore from a backup made before the lock', () => {
  it('finds the funds that locked after the backup, so the trade can still be released', async () => {
    const t = new Table(w)
    const id = await t.start()
    await t.run(async () => (await t.seller.state()) === 'offered')
    await t.seller.desk.accept(id)
    // The buyer has the accept, and makes a backup before its app starts the lock.
    for (const wrap of t.take(t.buyer)) await t.buyer.desk.receive(wrap)
    const file = await openBackup(await exportBackup(t.buyer.store, t.buyer.keys), t.buyer.keys)
    expect(file.trades[0]!.attempts).toEqual([])
    // The lock completes normally. Then the buyer loses the phone and restores on a new one.
    await t.run(t.both('locked'))
    t.buyer.store.text.clear()
    t.buyer.restart()
    await t.buyer.desk.restore(file.trades, file.listings)
    for (let i = 0; i < 30; i++) {
      for (const phone of [t.buyer, t.seller]) await phone.round()
      t.now += 20
    }
    // The contract output is there, and this device has its contract key (same seed, same key name).
    expect(await t.seller.state()).toBe('locked')
    expect.soft(await t.buyer.state(), 'the restored buyer sees the locked funds').toBe('locked')
    // Without that, no release or refund is possible, and at the deadline everything goes to the fallback.
    await expect.soft(t.buyer.desk.release(id), 'the restored buyer can release').resolves.toBeUndefined()
    // After the last lock time the restored device even closes the trade as lapsed while the funds are locked.
    t.now = DEADLINE - 86_400 + 60
    for (let i = 0; i < 5; i++) { await t.buyer.round(); t.now += 20 }
    const { record, trade } = await t.buyer.view()
    expect.soft({ state: trade.state, closed: Boolean(record.closed) }, 'not closed as lapsed').toEqual({ state: 'locked', closed: false })
    // The honest seller's app pays the fallback after the deadline: both traders lose everything.
    t.now = DEADLINE + 60
    for (let i = 0; i < 10; i++) { for (const phone of [t.buyer, t.seller]) await phone.round(); t.now += 20 }
    expect(t.operator.ledger.balance(w.fallback), 'nothing goes to the fallback').toBe(0)
  }, 60_000)
})

describe('G2: open offers can be held forever, and closed offers are never removed', () => {
  // Changed after the review: the expiry was NOW + 365 days. An offer can now expire at most with its listing.
  it('offers that expire far in the future keep every listing of the seller closed to new offers', async () => {
    const t = new Table(w)
    await t.seller.desk.addListing(t.listing)
    // Anyone can send these. The listing itself expires at NOW + 10 days.
    for (let i = 0; i < MAX_OPEN_OFFERS_PER_LISTING; i++) {
      await t.buyer.desk.offer(t.listing, { ...t.terms(), price: 100_000 + i, expires: NOW + 10 * 86_400 })
    }
    await t.seller.receive()
    expect(await t.seller.store.trades()).toHaveLength(MAX_OPEN_OFFERS_PER_LISTING)
    // A day later, while the listing is still valid, a real buyer sends an offer that expires in one hour.
    t.now = NOW + 86_400
    await t.seller.desk.tick()
    const real = await t.buyer.desk.offer(t.listing, { ...t.terms(), expires: t.now + 3_600 })
    await t.seller.receive()
    expect(await t.seller.store.trade(real), 'the real offer reaches the seller').not.toBeNull()
  }, 120_000)

  it('the open-offer limit does not bound the storage: lapsed offers stay in the store and in every tick', async () => {
    const t = new Table(w)
    await t.seller.desk.addListing(t.listing)
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < MAX_OPEN_OFFERS_PER_LISTING; i++) {
        await t.buyer.desk.offer(t.listing, { ...t.terms(), price: 100_000 + round * 1_000 + i, expires: t.now + 60 })
      }
      await t.seller.receive()
      t.now += 120
      await t.seller.desk.tick()
    }
    const all = await t.seller.store.trades()
    expect(all.filter(({ closed }) => !closed)).toHaveLength(0)
    expect(all.length, 'records of offers that nobody answered are bounded').toBeLessThanOrEqual(MAX_OPEN_OFFERS_PER_LISTING)
  }, 300_000)
})
