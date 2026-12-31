/** Proof tests for round 4 of the review of #158. */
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
const idOf = (hex: string) => Transaction.fromRaw(hexToBytes(hex), { allowUnknownOutputs: true }).id
const lockOf = async (phone: Phone) => (await phone.view()).record.attempts.find(({ txid, signedAt, dead }) => txid && signedAt && !dead)!.txid!
const edit = async (phone: Phone, id: string, change: object) => phone.store.saveTrade({ ...(await phone.store.trade(id))!, lookAt: 0, slowAt: 0, ...change })

/** The operator is gone, the lock is confirmed on Bitcoin, and both traders signed the payout. */
async function signedPublished(t: Table) {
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
  const fallback = idOf((await t.seller.view()).record.fallbacks[lock]!.onchain)
  const look = async (seconds = 60) => {
    await edit(t.seller, id, {})
    await t.seller.round().catch(() => {})
    t.now += seconds
    bitcoin.time = t.now
  }
  return { id, bitcoin, lock, fallback, look }
}

describe('round 4', () => {
  it('P1: two short faults some minutes apart do not send a signed payout to the fallback', async () => {
    const t = new Table(w)
    const { bitcoin, lock, fallback, look } = await signedPublished(t)
    t.now = DEADLINE + w.params.exitDelay + 1
    bitcoin.time = t.now
    const rate = bitcoin.getFeeRate
    // One look tries two times.
    let fail = 2
    bitcoin.getFeeRate = async () => { if (fail-- > 0) throw new TypeError('fetch failed'); return rate() }
    await look(400)
    expect(bitcoin.spends.get(`${lock}:0`)).toBeUndefined()
    fail = 2
    await look()
    expect(bitcoin.spends.get(`${lock}:0`)).not.toBe(fallback)
    await look()
    expect(bitcoin.spends.get(`${lock}:0`)).toBeTruthy()
    expect(bitcoin.spends.get(`${lock}:0`)).not.toBe(fallback)
  })

  it('P2: a payout that Bitcoin drops before it confirms is sent again', async () => {
    const t = new Table(w)
    const { bitcoin, lock, fallback, look } = await signedPublished(t)
    t.now = DEADLINE - 1000
    bitcoin.time = t.now
    await look()
    const payout = bitcoin.spends.get(`${lock}:0`)!
    expect(bitcoin.mempool.has(payout)).toBe(true)
    await look()
    // A full mempool drops it.
    bitcoin.mempool.delete(payout)
    bitcoin.spends.delete(`${lock}:0`)
    await look()
    await look()
    expect(bitcoin.spends.get(`${lock}:0`)).toBe(payout)
    expect(payout).not.toBe(fallback)
    bitcoin.mine()
    await look()
    expect((await t.seller.view()).trade.state).toBe('settled')
  })

  it('P3: after a later deadline was agreed, leaving and the last safe time use the new deadline', async () => {
    const t = new Table(w)
    const id = await t.lock()
    const bitcoin = new TestBitcoin(t.now)
    const later = DEADLINE + 86_400
    await t.buyer.desk.propose(id, { amend: { params: { deadline: later } } })
    await t.run(async () => ((await t.seller.view()).trade.proposals.length ?? 0) > 0)
    await t.seller.desk.approve(id, (await t.seller.view()).trade.proposals[0]!.id)
    await t.run(async () => (await t.buyer.view()).trade.agreement?.params.deadline === later)
    const newest = ((await t.buyer.view()).record.place as { txid: string }).txid
    const hex = hexOf(t, newest)
    t.buyer.extra = { ...t.buyer.extra, exit: { indexer: {} as never, bitcoin: bitcoin as never, fees: bitcoin.fees } }
    t.buyer.restart()
    await edit(t.buyer, id, { exit: { v: 1, tip: { txid: newest, vout: 0 }, txs: [{ txid: newest, hex }] } })
    t.now = DEADLINE + 60
    bitcoin.time = t.now
    await expect(t.buyer.desk.leaveArkade(id)).rejects.toThrow(/after the deadline/)
    expect((await t.buyer.view()).record.leaving).toBeUndefined()
    bitcoin.confirm(newest, hex, { height: bitcoin.height, time: t.now })
    t.operator.unrolled.add(newest)
    await edit(t.buyer, id, {})
    await t.buyer.round()
    expect((await t.buyer.desk.payoutDeadline(id))!.at).toBeGreaterThan(later)
  })

  it('P4: a fallback that the operator refuses after the deadline shows its fault, also with a fee wallet', async () => {
    const t = new Table(w)
    const id = await t.lock()
    const bitcoin = new TestBitcoin(t.now)
    t.buyer.extra = { ...t.buyer.extra, exit: { indexer: {} as never, bitcoin: bitcoin as never, fees: bitcoin.fees } }
    t.buyer.restart()
    const lock = await lockOf(t.buyer)
    await edit(t.buyer, id, { fallbacks: {}, exit: { v: 1, tip: { txid: lock, vout: 0 }, txs: [{ txid: lock, hex: hexOf(t, lock) }] } })
    t.now = DEADLINE + 60
    bitcoin.time = t.now
    await t.buyer.desk.work(id)
    expect((await t.buyer.view()).record.fault).toMatch(/does not have the signatures for the deadline/)
  })

  it('P5: a fallback does not replace a payout that waits for a block', async () => {
    const t = new Table(w)
    const { id, bitcoin, lock, fallback, look } = await signedPublished(t)
    // The seller lost the message with the other signature, so it can only send the fallback.
    const real = (await t.seller.store.trade(id))!
    t.now = DEADLINE + w.params.exitDelay + 1
    bitcoin.time = t.now
    await look()
    const payout = bitcoin.spends.get(`${lock}:0`)!
    expect(payout).not.toBe(fallback)
    const tried: string[] = []
    const send = bitcoin.broadcastTransaction
    bitcoin.broadcastTransaction = async (...txs: string[]) => { tried.push(...txs.map(idOf)); return send(...txs) }
    const lost = real.received.filter((message) => (message as { type: string }).type !== 'approve' && (message as { type: string }).type !== 'propose')
    await edit(t.seller, id, { received: lost, sent: [] })
    await (t.seller.desk as unknown as { publishFallback(record: unknown): Promise<void> }).publishFallback(await t.seller.store.trade(id))
    expect(tried).not.toContain(fallback)
    expect(bitcoin.spends.get(`${lock}:0`)).toBe(payout)
    // If Bitcoin drops the payout, the fallback is possible again.
    bitcoin.mempool.delete(payout)
    bitcoin.spends.delete(`${lock}:0`)
    await (t.seller.desk as unknown as { publishFallback(record: unknown): Promise<void> }).publishFallback(await t.seller.store.trade(id))
    expect(bitcoin.spends.get(`${lock}:0`)).toBe(fallback)
  })

  it('P6: a short stop of the operator after the deadline does not publish on Bitcoin', async () => {
    const t = new Table(w)
    const id = await t.lock()
    const lock = await lockOf(t.buyer)
    const bitcoin = new TestBitcoin(t.now)
    const sent: string[] = []
    bitcoin.broadcastTransaction = async (...txs: string[]) => { sent.push(...txs); return lock }
    t.buyer.extra = { ...t.buyer.extra, exit: { indexer: {} as never, bitcoin: bitcoin as never, fees: bitcoin.fees } }
    t.buyer.restart()
    await edit(t.buyer, id, { exit: { v: 1, tip: { txid: lock, vout: 0 }, txs: [{ txid: lock, hex: hexOf(t, lock) }] } })
    t.now = DEADLINE + 60
    t.operator.online = false
    for (let i = 0; i < 20; i++) { await edit(t.buyer, id, {}); await t.buyer.desk.work(id); t.now += 120; bitcoin.time = t.now }
    expect(sent.length).toBe(0)
    t.now += 3_600
    bitcoin.time = t.now
    await edit(t.buyer, id, {})
    await t.buyer.desk.work(id)
    expect(sent.length).toBeGreaterThan(0)
  })

  it('P7: a trade that was paid inside Arkade stays open until this device has the copy, also when the operator is away', async () => {
    const t = new Table(w)
    const id = await t.lock()
    const bitcoin = new TestBitcoin(t.now)
    const lock = await lockOf(t.seller)
    // The copy of the payout is not available yet.
    const indexer = { getVtxoChain: async () => { throw new TypeError('fetch failed') }, getVirtualTxs: async () => ({ txs: [] }) }
    t.seller.extra = { ...t.seller.extra, exit: { indexer: indexer as never, bitcoin: bitcoin as never, fees: bitcoin.fees } }
    t.seller.restart()
    await edit(t.seller, id, { exit: { v: 1, tip: { txid: lock, vout: 0 }, txs: [{ txid: lock, hex: hexOf(t, lock) }] } })
    await t.buyer.desk.release(id)
    await t.run(t.both('settled'))
    expect((await t.seller.view()).record.closed).toBeFalsy()
    t.operator.online = false
    for (let i = 0; i < 3; i++) { await edit(t.seller, id, {}); await t.seller.desk.work(id); t.now += 60; bitcoin.time = t.now }
    const { record } = await t.seller.view()
    expect(record.place.kind).toBe('settled')
    // A closed trade is not defended if the other trader publishes the old lock.
    expect(record.closed).toBeFalsy()
  })
})
