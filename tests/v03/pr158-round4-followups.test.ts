/** Follow-ups for round 4. Each test fails if its rule is broken. */
import { HttpResponseError } from '@arkade-os/sdk'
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
const hexOf = (t: Table, txid: string) => decodePsbt(t.operator.txs.get(txid)!).hex
const lockOf = async (phone: Phone) => (await phone.view()).record.attempts.find(({ txid, signedAt, dead }) => txid && signedAt && !dead)!.txid!
const edit = async (phone: Phone, id: string, change: object) => phone.store.saveTrade({ ...(await phone.store.trade(id))!, lookAt: 0, slowAt: 0, ...change })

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

async function followFixture(t: Table, bitcoin: TestBitcoin) {
  const id = await t.buyer.id()
  const real = t.buyer.parts().service
  t.buyer.extra = {
    ...t.buyer.extra,
    exit: { indexer: indexer as never, bitcoin: bitcoin as never, fees: bitcoin.fees },
    service: () => {
      const inner = real(w.params.operator)
      return Object.assign(Object.create(inner), {
        status: async (...args: Parameters<typeof inner.status>) => {
          const status = await inner.status(...args)
          if (status.kind === 'locked' || status.kind === 'published') return { ...status, coin: { ...status.coin, txid: data.locked } }
          return status
        },
      })
    },
  }
  t.buyer.restart()
  const copy = await saveExit(indexer as never, { txid: data.locked, vout: 0 }, bitcoin)
  const record = (await t.buyer.store.trade(id))!
  record.exit = copy
  record.fallbacks = {}
  record.lookAt = 0
  record.slowAt = 0
  await t.buyer.store.saveTrade(record)
  return { id, copy }
}

async function lockedWithFees(t: Table) {
  const id = await t.lock()
  const bitcoin = new TestBitcoin(t.now)
  const lock = await lockOf(t.buyer)
  const hex = hexOf(t, lock)
  t.buyer.extra = { ...t.buyer.extra, exit: { indexer: {} as never, bitcoin: bitcoin as never, fees: bitcoin.fees } }
  t.buyer.restart()
  await edit(t.buyer, id, { fallbacks: {}, exit: { v: 1, tip: { txid: lock, vout: 0 }, txs: [{ txid: lock, hex }] } })
  return { id, bitcoin, lock, hex }
}

describe('round 4 follow-ups', () => {
  it('a short operator restart after the deadline does not publish on Bitcoin', async () => {
    const t = new Table(w)
    const { id, bitcoin, lock } = await lockedWithFees(t)
    t.operator.online = false
    t.now = DEADLINE + 60
    bitcoin.time = t.now
    await edit(t.buyer, id, {})
    await t.buyer.desk.work(id).catch(() => {})
    t.now += 20
    bitcoin.time = t.now
    await edit(t.buyer, id, {})
    await t.buyer.desk.work(id).catch(() => {})
    expect(bitcoin.mempool.has(lock) || bitcoin.confirmed.has(lock)).toBe(false)
    expect((await t.buyer.view()).record.leaving).toBeUndefined()
  })

  it('the automatic publish stays inside the fallback fee limit, and a user-confirmed leave keeps the defense limit', async () => {
    const t = new Table(w)
    await t.lock()
    const bitcoin = fixtureBitcoin(t.now)
    const { id, copy } = await followFixture(t, bitcoin)
    const first = copy.txs[0]!.txid
    await edit(t.buyer, id, {})
    await t.buyer.desk.work(id)
    t.operator.online = false
    t.now = DEADLINE + 60
    bitcoin.time = t.now
    await edit(t.buyer, id, {})
    await t.buyer.desk.work(id).catch(() => {})
    t.now += 3_600
    bitcoin.time = t.now
    await edit(t.buyer, id, {})
    await t.buyer.desk.work(id).catch(() => {})
    expect(bitcoin.mempool.has(first) || bitcoin.confirmed.has(first)).toBe(false)
    expect((await t.buyer.view()).record.fault).toMatch(/more than the limit allows/)

    const user = new Table(w)
    await user.lock()
    const userBitcoin = fixtureBitcoin(user.now)
    const ready = await followFixture(user, userBitcoin)
    user.now = DEADLINE + 60
    userBitcoin.time = user.now
    await user.buyer.desk.leaveArkade(ready.id, true)
    const userFirst = ready.copy.txs[0]!.txid
    expect(userBitcoin.mempool.has(userFirst) || userBitcoin.confirmed.has(userFirst)).toBe(true)
  })

  it('after a payout confirms, the trade closes and does not keep asking the operator for an exit copy', async () => {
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
    t.now = DEADLINE + w.params.exitDelay + 1
    bitcoin.time = t.now
    await edit(t.seller, id, {})
    await t.seller.round()
    const payout = bitcoin.spends.get(`${lock}:0`)
    expect(payout).toBeTruthy()
    bitcoin.mine()
    await edit(t.seller, id, {})
    await t.seller.round()
    const view = await t.seller.view()
    expect(view.trade.state).toBe('settled')
    expect(view.record.closed).toBe(true)
    expect(view.record.fault ?? '').not.toMatch(/safety copy/)
  })
})
