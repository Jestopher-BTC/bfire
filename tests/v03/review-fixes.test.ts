/** Fixes that the status table does not cover by itself. */
import { HttpResponseError, Transaction } from '@arkade-os/sdk'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { saveExit } from '../../src/ark/bondEscrow1/exit'
import { decodePsbt } from '../../src/ark/offchain'
import { hexToBytes } from '../../src/lib/bytes'
import { TestBitcoin } from './bitcoin'
import { Table, type Phone } from './desks'
import data from './exit-mutinynet.json'
import { DEADLINE, makeWorld, type World } from './world'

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
            if (status.kind === 'locked' || status.kind === 'published') return { ...status, coin: { ...status.coin, txid: tip } }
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
    await phone.store.saveTrade(record)
  }
  return { id, copy }
}

const hexOf = (t: Table, txid: string) => decodePsbt(t.operator.txs.get(txid)!).hex
const lockOf = async (phone: Phone) => (await phone.view()).record.attempts.find(({ txid, signedAt, dead }) => txid && signedAt && !dead)!.txid!

async function onBitcoin(t: Table, bitcoin: TestBitcoin) {
  const id = await t.buyer.id()
  const txid = await lockOf(t.buyer)
  const hex = hexOf(t, txid)
  const copy = { v: 1 as const, tip: { txid, vout: 0 }, txs: [{ txid, hex }] }
  for (const phone of [t.buyer, t.seller]) {
    const record = (await phone.store.trade(id))!
    record.exit = copy
    record.lookAt = 0
    record.slowAt = 0
    await phone.store.saveTrade(record)
    phone.extra = { exit: { indexer: indexer as never, bitcoin: bitcoin as never, fees: bitcoin.fees } }
    phone.restart()
    const again = (await phone.store.trade(id))!
    again.lookAt = 0
    await phone.store.saveTrade(again)
  }
  bitcoin.confirm(txid, hex, { height: bitcoin.height, time: t.now })
  t.operator.unrolled.add(txid)
  return { id, txid }
}

describe('publish, fees and restore', () => {
  it('leaveArkade saves the choice and sends the next transaction after each confirmation', async () => {
    const t = new Table(w)
    const bitcoin = fixtureBitcoin(t.now)
    await t.lock()
    const { id, copy } = await followFixture(t, bitcoin, data.locked)
    expect(copy.txs.length).toBeGreaterThan(1)
    t.now = DEADLINE + 1
    bitcoin.time = t.now
    await t.buyer.desk.leaveArkade(id)
    expect((await t.buyer.view()).record.leaving).toBeTruthy()
    const first = copy.txs[0]!.txid
    expect(bitcoin.mempool.has(first) || bitcoin.confirmed.has(first)).toBe(true)
    expect(bitcoin.mempool.has(copy.tip.txid) || bitcoin.confirmed.has(copy.tip.txid)).toBe(false)
    t.buyer.restart()
    bitcoin.mine()
    t.now += 30
    bitcoin.time = t.now
    const again = (await t.buyer.store.trade(id))!
    again.lookAt = 0
    await t.buyer.store.saveTrade(again)
    await t.buyer.desk.work(id)
    expect(copy.txs.some(({ txid }, index) => index > 0 && (bitcoin.mempool.has(txid) || bitcoin.confirmed.has(txid)))).toBe(true)
  })

  it('a cost limit while publishing shows a clear message', async () => {
    const t = new Table(w)
    const bitcoin = fixtureBitcoin(t.now)
    await t.lock()
    const { id } = await followFixture(t, bitcoin, data.locked)
    t.buyer.extra.dayFees = 1
    t.buyer.restart()
    const record = (await t.buyer.store.trade(id))!
    record.lookAt = 0
    record.exit = (await saveExit(indexer as never, at(data.locked), bitcoin))
    await t.buyer.store.saveTrade(record)
    t.now = DEADLINE + 1
    await expect(t.buyer.desk.leaveArkade(id)).resolves.toBeUndefined()
    expect((await t.buyer.view()).record.fault).toMatch(/more than the limit allows/)
    expect((await t.buyer.view()).record.leaving).toBeTruthy()
  })

  it('a refused fee while publishing is raised, not left at the estimate', async () => {
    const t = new Table(w)
    const bitcoin = fixtureBitcoin(t.now)
    await t.lock()
    const { id } = await followFixture(t, bitcoin, data.locked)
    const send = bitcoin.broadcastTransaction
    bitcoin.broadcastTransaction = async (...txs: string[]) => {
      if ((bitcoin.rates.at(-1) ?? 0) < 8) {
        throw new Error('Package rejected (x) — y: insufficient fee, rejecting replacement z, less fees than conflicting txs; 0.00000001 < 0.00004000')
      }
      return send(...txs)
    }
    t.now = DEADLINE + 1
    bitcoin.time = t.now
    await t.buyer.desk.leaveArkade(id).catch(() => {})
    expect((await t.buyer.view()).record.floor?.rate).toBeGreaterThan(3)
  })

  it('a restore keeps the fees, the raise state and the day spends', async () => {
    const t = new Table(w)
    const bitcoin = fixtureBitcoin(t.now)
    await t.lock()
    await t.buyer.desk.release(await t.buyer.id())
    await t.run(t.both('settled'))
    const id = await t.buyer.id()
    await followFixture(t, bitcoin, data.paid, data.paid)
    for (const { hex } of (await saveExit(indexer as never, at(data.locked), bitcoin)).txs) bitcoin.confirm(read(hex).id, hex)
    const open = (await t.buyer.store.trade(id))!
    delete open.closed
    open.lookAt = 0
    open.slowAt = 0
    await t.buyer.store.saveTrade(open)
    await t.buyer.desk.work(id)
    const paid = (await t.buyer.store.trade(id))!
    expect(Object.keys(paid.fees).length).toBeGreaterThan(0)
    const spends = await t.buyer.store.feeSpends()
    expect(spends.length).toBeGreaterThan(0)
    paid.waiting = { txid: data.locked, since: t.now, rate: 2 }
    paid.floor = { txid: data.locked, rate: 4, since: t.now }
    paid.copyDirty = true
    await t.buyer.store.saveTrade(paid)
    await t.buyer.round()
    const before = (await t.buyer.store.trade(id))!
    t.buyer.store.text.clear()
    t.buyer.restart()
    await t.buyer.desk.restore()
    for (const wrap of t.published) await t.buyer.desk.receive(wrap)
    const after = (await t.buyer.store.trade(id))!
    expect(after.fees).toEqual(before.fees)
    expect(after.waiting).toEqual(before.waiting)
    expect(after.floor).toEqual(before.floor)
    expect(before.waiting).toBeTruthy()
    expect(before.floor).toBeTruthy()
    expect(await t.buyer.store.feeSpends()).toEqual(spends)
  })

  it('the day limit is checked again before a fee is saved', async () => {
    const t = new Table(w)
    const bitcoin = fixtureBitcoin(t.now)
    await t.lock()
    await t.buyer.desk.release(await t.buyer.id())
    await t.run(t.both('settled'))
    const id = await t.buyer.id()
    await followFixture(t, bitcoin, data.paid, data.paid)
    for (const { hex } of (await saveExit(indexer as never, at(data.locked), bitcoin)).txs) bitcoin.confirm(read(hex).id, hex)
    const open = (await t.buyer.store.trade(id))!
    delete open.closed
    open.lookAt = 0
    open.slowAt = 0
    await t.buyer.store.saveTrade(open)
    const real = t.buyer.store.feeSpends.bind(t.buyer.store)
    let reads = 0
    t.buyer.store.feeSpends = async () => {
      reads++
      if (reads > 1) return [{ at: t.now, sats: 50_000 }]
      return real()
    }
    await t.buyer.desk.work(id)
    expect(Object.values((await t.buyer.view()).record.fees).reduce((sum, sats) => sum + sats, 0)).toBe(0)
  })

  it('an invalid signature from the other trader does not stop the fallback', async () => {
    const t = new Table(w)
    const bitcoin = new TestBitcoin(t.now)
    await t.lock()
    const { id, txid } = await onBitcoin(t, bitcoin)
    t.operator.online = false
    await t.buyer.desk.release(id)
    await t.buyer.round()
    await t.seller.receive()
    await t.seller.round()
    await t.buyer.receive()
    expect((await t.buyer.view()).record.signedPayout).toBeTruthy()
    expect((await t.seller.view()).record.signedPayout).toBeTruthy()
    for (const phone of [t.buyer, t.seller]) {
      const record = (await phone.store.trade(id))!
      for (const message of record.received) {
        if (message.type === 'propose' || message.type === 'approve') message.body.contract = { tx: 'bm90LWEtdHg=' }
      }
      record.lookAt = 0
      await phone.store.saveTrade(record)
    }
    t.now = DEADLINE + w.params.exitDelay + 1
    bitcoin.time = t.now
    for (const phone of [t.buyer, t.seller]) {
      const record = (await phone.store.trade(id))!
      record.lookAt = 0
      await phone.store.saveTrade(record)
      await phone.round().catch(() => {})
    }
    bitcoin.mine()
    for (const phone of [t.buyer, t.seller]) {
      const record = (await phone.store.trade(id))!
      record.lookAt = 0
      await phone.store.saveTrade(record)
      await phone.round().catch(() => {})
    }
    const fallback = read((await t.buyer.view()).record.fallbacks[txid]!.onchain).id
    expect(bitcoin.mempool.has(fallback) || bitcoin.confirmed.has(fallback) || [...bitcoin.spends.values()].includes(fallback)).toBe(true)
  })
})
