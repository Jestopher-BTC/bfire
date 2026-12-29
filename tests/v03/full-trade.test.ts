import { beforeAll, describe, expect, it } from 'vitest'
import { bondEscrow1 } from '../../src/ark/bondEscrow1/terms'
import type { Trade } from '../../src/protocol/v03/trade'
import { BadRelay, Device } from './device'
import { DEADLINE, LedgerOperator, NOW, makeWorld, rng, type World } from './world'

let w: World
beforeAll(async () => { w = await makeWorld() })

function setup(seed: number, loss = 0.4) {
  const r = rng(seed)
  const ledger = new LedgerOperator(w.operatorKey)
  const relay = new BadRelay(r, loss)
  const buyerCoins = [w.coin(w.buyer, 160_000, 'b1')]
  const sellerCoins = [w.coin(w.seller, 60_000, 'c1'), w.coin(w.seller, 40_000, 'c2')]
  buyerCoins.forEach((coin) => ledger.mint(coin, w.buyer.payout))
  sellerCoins.forEach((coin) => ledger.mint(coin, w.seller.payout))
  const buyer = new Device(w, 'buyer', w.buyer, w.seller, relay, ledger, buyerCoins)
  const seller = new Device(w, 'seller', w.seller, w.buyer, relay, ledger, sellerCoins)
  const total = () => [...ledger.coins.values()].reduce((sum, coin) => sum + coin.value, 0)
  const run = async (done: (b: Trade | null, s: Trade | null) => boolean) => {
    for (let round = 0; round < 60; round++) {
      for (const device of r.shuffle([buyer, seller])) {
        if (r.chance(0.2)) device.restart()
        device.sync()
        if (r.chance(0.8)) await device.work()
        expect(total(), `seed ${seed}: no sats appear or vanish`).toBe(260_000)
      }
      const [b, s] = [buyer.look().trade, seller.look().trade]
      if (done(b, s)) return [b!, s!] as const
    }
    throw new Error(`seed ${seed}: the trade did not finish`)
  }
  const lock = async () => {
    buyer.offer()
    await run((_, s) => s?.state === 'offered')
    seller.accept()
    return run((b, s) => b?.state === 'locked' && s?.state === 'locked')
  }
  return { r, ledger, relay, buyer, seller, run, lock }
}
const balances = (ledger: LedgerOperator) => [ledger.balance(w.buyer.payout), ledger.balance(w.seller.payout)]

describe('two devices on a bad relay', () => {
  it.each(Array.from({ length: 12 }, (_, i) => i + 1))('adjust shipping, pay part early, extend, then release (seed %i)', async (seed) => {
    const { ledger, buyer, seller, run, lock } = setup(seed)
    const [b, s] = await lock()
    expect(b.hash).toBe(s.hash)
    expect(balances(ledger)).toEqual([10_000, 0])

    await seller.propose({ amend: { price: 105_000, params: { buyerDeposit: 45_000, advance: 5_000, deadline: 1_800_604_800 } } })
    await run((trade) => trade?.proposals.length === 1)
    expect(balances(ledger), 'a proposal moves nothing').toEqual([10_000, 0])
    expect(await buyer.approveAll()).toBe(true)
    const [b2, s2] = await run((x, y) => x?.agreement?.price === 105_000 && y?.agreement?.price === 105_000)
    expect([b2.state, s2.state]).toEqual(['locked', 'locked'])
    expect(b2.hash).toBe(s2.hash)
    expect(balances(ledger), 'only the early payout moved').toEqual([10_000, 5_000])

    await buyer.propose({ allocation: bondEscrow1.release(b2.agreement!) }, true)
    const [b3, s3] = await run((x, y) => x?.state === 'settled' && y?.state === 'settled')
    expect(b3.hash).toBe(s3.hash)
    expect(balances(ledger)).toEqual([55_000, 205_000])
  }, 60_000)

  it.each([21, 22, 23, 24])('refund by agreement (seed %i)', async (seed) => {
    const { ledger, buyer, seller, run, lock } = setup(seed)
    const [b] = await lock()
    await buyer.propose({ allocation: bondEscrow1.refund(b.agreement!) })
    await run((_, y) => y?.proposals.length === 1)
    await seller.approveAll()
    await run((x, y) => x?.state === 'settled' && y?.state === 'settled')
    expect(balances(ledger)).toEqual([160_000, 100_000])
  }, 60_000)

  it.each([31, 32, 33, 34, 35, 36])('both traders propose and approve at the same time (seed %i)', async (seed) => {
    const { ledger, buyer, seller, run, lock } = setup(seed)
    await lock()
    await seller.propose({ amend: { price: 110_000, params: { buyerDeposit: 40_000 } } })
    await buyer.propose({ amend: { price: 95_000, params: { buyerDeposit: 55_000 } } })
    await run((x, y) => x?.proposals.length === 2 && y?.proposals.length === 2)
    await buyer.approveAll()
    await seller.approveAll()
    const [x, y] = await run((p, q) => p?.agreement?.prior !== undefined && p.hash === q?.hash)
    expect([110_000, 95_000]).toContain(x.agreement!.price)
    expect(y.agreement).toEqual(x.agreement)
    expect(ledger.coins.size).toBe(2)
    await buyer.propose({ allocation: bondEscrow1.release(x.agreement!) }, true)
    await run((p, q) => p?.state === 'settled' && q?.state === 'settled')
    expect(balances(ledger).reduce((a, c) => a + c, 0)).toBe(260_000)
  }, 60_000)

  it.each([51, 52, 53])('one device pays the fallback alone after an amendment (seed %i)', async (seed) => {
    const { ledger, buyer, seller, run, lock } = setup(seed)
    await lock()
    await seller.propose({ amend: { price: 105_000, params: { buyerDeposit: 45_000, deadline: DEADLINE + 1_000 } } })
    await run((x) => x?.proposals.length === 1)
    await buyer.approveAll()
    await run((x, y) => x?.agreement?.price === 105_000 && y?.agreement?.price === 105_000)
    const alone = seed % 2 ? buyer : seller
    alone.restart()
    ledger.now = DEADLINE + 999
    await expect(alone.expire()).rejects.toThrow('TIMELOCK_NOT_REACHED')
    ledger.now = DEADLINE + 1_000
    await alone.expire()
    expect(ledger.balance(w.fallback)).toBe(250_000)
    expect(buyer.look().trade?.state).toBe('expired')
    expect(seller.look().trade?.state).toBe('expired')
  }, 60_000)

  it('the seller takes coins back when the buyer stops at the last step (M5)', async () => {
    const { ledger, buyer, seller, run } = setup(61, 0)
    buyer.stopped = true
    buyer.offer()
    await run((_, s) => s?.state === 'offered')
    seller.accept()
    await run((b) => Boolean(b?.locks.some((m) => (m.body.contract as { step: string }).step === 'sign')))
    ledger.now = NOW + 3_600
    seller.sync()
    await seller.work()
    buyer.stopped = false
    await expect(buyer.work()).rejects.toThrow('time to lock is over')
    expect(balances(ledger)).toEqual([160_000, 100_000])
    expect(buyer.look().trade?.state).not.toBe('locked')
  }, 60_000)

  it('a seller who asks for release gets nothing until the buyer taps', async () => {
    const { ledger, buyer, seller, run, lock } = setup(41, 0)
    const [b] = await lock()
    await seller.propose({ allocation: bondEscrow1.release(b.agreement!) }, true)
    await run((trade) => trade?.proposals.length === 1)
    for (let i = 0; i < 5; i++) { buyer.sync(); await buyer.work(); seller.sync(); await seller.work() }
    expect(balances(ledger)).toEqual([10_000, 0])
    expect(buyer.look().trade?.state).toBe('locked')
  }, 60_000)
})
