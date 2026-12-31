import { Transaction } from '@arkade-os/sdk'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { decodePsbt } from '../../src/ark/offchain'
import { hexToBytes } from '../../src/lib/bytes'
import { TestBitcoin } from './bitcoin'
import { Table, type Phone } from './desks'
import { DEADLINE, makeWorld, type World } from './world'
vi.setConfig({ testTimeout: 60_000 })
let w: World
beforeAll(async () => { w = await makeWorld() })
const hexOf = (t: Table, txid: string) => decodePsbt(t.operator.txs.get(txid)!).hex
const lockOf = async (phone: Phone) => (await phone.view()).record.attempts.find(({ txid, signedAt, dead }) => txid && signedAt && !dead)!.txid!
const edit = async (phone: Phone, id: string, change: object) => phone.store.saveTrade({ ...(await phone.store.trade(id))!, lookAt: 0, slowAt: 0, ...change })

describe('round 2', () => {
  it('N1: a trade that settled inside Arkade is not published on Bitcoin by an old choice to leave', async () => {
    const t = new Table(w)
    const id = await t.lock()
    const lock = await lockOf(t.buyer)
    const bitcoin = new TestBitcoin(t.now)
    let funded = false
    const sent: string[] = []
    bitcoin.broadcastTransaction = async (...txs: string[]) => { sent.push(...txs); return lock }
    t.buyer.extra = { ...t.buyer.extra, exit: { indexer: {} as never, bitcoin: bitcoin as never, fees: { ...bitcoin.fees, coins: async () => ({ address: 'x', balance: funded ? 50_000 : 0, confirmed: funded ? 50_000 : 0 }) } as never } }
    t.buyer.restart()
    await edit(t.buyer, id, { exit: { v: 1, tip: { txid: lock, vout: 0 }, txs: [{ txid: lock, hex: hexOf(t, lock) }] } })
    await t.buyer.desk.leaveArkade(id, true)
    process.stderr.write(`>> after leave: ${JSON.stringify((await t.buyer.view()).record.leaving)} ${(await t.buyer.view()).record.fault} sent=${sent.length}\n`)
    await t.buyer.desk.release(id)
    await t.run(t.both('settled'))
    const before = sent.length
    funded = true
    for (let i = 0; i < 4; i++) { await edit(t.buyer, id, {}); await t.buyer.desk.work(id).catch(() => {}); t.now += 60 }
    const end = (await t.buyer.view()).record
    process.stderr.write(`>> place=${end.place.kind} leaving=${JSON.stringify(end.leaving)} fault=${end.fault} sent=${sent.length - before} lockSent=${sent.includes(hexOf(t, lock))}\n`)
    expect(before).toBe(0)
    expect(sent.includes(hexOf(t, lock))).toBe(false)
    expect(end.leaving).toBeUndefined()
  })

  it('N2: a short fault while the signed payout is sent does not start the fallback', async () => {
    const t = new Table(w)
    const id = await t.lock()
    const bitcoin = new TestBitcoin(t.now)
    const lock = await lockOf(t.buyer)
    const hex = hexOf(t, lock)
    for (const phone of [t.buyer, t.seller]) {
      await edit(phone, id, { exit: { v: 1, tip: { txid: lock, vout: 0 }, txs: [{ txid: lock, hex }] } })
      phone.extra = { ...phone.extra, exit: { indexer: {} as never, bitcoin: bitcoin as never, fees: bitcoin.fees } }
      phone.restart()
      await edit(phone, id, {})
    }
    bitcoin.confirm(lock, hex, { height: bitcoin.height, time: t.now })
    t.operator.unrolled.add(lock)
    t.operator.online = false
    await t.buyer.desk.release(id)
    await t.buyer.round(); await t.seller.receive(); await t.seller.round(); await t.buyer.receive()
    expect((await t.seller.view()).record.signedPayout).toBeTruthy()
    t.now = DEADLINE + w.params.exitDelay + 1
    bitcoin.time = t.now
    const rate = bitcoin.getFeeRate
    let faults = Number(process.env.F ?? 2)
    bitcoin.getFeeRate = async () => { if (faults-- > 0) throw new TypeError('fetch failed'); return rate() }
    for (let i = 0; i < 4; i++) { await edit(t.seller, id, {}); await t.seller.round().catch(() => {}); t.now += 60; bitcoin.time = t.now }
    const fallback = Transaction.fromRaw(hexToBytes((await t.seller.view()).record.fallbacks[lock]!.onchain), { allowUnknownOutputs: true }).id
    const spender = bitcoin.spends.get(`${lock}:0`)
    process.stderr.write(`>> spender is fallback=${spender === fallback} spent=${Boolean(spender)}\n`)
    expect(spender).toBeTruthy()
    expect(spender).not.toBe(fallback)
  })

  it('N3: a choice to leave waits for the copy of the newest output', async () => {
    const t = new Table(w)
    const id = await t.lock()
    const lock = await lockOf(t.buyer)
    const bitcoin = new TestBitcoin(t.now)
    const sent: string[] = []
    bitcoin.broadcastTransaction = async (...txs: string[]) => { sent.push(...txs); return lock }
    t.buyer.extra = { ...t.buyer.extra, exit: { indexer: {} as never, bitcoin: bitcoin as never, fees: bitcoin.fees } }
    t.buyer.restart()
    await edit(t.buyer, id, { exit: { v: 1, tip: { txid: lock, vout: 0 }, txs: [{ txid: lock, hex: hexOf(t, lock) }] } })
    await t.buyer.desk.propose(id, { amend: { price: 110_000, params: { buyerDeposit: 40_000 } } })
    await t.run(async () => ((await t.seller.view()).trade.proposals.length ?? 0) > 0)
    await t.seller.desk.approve(id, (await t.seller.view()).trade.proposals[0]!.id)
    await t.run(async () => (await t.buyer.view()).trade.agreement?.price === 110_000)
    await t.buyer.desk.leaveArkade(id, true)
    const { record } = await t.buyer.view()
    process.stderr.write(`>> newest is new=${(record.place as { txid: string }).txid !== lock} copyOld=${record.exit?.tip.txid === lock} sent=${sent.length}\n`)
    expect(sent.length).toBe(0)
  })
})
