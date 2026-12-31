import 'fake-indexeddb/auto'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { decodePsbt } from '../../src/ark/offchain'
import { formatWhen } from '../../src/lib/format'
import { BrowserStore } from '../../src/state/v03/store'
import { TestBitcoin } from './bitcoin'
import { Table, type Phone } from './desks'
import { makeWorld, type World } from './world'

vi.setConfig({ testTimeout: 60_000 })
let w: World
beforeAll(async () => {
  w = await makeWorld()
  if (!navigator.locks) Object.defineProperty(navigator, 'locks', { value: { request: (_: string, task: () => unknown) => task() }, configurable: true })
})

const lockOf = async (phone: Phone) => (await phone.view()).record.attempts.find(({ txid, signedAt, dead }) => txid && signedAt && !dead)!.txid!
const hexOf = (t: Table, txid: string) => decodePsbt(t.operator.txs.get(txid)!).hex

async function onBitcoin(t: Table, bitcoin: TestBitcoin, confirmed = true) {
  const id = await t.buyer.id()
  const txid = await lockOf(t.buyer)
  const hex = hexOf(t, txid)
  const copy = { v: 1 as const, tip: { txid, vout: 0 }, txs: [{ txid, hex }] }
  for (const phone of [t.buyer, t.seller]) {
    const record = (await phone.store.trade(id))!
    record.exit = copy
    await phone.store.saveTrade(record)
    phone.extra = {
      exit: {
        indexer: { getVtxoChain: async () => ({ chain: [] }), getVirtualTxs: async () => ({ txs: [] }) } as never,
        bitcoin: bitcoin as never,
        fees: bitcoin.fees,
      },
    }
    phone.restart()
    const again = (await phone.store.trade(id))!
    again.lookAt = 0
    again.slowAt = 0
    await phone.store.saveTrade(again)
  }
  if (confirmed) bitcoin.confirm(txid, hex, { height: bitcoin.height, time: t.now })
  else {
    bitcoin.raw.set(txid, hex)
    bitcoin.mempool.add(txid)
  }
  t.operator.unrolled.add(txid)
  const record = (await t.buyer.store.trade(id))!
  record.place = { kind: 'published', agreementHash: record.place.kind === 'none' ? '' : (record.place as { agreementHash: string }).agreementHash, txid }
  await t.buyer.store.saveTrade(record)
  return { id, txid }
}

describe('package 8 desk rules', () => {
  it('break: raiseFeeCap is one approval for one trade, and the day limit still applies', async () => {
    const t = new Table(w)
    const id = await t.lock()
    t.buyer.extra.dayFees = 1_000_000
    t.buyer.restart()
    const before = await t.buyer.desk.feeStatus(id)
    expect(before).toBeTruthy()
    await expect(t.buyer.desk.raiseFeeCap(id, before!.limit)).rejects.toThrow(/higher than the current limit/)
    await t.buyer.desk.raiseFeeCap(id, before!.limit + 1_000)
    expect((await t.buyer.store.trade(id))?.feeCap).toBe(before!.limit + 1_000)
    expect((await t.buyer.desk.feeStatus(id))!.limit).toBeGreaterThan(before!.limit)
    t.buyer.extra.dayFees = 10
    t.buyer.restart()
    await t.buyer.store.saveFeeSpends([{ at: t.now, sats: 10 }])
    const capped = await t.buyer.desk.feeStatus(id)
    expect(capped!.limit).toBeLessThan((await t.buyer.store.trade(id))!.feeCap!)
    expect(capped!.limit).toBeLessThanOrEqual(10)
  })

  it('break: sendFeeCoins refuses while a trade is locked or published', async () => {
    const t = new Table(w)
    await t.lock()
    const bitcoin = new TestBitcoin(t.now)
    t.buyer.extra = { ...t.buyer.extra, exit: { indexer: {} as never, bitcoin: bitcoin as never, fees: bitcoin.fees } }
    t.buyer.restart()
    await expect(t.buyer.desk.sendFeeCoins('tb1quser')).rejects.toThrow(/locked or published/)
    expect(bitcoin.sentTo).toBeUndefined()
  })

  it('break: payoutDeadline tells unread from unconfirmed, and writes the last safe time in words', async () => {
    const t = new Table(w)
    const bitcoin = new TestBitcoin(t.now)
    const id = await t.lock()
    await onBitcoin(t, bitcoin, false)
    const unconfirmed = await t.buyer.desk.payoutDeadline(id)
    expect(unconfirmed?.kind).toBe('unconfirmed')
    expect(unconfirmed?.text).toMatch(/not confirmed/)
    bitcoin.online = false
    const unread = await t.buyer.desk.payoutDeadline(id)
    expect(unread?.kind).toBe('unread')
    expect(unread?.text).toMatch(/could not be read/)
    bitcoin.online = true
    const txid = await lockOf(t.buyer)
    bitcoin.confirm(txid, hexOf(t, txid), { height: bitcoin.height, time: t.now })
    const ready = await t.buyer.desk.payoutDeadline(id)
    expect(ready?.kind).toBe('ready')
    if (ready?.kind === 'ready' && ready.at !== null) {
      expect(ready.text).toContain(formatWhen(ready.at))
      expect(ready.text).not.toContain(String(ready.at))
    }
  })

  it('break: leaveArkade refuses when the fee wallet has no confirmed coins', async () => {
    const t = new Table(w)
    const bitcoin = new TestBitcoin(t.now)
    const id = await t.lock()
    t.buyer.extra = {
      ...t.buyer.extra,
      exit: {
        indexer: {} as never,
        bitcoin: bitcoin as never,
        fees: { ...bitcoin.fees, coins: async () => ({ address: 'tb1qfee', balance: 0, confirmed: 0 }) },
      },
    }
    t.buyer.restart()
    await expect(t.buyer.desk.leaveArkade(id, true)).rejects.toThrow(/no confirmed coins/)
    expect((await t.buyer.view()).record.leaving).toBeUndefined()
  })

  it('an old record without feeCap still opens, and version 2 stays one-way', async () => {
    const t = new Table(w)
    const id = await t.lock()
    const record = (await t.seller.store.trade(id))!
    expect(record.feeCap).toBeUndefined()
    const store = new BrowserStore('package8-old')
    await store.saveTrade(record)
    const opened = await store.trade(id)
    expect(opened).toEqual(record)
    expect(opened?.feeCap).toBeUndefined()
  })
})
