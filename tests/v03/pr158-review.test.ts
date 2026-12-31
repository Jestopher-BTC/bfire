/** Review tests for the status sources. */
import { HttpResponseError, Transaction } from '@arkade-os/sdk'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { decodePsbt } from '../../src/ark/offchain'
import { hexToBytes } from '../../src/lib/bytes'
import { TestBitcoin } from './bitcoin'
import { Table, type Phone } from './desks'
import { DEADLINE, makeWorld, type World } from './world'

const copies = vi.hoisted(() => ({ of: null as null | ((txid: string) => unknown) }))
vi.mock('../../src/ark/bondEscrow1/exit', async (original) => {
  const real = await original<typeof import('../../src/ark/bondEscrow1/exit')>()
  return { ...real, saveExit: async (indexer: never, tip: { txid: string }, bitcoin: never) => copies.of ? copies.of(tip.txid) : real.saveExit(indexer, tip as never, bitcoin) }
})

vi.setConfig({ testTimeout: 60_000 })
let w: World
beforeAll(async () => { w = await makeWorld() })

const hexOf = (t: Table, txid: string) => decodePsbt(t.operator.txs.get(txid)!).hex
function attach(t: Table, bitcoin: TestBitcoin, phones: Phone[], fees = true) {
  for (const phone of phones) {
    phone.extra = { ...phone.extra, exit: { indexer: {} as never, bitcoin: bitcoin as never, ...(fees ? { fees: bitcoin.fees } : {}) } }
    phone.restart()
  }
}
const copyOf = (t: Table, txid: string) => ({ v: 1 as const, tip: { txid, vout: 0 }, txs: [{ txid, hex: hexOf(t, txid) }] })
async function edit(phone: Phone, id: string, change: object) {
  await phone.store.saveTrade({ ...(await phone.store.trade(id))!, lookAt: 0, slowAt: 0, ...change })
}
const decodePsbtId = (hex: string) => Transaction.fromRaw(hexToBytes(hex), { allowUnknownOutputs: true }).id
const lockOf = async (phone: Phone) => (await phone.view()).record.attempts.find(({ txid, signedAt, dead }) => txid && signedAt && !dead)!.txid!

describe('review of the status sources', () => {
  it('a fault of the Bitcoin explorer does not stop a release inside Arkade', async () => {
    const t = new Table(w)
    const id = await t.lock()
    const bitcoin = new TestBitcoin(t.now)
    bitcoin.getTxStatus = async () => { throw new HttpResponseError('Failed', new Response('', { status: 503 })) }
    for (const phone of [t.buyer, t.seller]) await edit(phone, id, { exit: copyOf(t, await lockOf(phone)) })
    attach(t, bitcoin, [t.buyer, t.seller])
    await t.buyer.desk.release(id)
    await t.run(t.both('settled'), { rounds: 20 })
  })

  it('with the operator gone, the app publishes on Bitcoin after the deadline', async () => {
    const t = new Table(w)
    const id = await t.lock()
    const bitcoin = new TestBitcoin(t.now)
    const lock = await lockOf(t.buyer)
    let sent = 0
    bitcoin.broadcastTransaction = async () => { sent++; bitcoin.mempool.add(lock); bitcoin.raw.set(lock, hexOf(t, lock)); return lock }
    await edit(t.buyer, id, { exit: copyOf(t, lock) })
    attach(t, bitcoin, [t.buyer])
    t.operator.online = false
    t.now = DEADLINE + 60
    bitcoin.time = t.now
    // The operator must be away for one hour.
    for (let i = 0; i < 5; i++) { await edit(t.buyer, id, {}); await t.buyer.round().catch(() => {}); t.now += 900; bitcoin.time = t.now }
    expect(sent).toBeGreaterThan(0)
  })

  it('a finished trade stays finished when an older output appears on Bitcoin', async () => {
    const t = new Table(w)
    const id = await t.lock()
    const lock = await lockOf(t.seller)
    await t.buyer.desk.release(id)
    await t.run(t.both('settled'))
    const settled = (await t.seller.view()).record.place as { txid: string }
    const bitcoin = new TestBitcoin(t.now)
    copies.of = (txid) => copyOf(t, txid)
    const record = (await t.seller.store.trade(id))!
    delete record.closed
    await t.seller.store.saveTrade({ ...record, exit: { v: 1, tip: { txid: settled.txid, vout: 0 }, txs: [copyOf(t, lock).txs[0]!, copyOf(t, settled.txid).txs[0]!] }, lookAt: 0, slowAt: 0 })
    attach(t, bitcoin, [t.seller])
    bitcoin.confirm(lock, hexOf(t, lock), { height: bitcoin.height, time: t.now })
    await t.seller.round()
    const after = (await t.seller.view()).record
    t.now = DEADLINE + w.params.exitDelay + 5_000
    bitcoin.time = t.now
    const broadcast: string[] = []
    const real = bitcoin.broadcastTransaction
    bitcoin.broadcastTransaction = async (...txs) => { const out = await real(...txs); broadcast.push(out); return out }
    for (let i = 0; i < 6; i++) { await edit(t.seller, id, {}); await t.seller.round().catch(() => {}); bitcoin.mine(); t.now += 60; bitcoin.time = t.now }
    const end = (await t.seller.view()).record
    copies.of = null
    const spender = bitcoin.spends.get(`${lock}:0`)
    const fallbackId = decodePsbtId(end.fallbacks[lock]!.onchain)
    expect(spender === fallbackId).toBe(false)
    expect(after.exit?.tip.txid).toBe(settled.txid)
    expect(end.place.kind).toBe('settled')
  })
})
