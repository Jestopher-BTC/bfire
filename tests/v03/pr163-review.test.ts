import 'fake-indexeddb/auto'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { decodePsbt } from '../../src/ark/offchain'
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

describe('PR 163 review', () => {
  it('D1: a raise that is enough for the fallback is accepted', async () => {
    const t = new Table(w)
    const id = await t.lock()
    t.buyer.extra.dayFees = 1_000_000
    t.buyer.restart()
    const { total } = (await t.buyer.desk.feeStatus(id))!
    // The fallback stops at 10% of the total. The fault then asks the user to approve more, for example 20%.
    const wanted = Math.round(total * 0.2)
    await t.buyer.desk.raiseFeeCap(id, wanted)
    expect((await t.buyer.store.trade(id))?.feeCap).toBe(wanted)
  })

  it('D2: a raise that the day limit blocks tells the user', async () => {
    const t = new Table(w)
    const id = await t.lock()
    t.buyer.extra.dayFees = 10
    t.buyer.restart()
    const before = (await t.buyer.desk.feeStatus(id))!.limit
    const raised = await t.buyer.desk.raiseFeeCap(id, before + 5_000).then(() => 'accepted', (error: Error) => error.message)
    const after = (await t.buyer.desk.feeStatus(id))!.limit
    if (after === before) expect(raised).toMatch(/day/i)
  })

  it('D3: the fee wallet stays full while a signed lock can still complete', async () => {
    const t = new Table(w)
    const id = await t.lock()
    const bitcoin = new TestBitcoin(t.now)
    t.buyer.extra = { ...t.buyer.extra, exit: { indexer: {} as never, bitcoin: bitcoin as never, fees: bitcoin.fees } }
    t.buyer.restart()
    // The state after this device sent its signature and before the operator showed the lock.
    const record = (await t.buyer.store.trade(id))!
    record.place = { kind: 'none' }
    expect(record.attempts.some(({ signedAt, dead }) => signedAt && !dead)).toBe(true)
    await t.buyer.store.saveTrade(record)
    await expect(t.buyer.desk.sendFeeCoins('tb1quser')).rejects.toThrow()
    expect(bitcoin.sentTo).toBeUndefined()
  })

  it('D4: a lost connection in the middle of the deadline read is "unread", not a crash', async () => {
    const t = new Table(w)
    const bitcoin = new TestBitcoin(t.now)
    const id = await t.lock()
    await onBitcoin(t, bitcoin)
    bitcoin.getChainTip = async () => { throw new TypeError('fetch failed') }
    const seen = await t.buyer.desk.payoutDeadline(id)
    expect(seen?.kind).toBe('unread')
  })
})
