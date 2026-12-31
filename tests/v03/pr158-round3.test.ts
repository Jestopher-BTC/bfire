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
  return { id, bitcoin, lock }
}

describe('round 3', () => {
  it('a long fee spike or network fault never turns a signed payout into the fallback', async () => {
    const t = new Table(w)
    const { id, bitcoin, lock } = await signedPublished(t)
    const { signedPayout, fallbacks } = (await t.seller.view()).record
    expect(signedPayout).toBeTruthy()
    const fallback = Transaction.fromRaw(hexToBytes(fallbacks[lock]!.onchain), { allowUnknownOutputs: true }).id
    t.now = DEADLINE + w.params.exitDelay + 1
    bitcoin.time = t.now
    const send = bitcoin.broadcastTransaction
    // For a day, only the fallback could go out.
    bitcoin.broadcastTransaction = async (...txs: string[]) => {
      if (Transaction.fromRaw(hexToBytes(txs[0]!), { allowUnknownOutputs: true }).id === fallback) return send(...txs)
      throw new TypeError('fetch failed')
    }
    for (let i = 0; i < 12; i++) { await edit(t.seller, id, {}); await t.seller.round().catch(() => {}); bitcoin.mine(); t.now += 7_200; bitcoin.time = t.now }
    expect(bitcoin.spends.get(`${lock}:0`)).toBeUndefined()
    expect((await t.seller.view()).record.fault).toBeTruthy()
    bitcoin.broadcastTransaction = send
    for (let i = 0; i < 3; i++) { await edit(t.seller, id, {}); await t.seller.round().catch(() => {}); t.now += 60; bitcoin.time = t.now }
    expect(bitcoin.spends.get(`${lock}:0`)).toBeTruthy()
    expect(bitcoin.spends.get(`${lock}:0`)).not.toBe(fallback)
  })

  it('a blocked signed payout shows why it is unsent and never sends the fallback', async () => {
    const t = new Table(w)
    const { id, bitcoin, lock } = await signedPublished(t)
    const fallback = Transaction.fromRaw(hexToBytes((await t.seller.view()).record.fallbacks[lock]!.onchain), { allowUnknownOutputs: true }).id
    t.now = DEADLINE + w.params.exitDelay + 1
    bitcoin.time = t.now
    const send = bitcoin.broadcastTransaction
    bitcoin.broadcastTransaction = async (...txs: string[]) => {
      if (Transaction.fromRaw(hexToBytes(txs[0]!), { allowUnknownOutputs: true }).id === fallback) return send(...txs)
      throw new TypeError('fetch failed')
    }
    for (let i = 0; i < 3; i++) { await edit(t.seller, id, {}); await t.seller.round().catch(() => {}); t.now += 60; bitcoin.time = t.now }
    const rejected = (await t.seller.view()).record
    expect(rejected.fault).toBe('The payout is not sent: the send was rejected. Wait, and this device will try again.')
    expect(bitcoin.spends.get(`${lock}:0`)).toBeUndefined()

    bitcoin.broadcastTransaction = send
    bitcoin.fees.coins = async () => ({ address: 'tb1qfee', balance: 0, confirmed: 0 })
    t.seller.restart()
    for (let i = 0; i < 3; i++) { await edit(t.seller, id, {}); await t.seller.round().catch(() => {}); t.now += 60; bitcoin.time = t.now }
    expect((await t.seller.view()).record.fault).toBe('The payout is not sent: the fee wallet has no confirmed coins. Top up the fee wallet.')
    expect(bitcoin.spends.get(`${lock}:0`)).toBeUndefined()

    const capped = new Table(w)
    const cap = await signedPublished(capped)
    capped.seller.extra = { ...capped.seller.extra, dayFees: 0 }
    capped.seller.restart()
    capped.now = DEADLINE + w.params.exitDelay + 1
    cap.bitcoin.time = capped.now
    const capFallback = Transaction.fromRaw(hexToBytes((await capped.seller.view()).record.fallbacks[cap.lock]!.onchain), { allowUnknownOutputs: true }).id
    for (let i = 0; i < 3; i++) { await edit(capped.seller, cap.id, {}); await capped.seller.round().catch(() => {}); capped.now += 60; cap.bitcoin.time = capped.now }
    expect((await capped.seller.view()).record.fault).toBe('The payout is not sent: the fee is above your cap. Raise the cap.')
    expect(cap.bitcoin.spends.get(`${cap.lock}:0`)).toBeUndefined()
    expect(cap.bitcoin.spends.get(`${cap.lock}:0`)).not.toBe(capFallback)
  })

  it('after a change of the terms, the deadline fallback uses the newest output this device holds', async () => {
    const t = new Table(w)
    const id = await t.lock()
    const lock = await lockOf(t.buyer)
    const bitcoin = new TestBitcoin(t.now)
    for (const phone of [t.buyer, t.seller]) {
      await edit(phone, id, { exit: { v: 1, tip: { txid: lock, vout: 0 }, txs: [{ txid: lock, hex: hexOf(t, lock) }] } })
      phone.extra = { ...phone.extra, exit: { indexer: {} as never, bitcoin: bitcoin as never, fees: bitcoin.fees } }
      phone.restart()
    }
    await t.buyer.desk.propose(id, { amend: { price: 110_000, params: { buyerDeposit: 40_000 } } })
    await t.run(async () => ((await t.seller.view()).trade.proposals.length ?? 0) > 0)
    await t.seller.desk.approve(id, (await t.seller.view()).trade.proposals[0]!.id)
    await t.run(async () => (await t.buyer.view()).trade.agreement?.price === 110_000)
    const seen = await t.buyer.view()
    const newest = (seen.record.place as { txid: string }).txid
    const amended = seen.trade.hash
    const hex = hexOf(t, newest)
    t.operator.online = false
    bitcoin.confirm(newest, hex, { height: bitcoin.height, time: t.now })
    t.operator.unrolled.add(newest)
    await edit(t.buyer, id, { exit: { v: 1, tip: { txid: newest, vout: 0 }, txs: [{ txid: newest, hex }] } })
    t.now = DEADLINE + w.params.exitDelay + 5
    bitcoin.time = t.now
    for (let i = 0; i < 4; i++) { await edit(t.buyer, id, {}); await t.buyer.round().catch(() => {}); bitcoin.mine(); t.now += 60; bitcoin.time = t.now }
    const end = await t.buyer.view()
    expect(end.record.place).toMatchObject({ agreementHash: amended })
    expect(end.record.fault ?? '').not.toContain('not available')
    const fallback = Transaction.fromRaw(hexToBytes(end.record.fallbacks[newest]!.onchain), { allowUnknownOutputs: true }).id
    expect(bitcoin.spends.get(`${newest}:0`)).toBe(fallback)
  })

  it('with only the old copy, the fault says the newest copy is missing', async () => {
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
    await edit(t.buyer, id, { exit: { v: 1, tip: { txid: lock, vout: 0 }, txs: [{ txid: lock, hex: hexOf(t, lock) }] } })
    t.operator.online = false
    await t.buyer.desk.leaveArkade(id, true)
    const { record } = await t.buyer.view()
    expect(sent.length).toBe(0)
    expect(record.fault).toContain('copy of the newest contract output')
    expect(record.leaving).toBeTruthy()
  })
})
