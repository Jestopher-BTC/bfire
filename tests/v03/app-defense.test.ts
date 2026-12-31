/** The app defends a trade on Bitcoin, with the same raise rule as the watcher. */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HttpResponseError, Transaction } from '@arkade-os/sdk'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { openStore } from '../../server/watch/store'
import { Watcher, type Limits } from '../../server/watch/watcher'
import { saveExit } from '../../src/ark/bondEscrow1/exit'
import { OPERATOR_PINS } from '../../src/ark/bondEscrow1/pins'
import { decodePsbt } from '../../src/ark/offchain'
import { hexToBytes } from '../../src/lib/bytes'
import { TestBitcoin } from './bitcoin'
import { Crash, Table, type Phone } from './desks'
import data from './exit-mutinynet.json'
import { AMENDED } from './exit-terms'
import { makeWorld, type World } from './world'

vi.setConfig({ testTimeout: 60_000 })

let w: World
beforeAll(async () => { w = await makeWorld() })

const read = (hex: string) => Transaction.fromRaw(hexToBytes(hex), { allowUnknownOutputs: true })
const at = (txid: string) => ({ txid, vout: 0 })
const CHAINS = data.chains as Record<string, { txid: string; type: string }[]>
const root = CHAINS[data.locked]!.find(({ type }) => type.endsWith('COMMITMENT'))!.txid
const psbts = new Map(data.txs.map((psbt) => [decodePsbt(psbt).id, psbt]))

const indexer = {
  getVtxoChain: async ({ txid }: { txid: string }) => {
    if (!CHAINS[txid]) throw new HttpResponseError('Failed', new Response('', { status: 404 }))
    return { chain: CHAINS[txid]! }
  },
  getVirtualTxs: async (ids: string[]) => ({ txs: ids.map((id) => psbts.get(id)!).filter(Boolean) }),
}

function fixtureBitcoin(now: number) {
  const bitcoin = new TestBitcoin(now, root)
  bitcoin.raw.set(root, data.batch)
  const raw = bitcoin.getRawTransaction
  bitcoin.getRawTransaction = async (txid: string) => txid === root ? hexToBytes(data.batch) : raw(txid)
  return bitcoin
}

/** After a lock or a settlement, the desk follows the recorded Mutinynet output. */
async function followFixture(t: Table, bitcoin: TestBitcoin, tip: string, spent?: string) {
  const id = await t.buyer.id()
  for (const phone of [t.buyer, t.seller]) {
    const real = phone.parts().service
    phone.extra = {
      exit: { indexer: indexer as never, bitcoin: bitcoin as never, fees: bitcoin.fees },
      service: () => {
        const inner = real(w.params.operator)
        return Object.assign(Object.create(inner), {
          status: async (...args: Parameters<typeof inner.status>) => {
            const status = await inner.status(...args)
            if (status.kind === 'locked' || status.kind === 'published') {
              return { ...status, coin: { ...status.coin, txid: tip } }
            }
            if (status.kind === 'spent' && spent) return { ...status, txid: spent }
            return status
          },
        })
      },
    }
    phone.restart()
  }
  const copy = await saveExit(indexer as never, at(tip), bitcoin)
  for (const phone of [t.buyer, t.seller]) {
    const record = (await phone.store.trade(id))!
    record.exit = copy
    record.slowAt = 0
    record.lookAt = 0
    delete record.closed
    await phone.store.saveTrade(record)
  }
  return id
}

async function feesOf(phone: Phone) {
  const record = (await phone.view()).record
  return Object.values(record.fees).reduce((sum, sats) => sum + sats, 0)
}

describe('defense by the app', () => {
  it('an old output comes back after a settlement, and the app alone defends it', async () => {
    const t = new Table(w)
    const bitcoin = fixtureBitcoin(t.now)
    await t.lock()
    await t.buyer.desk.release(await t.buyer.id())
    await t.run(t.both('settled'))
    await followFixture(t, bitcoin, data.paid, data.paid)
    for (const { hex } of (await saveExit(indexer as never, at(data.locked), bitcoin)).txs) {
      bitcoin.confirm(read(hex).id, hex)
    }
    t.buyer.extra.exit!.fees = bitcoin.fees
    for (let i = 0; i < 30; i++) {
      bitcoin.time = t.now
      await t.buyer.desk.work(await t.buyer.id())
      bitcoin.mine()
      t.now += 60
      if (bitcoin.confirmed.has(data.paid)) break
    }
    expect(bitcoin.confirmed.has(data.paid)).toBe(true)
    expect(await feesOf(t.buyer)).toBeGreaterThan(0)
  })

  it('an explorer fault never raises a fee', async () => {
    const t = new Table(w)
    const bitcoin = fixtureBitcoin(t.now)
    await t.lock()
    await followFixture(t, bitcoin, data.locked)
    // The newest output is absent. A later lookup then fails, so the defense itself sees the fault.
    bitcoin.getTxStatus = async (txid: string) => {
      if (txid === data.locked) throw new HttpResponseError('Failed', new Response('', { status: 404 }))
      throw new TypeError('fetch failed')
    }
    bitcoin.rates.length = 0
    await t.buyer.desk.work(await t.buyer.id()).catch(() => {})
    await t.buyer.desk.work(await t.buyer.id()).catch(() => {})
    expect(bitcoin.rates).toEqual([])
    expect(await feesOf(t.buyer)).toBe(0)
    expect((await t.buyer.view()).record.floor).toBeUndefined()
  })

  it('an empty fee wallet, and one without confirmed coins, cannot defend', async () => {
    for (const coins of [
      { address: 'tb1qfee', balance: 0, confirmed: 0 },
      { address: 'tb1qfee', balance: 9_000, confirmed: 0 },
    ]) {
      const t = new Table(w)
      const bitcoin = fixtureBitcoin(t.now)
      await t.lock()
      await followFixture(t, bitcoin, data.locked)
      bitcoin.fees.coins = async () => coins
      bitcoin.confirm(data.locked)
      bitcoin.rates.length = 0
      await t.buyer.desk.work(await t.buyer.id())
      expect(bitcoin.rates).toEqual([])
      expect((await t.buyer.view()).record.fault).toMatch(/cannot defend/)
    }
  })

  it('a crash at each save and broadcast never pays more than the limit', async () => {
    const t = new Table(w)
    const bitcoin = fixtureBitcoin(t.now)
    await t.lock()
    await followFixture(t, bitcoin, data.amended)
    const copy = await saveExit(indexer as never, at(data.locked), bitcoin)
    for (const { hex } of copy.txs) bitcoin.confirm(read(hex).id, hex)
    const value = Number(decodePsbt(psbts.get(data.amended)!).getOutput(0).amount)
    const limit = value * 0.5
    // A high estimate makes the 50% limit bind, so a crash cannot hide a payment above it.
    bitcoin.getFeeRate = async () => 100_000
    t.buyer.stopAt = 1
    for (let i = 0; i < 40; i++) {
      bitcoin.time = t.now
      try {
        await t.buyer.desk.work(await t.buyer.id())
      } catch (error) {
        if (!(error instanceof Crash)) throw error
      }
      t.buyer.restart()
      t.buyer.stopAt = Infinity
      bitcoin.mine()
      t.now += 60
      expect(await feesOf(t.buyer)).toBeLessThanOrEqual(limit)
      expect(bitcoin.rates.length).toBeLessThan(40)
      t.buyer.stopAt = 2
    }
  })

  it('the app and the watcher do not raise each other without end, and both limits hold', async () => {
    const t = new Table(w)
    const bitcoin = fixtureBitcoin(t.now)
    await t.lock()
    await t.buyer.desk.release(await t.buyer.id())
    await t.run(t.both('settled'))
    await followFixture(t, bitcoin, data.paid, data.paid)
    for (const { hex } of (await saveExit(indexer as never, at(data.locked), bitcoin)).txs) {
      bitcoin.confirm(read(hex).id, hex)
    }
    const dir = mkdtempSync(join(tmpdir(), 'watch-race-'))
    const store = openStore(dir)
    const limits: Limits = { interval: 300, dayFees: 50_000, minValue: 1_000, maxTrades: 10, maxPath: 400, walletLow: 1_000, walletHigh: 50_000 }
    const watcher = new Watcher({
      store, source: indexer as never, bitcoin: bitcoin as never, limits, operators: [OPERATOR_PINS.mutinynet[0]!.operatorKey],
      clock: () => t.now, tell: () => {},
      wallet: { bumpAnchor: bitcoin.fees.bumpAnchor, getBalance: async () => 100_000 },
    })
    await watcher.add(at(data.paid), AMENDED)
    // Bitcoin refuses a fee below 8 sat/vB, so both sides must raise, and neither may raise without end.
    const send = bitcoin.broadcastTransaction
    bitcoin.broadcastTransaction = async (...txs: string[]) => {
      if ((bitcoin.rates.at(-1) ?? 0) < 8) {
        throw new Error('Package rejected (x) — y: insufficient fee, rejecting replacement z, less fees than conflicting txs; 0.00000001 < 0.00004000')
      }
      return send(...txs)
    }
    const rates: number[] = []
    for (let i = 0; i < 40; i++) {
      bitcoin.time = t.now
      await t.buyer.desk.work(await t.buyer.id())
      await watcher.tick()
      rates.push(...bitcoin.rates.splice(0))
      bitcoin.mine()
      t.now += 300
      if (bitcoin.confirmed.has(data.paid)) break
    }
    expect(bitcoin.confirmed.has(data.paid)).toBe(true)
    expect(Math.max(0, ...rates)).toBeLessThan(1_000)
    const appPaid = await feesOf(t.buyer)
    const watchPaid = [...store.trades.values()].flatMap((trade) => Object.values(trade.paid)).reduce((sum, sats) => sum + sats, 0)
    const value = Number(decodePsbt(psbts.get(data.amended)!).getOutput(0).amount)
    expect(appPaid).toBeLessThanOrEqual(value * 0.5)
    expect(watchPaid).toBeLessThanOrEqual(value * 0.5)
    expect(appPaid).toBeLessThanOrEqual(50_000)
    expect(watchPaid).toBeLessThanOrEqual(50_000)
  })

  it('the day limit stops a defense even when the trade limit still allows it', async () => {
    const t = new Table(w)
    const bitcoin = fixtureBitcoin(t.now)
    await t.lock()
    await t.buyer.desk.release(await t.buyer.id())
    await t.run(t.both('settled'))
    await followFixture(t, bitcoin, data.paid, data.paid)
    t.buyer.extra.dayFees = 1
    t.buyer.restart()
    const again = (await t.buyer.store.trade(await t.buyer.id()))!
    again.lookAt = 0
    again.slowAt = 0
    delete again.closed
    await t.buyer.store.saveTrade(again)
    for (const { hex } of (await saveExit(indexer as never, at(data.locked), bitcoin)).txs) {
      bitcoin.confirm(read(hex).id, hex)
    }
    bitcoin.rates.length = 0
    await t.buyer.desk.work(await t.buyer.id())
    expect(await feesOf(t.buyer)).toBeLessThanOrEqual(1)
    expect(bitcoin.rates).toEqual([])
    expect((await t.buyer.view()).record.fault).toMatch(/more than the limit allows/)
  })
})
