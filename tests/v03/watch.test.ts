/** The watcher service, with the transactions of a real funded trade on Mutinynet. */
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HttpResponseError, Transaction } from '@arkade-os/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWatchServer } from '../../server/watch/http'
import { openStore } from '../../server/watch/store'
import { Watcher, type FullBitcoin, type Limits, type Source } from '../../server/watch/watcher'
import { planFromCopy, saveExit } from '../../src/ark/bondEscrow1/exit'
import { OPERATOR_PINS } from '../../src/ark/bondEscrow1/pins'
import { decodePsbt } from '../../src/ark/offchain'
import { bytesToHex, hexToBytes } from '../../src/lib/bytes'
import data from './exit-mutinynet.json'
import { AMENDED, LOCKED } from './exit-terms'

// These tests sign many transactions, and the CI machine is slow.
vi.setConfig({ testTimeout: 60_000 })

const read = (hex: string) => Transaction.fromRaw(hexToBytes(hex), { allowUnknownOutputs: true })
const at = (txid: string) => ({ txid, vout: 0 })
const START = 1_800_000_000
const OPERATOR = OPERATOR_PINS.mutinynet[0]!.operatorKey
const DAY = 86_400
const CHAINS = data.chains as Record<string, { txid: string; type: string }[]>
const root = CHAINS[data.locked]!.find(({ type }) => type.endsWith('COMMITMENT'))!.txid
/** Stands for the fee transaction. */
const CHILD = '02000000000101' + '11'.repeat(32) + '00000000' + '00' + 'ffffffff' + '01' + '4a01000000000000' + '04' + '51024e73' + '01' + '00' + '00000000'

let now: number
let dir: string
let onChain: Map<string, boolean>
let online: boolean
let refuse: boolean
let onSend = () => {}
let expiry: number
let asked: number
let looks: string[]
let rates: number[]
let balance: number
let alerts: string[]
/** Outputs that a transaction outside the path spent, such as the operator's sweep. */
let swept: Set<string>
let sweptAt = 1
let store: ReturnType<typeof openStore>
let watcher: Watcher
const psbts = new Map(data.txs.map((psbt) => [decodePsbt(psbt).id, psbt]))

const source = {
  getVtxoChain: async ({ txid }: { txid: string }) => {
    asked++
    if (!CHAINS[txid]) throw new HttpResponseError('Failed', new Response('', { status: 404 }))
    return { chain: CHAINS[txid]!.map((entry) => ({ ...entry, expiresAt: String(expiry), spends: [] })) }
  },
  getVirtualTxs: async (ids: string[]) => ({ txs: ids.map((id) => psbts.get(id)!) }),
} as unknown as Source

const bitcoin = {
  getTxStatus: async (txid: string) => {
    looks.push(txid)
    if (!online) throw new TypeError('fetch failed')
    const confirmed = onChain.get(txid)
    if (confirmed === undefined) throw new HttpResponseError('Failed', new Response('', { status: 404 }))
    return confirmed ? { confirmed, blockHeight: 1, blockTime: 1 } : { confirmed }
  },
  getRawTransaction: async () => hexToBytes(data.batch),
  getTxOutspends: async (txid: string) => Array.from({ length: 200 }, (_, vout) => ({ spent: swept.has(txid) || swept.has(`${txid}:${vout}`), status: { block_height: sweptAt } })),
  getChainTip: async () => ({ height: 100, time: now, hash: '' }),
  getFeeRate: async () => 2,
  broadcastTransaction: async (parent: string) => {
    onSend()
    if (refuse) throw new Error('mempool full')
    const { id } = read(parent)
    for (let i = 0; i < read(parent).inputsLength; i++) expect(onChain.get(bytesToHex(read(parent).getInput(i).txid!)), 'parent confirmed').toBe(true)
    if (!onChain.has(id)) onChain.set(id, false)
    return id
  },
} as unknown as FullBitcoin

const LIMITS: Limits = { interval: 300, dayFees: 100_000, minValue: 1_000, maxTrades: 10, maxPath: 400, walletLow: 1_000, walletHigh: 50_000 }
const open = (limits: Partial<Limits> = {}) => {
  store = openStore(dir)
  watcher = new Watcher({
    store, source, bitcoin, limits: { ...LIMITS, ...limits }, operators: [OPERATOR], clock: () => now, tell: (text) => alerts.push(text),
    wallet: { bumpAnchor: async (hex, rate) => { rates.push(rate); return [hex, CHILD] }, getBalance: async () => balance },
  })
  return watcher
}
const mine = () => { for (const txid of onChain.keys()) onChain.set(txid, true); now += 60 }
const paid = () => [...store.trades.values()].flatMap((trade) => Object.values(trade.paid)).reduce((sum, sats) => sum + sats, 0)
/** Another person publishes the path up to `txid`. */
const attack = async (txid: string) => { for (const tx of (await saveExit(source, at(txid), bitcoin)).txs) onChain.set(tx.txid, true) }
const later = async (seconds = LIMITS.interval) => { now += seconds; await watcher.tick() }

beforeEach(() => {
  now = START
  dir = mkdtempSync(join(tmpdir(), 'watch-'))
  onChain = new Map([[root, true]])
  online = true
  refuse = false
  onSend = () => {}
  expiry = START + 40 * DAY
  asked = 0
  looks = []
  rates = []
  balance = 10_000
  alerts = []
  swept = new Set()
  sweptAt = 1
  open({ dayFees: 1e9 })
})

describe('the plan from the path alone', () => {
  it('finds every older contract output, and the value of the trade', async () => {
    const plan = async (txid: string) => planFromCopy(await saveExit(source, at(txid), bitcoin))
    const total = Number(decodePsbt(psbts.get(data.locked)!).getOutput(0).amount)
    expect(await plan(data.locked)).toMatchObject({ replaced: [], value: total })
    expect(await plan(data.amended)).toMatchObject({ replaced: [data.locked] })
    const settled = await plan(data.paid)
    expect([...settled.replaced].sort()).toEqual([data.locked, data.amended].sort())
    const total2 = Number(decodePsbt(psbts.get(data.amended)!).getOutput(0).amount)
    expect(settled.value).toBe(total2)
    // A settlement can pay an output that is much smaller than the trade. Output 1 stands for that here.
    expect(planFromCopy({ ...settled.copy, tip: { txid: data.paid, vout: 1 } }).value).toBe(total2)
  })
})

describe('watch', () => {
  it('is quiet, and looks again at each interval', async () => {
    await watcher.add(at(data.paid), AMENDED)
    await watcher.tick()
    looks = []
    await later(60)
    expect(looks).toEqual([])
    await later()
    expect(looks.length).toBeGreaterThan(0)
    expect(rates).toEqual([])
    expect(alerts).toEqual([])
    expect(watcher.health()).toMatchObject({ ok: true, trades: 1, late: 0, wallet: 'ok' })
  })

  it('publishes the full path to the settlement when an older contract output comes back', async () => {
    await watcher.add(at(data.paid), AMENDED)
    await watcher.tick()
    await attack(data.locked)
    now += 300
    for (let i = 0; i < 20; i++) { await watcher.tick(); mine() }
    expect(onChain.get(data.paid)).toBe(true)
    expect(alerts.at(-1)).toContain('is safe on Bitcoin')
    expect(new Set(alerts).size).toBe(alerts.length)
    expect(paid()).toBe(store.spends.reduce((sum, { sats }) => sum + sats, 0))
  })

  it('answers a checkpoint', async () => {
    await watcher.add(at(data.amended), AMENDED)
    const { txs } = store.trades.values().next().value!.plan.copy
    const checkpoint = txs.find(({ hex }) => read(hex).getInput(0).finalScriptWitness!.length > 1)!
    for (const { txid } of txs) { onChain.set(txid, true); if (txid === checkpoint.txid) break }
    await watcher.tick()
    expect(rates).toHaveLength(1)
  })

  it('continues after a restart in the middle, and keeps the fee record', async () => {
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    await watcher.tick()
    mine()
    const before = paid()
    expect(before).toBeGreaterThan(0)
    open({ dayFees: 1e9 })
    expect(paid()).toBe(before)
    for (let i = 0; i < 20; i++) { await watcher.tick(); mine() }
    expect(onChain.get(data.paid)).toBe(true)
  })

  it('does not need the operator after the first request', async () => {
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    const before = asked
    open({ dayFees: 1e9 })
    for (let i = 0; i < 20; i++) { await watcher.tick(); mine() }
    expect(onChain.get(data.paid)).toBe(true)
    expect(asked).toBe(before)
  })

  it('does not pay two times when two requests cover the same trade', async () => {
    await watcher.add(at(data.amended), AMENDED)
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    for (let i = 0; i < 20; i++) {
      const sent = rates.length
      await watcher.tick()
      expect(rates.length - sent).toBeLessThanOrEqual(1)
      mine()
    }
    expect(onChain.get(data.paid)).toBe(true)
  })

  it('pays a higher fee when a step waits for one hour', async () => {
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    await watcher.tick()
    await later(1_800)
    expect(rates).toEqual([2])
    await later(1_800)
    expect(rates).toEqual([2, 3])
    await later(3_600)
    expect(rates).toEqual([2, 3, 4.5])
    // Only the largest fee of a step is real, so the total counts it one time.
    expect(Object.keys(store.trades.values().next().value!.paid)).toHaveLength(1)
    expect(paid()).toBe(store.spends.reduce((sum, { sats }) => sum + sats, 0))
  })

  it('raises the fee again after five minutes if Bitcoin refuses it, but not for a network fault', async () => {
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    await watcher.tick()
    refuse = true
    await later(3_600)
    await later(300)
    await later(300)
    expect(rates).toEqual([2, 3, 4.5, 6.75])
    expect(alerts.join()).toContain('Bitcoin refused the fee')
    onSend = () => { throw new TypeError('fetch failed') }
    await later(300)
    await later(3_600)
    // The rate before the fault, and not more.
    expect(rates.slice(4)).toEqual([10.125, 10.125])
    onSend = () => {}
    refuse = false
    await later(3_600)
    // A new step starts again with the estimate.
    mine()
    await later(300)
    expect(rates.at(-1)).toBe(2)
  })

  it('raises the first fee of a step too, and stays below the limit of the trade', async () => {
    open({ dayFees: 1e9 })
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    refuse = true
    for (let i = 0; i < 40; i++) await later(300)
    expect(rates.slice(0, 3)).toEqual([2, 3, 4.5])
    // The limit of the trade: the first step can use what the later steps do not need.
    expect(Math.max(...rates)).toBeGreaterThan(15)
    expect(Math.max(...rates)).toBeLessThan(30)
    expect([paid(), store.spends]).toEqual([0, []])
  })

  it('bids at once what Bitcoin asks for, and uses the money of the later steps only after one day', async () => {
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    onSend = () => { throw new Error('Package rejected (x) \u2014 y: insufficient fee, rejecting replacement z, less fees than conflicting txs; 0.00000001 < 0.00004000') }
    await watcher.tick()
    await later(300)
    expect(rates[0]).toBe(2)
    expect(rates[1]).toBeGreaterThan(10)
    for (let i = 0; i < 280; i++) await later(300)
    const early = Math.max(...rates)
    for (let i = 0; i < 20; i++) await later(300)
    expect(Math.max(...rates)).toBeGreaterThan(early)
    expect(paid()).toBe(0)
  }, 60_000)

  it('a refused fee does not remove other spends of the same second', async () => {
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    store.saveSpends([{ at: now, sats: 70 }])
    refuse = true
    await watcher.tick()
    expect(rates).toHaveLength(1)
    expect(store.spends).toEqual([{ at: now, sats: 70 }])
  })

  it('saves the fee on disk before it sends', async () => {
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    let saved: unknown[] = []
    onSend = () => { saved = [readFileSync(join(dir, 'trades', `${data.paid}-0.json`), 'utf8'), readFileSync(join(dir, 'spends.json'), 'utf8')].map((text) => JSON.parse(text)) }
    await watcher.tick()
    expect(saved).toMatchObject([{ paid: store.trades.values().next().value!.paid }, [{ sats: paid() }]])
    expect(paid()).toBeGreaterThan(0)
  })

  it('ends after 35 days or more, when the operator swept the coins', async () => {
    expiry = START + 1
    expect((await watcher.add(at(data.paid), AMENDED)).until).toBe(START + 35 * DAY)
    swept.add(root)
    await later(34 * DAY)
    expect(store.trades.size).toBe(1)
    await later(DAY + 1)
    expect(store.trades.size).toBe(0)
    expect(readdirSync(join(dir, 'trades'))).toEqual([])
  })

  it('continues after the expiry while the operator did not sweep, or while Bitcoin does not answer', async () => {
    const { until } = await watcher.add(at(data.paid), AMENDED)
    now = until + 1
    await watcher.tick()
    expect(store.trades.size).toBe(1)
    swept.add(root)
    online = false
    await later()
    expect(store.trades.size).toBe(1)
    online = true
    // The sweep has five confirmations, and then six.
    sweptAt = 96
    await later()
    expect(store.trades.size).toBe(1)
    sweptAt = 95
    await later()
    expect(store.trades.size).toBe(0)
  })

  it('ends after the expiry when the settlement is on Bitcoin', async () => {
    const { until } = await watcher.add(at(data.paid), AMENDED)
    await attack(data.paid)
    await later()
    expect(store.trades.size).toBe(1)
    now = until + 1
    await watcher.tick()
    expect(store.trades.size).toBe(0)
  })

})

describe('only trades', () => {
  it('accepts a new lock with its terms, and refuses it with others or without them', async () => {
    await expect(watcher.add(at(data.locked))).rejects.toMatchObject({ status: 400 })
    for (const wrong of [{ buyer: LOCKED.seller }, { deadline: LOCKED.deadline + 1 }, { exitDelay: 4096 }]) {
      await expect(watcher.add(at(data.locked), { ...LOCKED, ...wrong })).rejects.toMatchObject({ status: 400 })
    }
    expect(store.trades.size).toBe(0)
    await watcher.add(at(data.locked), LOCKED)
    expect(store.trades.size).toBe(1)
  })

  it('needs terms also for an amendment and a settlement, and accepts those of the output that they spend', async () => {
    for (const txid of [data.amended, data.paid]) {
      await expect(watcher.add(at(txid))).rejects.toMatchObject({ status: 400 })
      await expect(watcher.add(at(txid), { ...AMENDED, deadline: AMENDED.deadline + 1 })).rejects.toMatchObject({ status: 400 })
    }
    // The lock is two steps before the settlement.
    await expect(watcher.add(at(data.paid), LOCKED)).rejects.toMatchObject({ status: 400 })
    await watcher.add(at(data.amended), LOCKED)
    await watcher.add(at(data.paid), AMENDED)
    expect(store.trades.size).toBe(2)
  })

  it('refuses a contract of an operator that is not pinned', async () => {
    const other = new Watcher({ store, source, bitcoin, limits: LIMITS, operators: ['ab'.repeat(32)], clock: () => now, tell: () => {}, wallet: { bumpAnchor: async (hex) => [hex, CHILD], getBalance: async () => balance } })
    await expect(other.add(at(data.paid), AMENDED)).rejects.toMatchObject({ status: 400 })
    await expect(other.add(at(data.locked), LOCKED)).rejects.toMatchObject({ status: 400 })
  })
})

describe('limits', () => {
  it('stops at the day limit for all trades together, tells the owner, and continues the next day', async () => {
    open({ dayFees: 700 })
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    for (let i = 0; i < 30; i++) { await watcher.tick(); mine() }
    expect(paid()).toBeLessThanOrEqual(700)
    expect(onChain.has(data.paid)).toBe(false)
    expect(alerts.at(-1)).toContain('needs help')
  })

  it('counts what other trades paid on the same day, also after a restart', async () => {
    store.saveSpends([{ at: START - 100, sats: 100_000 }])
    open()
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    await watcher.tick()
    expect(rates).toEqual([])
    now += DAY
    await watcher.tick()
    expect(rates).toHaveLength(1)
  })

  it('never spends more than half of the trade value', async () => {
    await watcher.add(at(data.paid), AMENDED)
    const trade = store.trades.values().next().value!
    trade.plan.value = 400
    await attack(data.locked)
    for (let i = 0; i < 20; i++) { await watcher.tick(); mine() }
    expect(paid()).toBeLessThanOrEqual(200)
  })

  it('counts a fee of today one time, so the day limit is enough for one full defense', async () => {
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    for (let i = 0; i < 20; i++) { await watcher.tick(); mine() }
    const cost = paid()
    const first = [...onChain.keys()]
    store.saveTrade(`${data.paid}-0`, null)
    store.saveSpends([])
    onChain = new Map([[root, true]])
    open({ dayFees: cost })
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    for (let i = 0; i < 20; i++) { await watcher.tick(); mine() }
    expect([...onChain.keys()]).toEqual(first)
    expect(paid()).toBe(cost)
  })

  it('does not go above the limit with a higher fee', async () => {
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    await watcher.tick()
    const trade = store.trades.values().next().value!
    trade.plan.value = paid() * 2
    const before = paid()
    await later(3_600)
    expect(paid()).toBe(before)
    expect(alerts.at(-1)).toContain('needs help')
  })

  it('does not go above the day limit with a higher fee', async () => {
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    await watcher.tick()
    const before = paid()
    open({ dayFees: before })
    await later(3_600)
    expect(paid()).toBe(before)
  })

  it('refuses a coin with a long history', async () => {
    open({ maxPath: 3 })
    await expect(watcher.add(at(data.paid), AMENDED)).rejects.toMatchObject({ status: 400 })
  })

  it('refuses a small trade, and more trades than the maximum', async () => {
    open({ minValue: 1e9 })
    await expect(watcher.add(at(data.paid), AMENDED)).rejects.toMatchObject({ status: 400 })
    open({ maxTrades: 1 })
    await watcher.add(at(data.locked), LOCKED)
    await expect(watcher.add(at(data.paid), AMENDED)).rejects.toMatchObject({ status: 503 })
    await expect(watcher.add(at(data.locked), LOCKED)).resolves.toBeTruthy()
  })
})

describe('faults', () => {
  it('stays silent for one fault, reports a long one, and is not healthy', async () => {
    await watcher.add(at(data.paid), AMENDED)
    await watcher.tick()
    online = false
    await later()
    expect(alerts).toEqual([])
    await later()
    await later()
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toContain('cannot be checked')
    expect(watcher.health().ok).toBe(false)
    online = true
    await later()
    expect(watcher.health().ok).toBe(true)
  })

  it('reports a fault at once while a defense is in progress', async () => {
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    await watcher.tick()
    online = false
    await later(60)
    expect(alerts.at(-1)).toContain('cannot be checked')
  })

  it('reports a transaction that Bitcoin refuses, and tries again', async () => {
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    refuse = true
    await watcher.tick()
    await later(601)
    expect(alerts.join()).toContain('Bitcoin refused the fee')
    refuse = false
    await later(300)
    expect([...onChain.values()].filter((confirmed) => !confirmed)).toHaveLength(1)
  })

  it('one damaged file does not stop the other trades, and is not healthy', async () => {
    await watcher.add(at(data.locked), LOCKED)
    await watcher.add(at(data.paid), AMENDED)
    writeFileSync(join(dir, 'trades', `${data.locked}-0.json`), '{"plan":')
    open()
    expect(store.trades.size).toBe(1)
    expect(store.damaged).toHaveLength(1)
  })

  it('is not healthy if the rounds stop, or if the fee wallet is low', async () => {
    await watcher.tick()
    expect(watcher.health().ok).toBe(true)
    now += 301
    expect(watcher.health().ok).toBe(false)
    balance = 10
    await watcher.tick()
    await watcher.tick()
    expect(watcher.health()).toMatchObject({ ok: false, wallet: 'low' })
    expect(alerts).toHaveLength(1)
    balance = 60_000
    await watcher.tick()
    expect(alerts.at(-1)).toContain('Withdraw the rest')
  })
})

describe('the web address', () => {
  let close = () => {}
  afterEach(() => close())
  const start = async () => {
    const server = createWatchServer(watcher, store.damaged)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    close = () => { server.closeAllConnections(); server.close() }
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/watch/v1`
    const post = (body: unknown, from = '9.9.9.9') => fetch(`${url}/trades`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'x-forwarded-for': from } })
    return { url, post }
  }

  it('starts a watch, and a repeat asks the operator nothing', async () => {
    const { post } = await start()
    const response = await post({ ...at(data.paid), terms: AMENDED })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ watching: true, until: expiry })
    const before = asked
    expect((await post({ ...at(data.paid), terms: AMENDED })).status).toBe(200)
    expect(asked).toBe(before)
    expect(JSON.parse(readFileSync(join(dir, 'trades', `${data.paid}-0.json`), 'utf8')).plan.copy.tip.txid).toBe(data.paid)
  })

  it('reads the terms of a new lock, and refuses terms that are not valid', async () => {
    const { post } = await start()
    for (const terms of [null, {}, { ...LOCKED, buyer: 'zz' }, { ...LOCKED, deadline: 5 }, { ...LOCKED, deadline: 2 ** 40 }, { ...LOCKED, exitDelay: 0 }, { ...LOCKED, exitDelay: '2048' }]) {
      expect((await post({ ...at(data.locked), terms })).status).toBe(400)
    }
    expect((await post({ ...at(data.locked), terms: LOCKED })).status).toBe(200)
  })

  it.each([
    ['text', 'x'], ['no vout', { txid: data.paid }], ['a path', { txid: '../'.repeat(21) + 'a', vout: 0 }], ['a negative vout', { txid: data.paid, vout: -1 }], ['null', null],
  ])('refuses %s', async (_, body) => {
    const { post } = await start()
    expect((await post(body)).status).toBe(400)
    expect(store.trades.size).toBe(0)
  })

  it('refuses a large request, an unknown output and too many requests', async () => {
    const { post, url } = await start()
    expect((await post('x'.repeat(600))).status).toBe(413)
    expect((await post(at('ab'.repeat(32)))).status).toBe(502)
    for (let i = 0; i < 60; i++) await post('x', '1.1.1.1')
    expect((await post({ ...at(data.paid), terms: AMENDED }, '1.1.1.1')).status).toBe(429)
    // A client can add entries before the last one, but not change the last one.
    expect((await post({ ...at(data.paid), terms: AMENDED }, '7.7.7.7, 1.1.1.1')).status).toBe(429)
    expect((await post({ ...at(data.paid), terms: AMENDED }, '2.2.2.2')).status).toBe(200)
    expect((await fetch(`${url}/trades`)).status).toBe(405)
  })

  it('refuses more work than it can do', async () => {
    let finish = () => {}
    watcher.add = () => new Promise((resolve) => { finish = () => resolve({ until: 1 }) })
    const { post } = await start()
    const all = Array.from({ length: 21 }, () => post({ ...at(data.paid), terms: AMENDED }))
    expect((await Promise.race(all)).status).toBe(503)
    const timer = setInterval(() => finish(), 1)
    expect((await Promise.all(all)).filter(({ status }) => status === 200)).toHaveLength(20)
    clearInterval(timer)
  })

  it('is not healthy with a damaged file', async () => {
    store.damaged.push('x')
    await watcher.tick()
    const { url } = await start()
    expect((await fetch(`${url}/health`)).status).toBe(503)
  })

  it('shows its health, and no trades', async () => {
    const { url } = await start()
    expect((await fetch(`${url}/health`)).status).toBe(503)
    await watcher.tick()
    const response = await fetch(`${url}/health`)
    expect(response.status).toBe(200)
    expect(Object.keys(await response.json() as object).sort()).toEqual(['checkedAt', 'damaged', 'late', 'ok', 'trades', 'wallet'])
  })
})
