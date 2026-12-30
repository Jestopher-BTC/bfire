/**
 * Grok's adversarial tests for the review of PR #148 (the watcher). Each one failed on c3ad58f, unless marked as a check
 * that passes. Two changes: the watcher now needs the pinned operator keys, and N3b runs until the settlement is on
 * Bitcoin. Four transactions remain there, one for each block, so one more round was not sufficient. The chain tip is
 * at height 100, so that a confirmed transaction is final.
 */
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
import { AMENDED } from './exit-terms'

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
let feeRate = 2
let expiry: number
let asked: number
let looks: string[]
let rates: number[]
let balance: number
let alerts: string[]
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
  getTxOutspends: async () => [{ spent: false }],
  getChainTip: async () => ({ height: 100, time: now, hash: '' }),
  getFeeRate: async () => feeRate,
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
  feeRate = 2
  open({ dayFees: 1e9 })
})
const locked = CHAINS[data.locked]!
/** A plain Arkade coin from before the lock: a trader's own funding output, not a contract output. */
const plainTxid = locked.find(({ type }, i) => i > 0 && type.endsWith('ARK'))!.txid
const plainChain = locked.slice(locked.findIndex(({ txid }) => txid === plainTxid))
const plainSource = {
  getVtxoChain: async ({ txid }: { txid: string }) => {
    if (txid === plainTxid) return { chain: plainChain.map((entry) => ({ ...entry, expiresAt: String(expiry), spends: [] })) }
    return source.getVtxoChain({ txid, vout: 0 } as never)
  },
  getVirtualTxs: source.getVirtualTxs,
} as unknown as Source

describe('review of #148', () => {
  it('N1: refuses an output that is not a bond-escrow contract output or a settlement of one', async () => {
    const plain = new Watcher({ store, source: plainSource, bitcoin, limits: LIMITS, operators: [OPERATOR], clock: () => now, tell: (text) => alerts.push(text),
      wallet: { bumpAnchor: async (hex, rate) => { rates.push(rate); return [hex, CHILD] }, getBalance: async () => balance } })
    const value = Number(decodePsbt(psbts.get(plainTxid)!).getOutput(0).amount)
    expect(value).toBeGreaterThanOrEqual(LIMITS.minValue)
    // Today any Arkade coin of 1,000 sats or more takes a slot for at least 35 days, and the watcher pays for its exit.
    await expect(plain.add(at(plainTxid))).rejects.toThrow()
  })

  it('N2: does not pay to confirm a transaction that someone else sent with a low fee', async () => {
    await watcher.add(at(data.amended), AMENDED)
    const { txs } = store.trades.values().next().value!.plan.copy
    const checkpoint = txs.find(({ hex }) => read(hex).getInput(0).finalScriptWitness!.length > 1)!
    // The attacker confirms the path up to the checkpoint, and leaves the checkpoint in the mempool with a tiny fee.
    for (const { txid } of txs) { if (txid === checkpoint.txid) { onChain.set(txid, false); break } onChain.set(txid, true) }
    feeRate = 50
    const bumped: string[] = []
    open({ dayFees: 1e9 })
    const wallet = { bumpAnchor: async (hex: string, rate: number) => { rates.push(rate); bumped.push(read(hex).id); return [hex, CHILD] as [string, string] }, getBalance: async () => balance }
    watcher = new Watcher({ store, source, bitcoin, limits: LIMITS, operators: [OPERATOR], clock: () => now, tell: (text) => alerts.push(text), wallet })
    await watcher.tick()
    expect(rates).toEqual([])
    await later(3_600)
    // What it paid for is the attacker's checkpoint itself.
    expect(bumped).not.toContain(checkpoint.txid)
    // The timelocks start only when the checkpoint confirms, so there is nothing to pay for yet.
    // Today the watcher bumps the attacker's own checkpoint package at the full rate, from its fee wallet.
    expect(rates).toEqual([])
    expect(paid()).toBe(0)
  })

  it('N3: keeps watching after the expiry while a part of the path is already on Bitcoin', async () => {
    expiry = START + 1
    const { until } = await watcher.add(at(data.paid), AMENDED)
    await watcher.tick()
    // Before the expiry, the attacker publishes only the tree branch. No checkpoint, so the watcher does nothing, and
    // the operator can no longer sweep this branch.
    const { txs } = store.trades.values().next().value!.plan.copy
    for (const { txid, hex } of txs) { if (read(hex).getInput(0).finalScriptWitness?.length !== 1 && txid !== root) break; onChain.set(txid, true) }
    now = until + 1
    await watcher.tick()
    // After the watch ends, the attacker publishes the rest of the old contract path. Nobody defends it.
    await attack(data.locked)
    await later()
    expect(store.trades.size).toBe(1)
    expect(rates.length).toBeGreaterThan(0)
  })

  it('N3b: does not drop a defense in progress at the end of the watch', async () => {
    expiry = START + 1
    const { until } = await watcher.add(at(data.paid), AMENDED)
    now = until - 600
    await attack(data.locked)
    await watcher.tick()
    expect(rates.length).toBe(1)
    mine()
    now = until + 1
    await watcher.tick()
    expect(store.trades.size).toBe(1)
    for (let i = 0; i < 10; i++) { mine(); await watcher.tick() }
    expect(onChain.get(data.paid)).toBe(true)
  })

  it('check (passes): the #145 fee total is fixed, the whole defense stays under half of the trade value at 1,000 sat/vB', async () => {
    feeRate = 1_000
    await watcher.add(at(data.paid), AMENDED)
    const trade = store.trades.values().next().value!
    const cap = trade.plan.value * 0.5
    await attack(data.locked)
    for (let i = 0; i < 40; i++) { await watcher.tick(); mine(); now += 3_600 }
    expect(paid()).toBeGreaterThan(0)
    expect(paid()).toBeLessThanOrEqual(cap)
    expect(store.spends.reduce((sum, { sats }) => sum + sats, 0)).toBe(paid())
  })

  it('check (passes): the day limit survives a restart', async () => {
    open({ dayFees: 3_000 })
    feeRate = 1_000
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    for (let i = 0; i < 10; i++) { await watcher.tick(); mine(); now += 600 }
    const first = paid()
    open({ dayFees: 3_000 })
    for (let i = 0; i < 10; i++) { await watcher.tick(); mine(); now += 600 }
    expect(store.spends.filter(({ at }) => at > now - DAY).reduce((sum, { sats }) => sum + sats, 0)).toBeLessThanOrEqual(3_000)
    expect(paid()).toBeGreaterThanOrEqual(first)
  })

  it('N4: the service does not run as deploy, the login that agents and other services use', () => {
    const unit = readFileSync(join(__dirname, '../../deploy/bfire-watch.service'), 'utf8')
    expect(unit).not.toMatch(/^User=deploy$/m)
  })

  it('N5: Caddy forwards only the trade request, not the health details, to the public', () => {
    const snippet = readFileSync(join(__dirname, '../../deploy/Caddyfile.bfire-watch.snippet'), 'utf8')
    expect(snippet).not.toMatch(/handle \/watch\/v1\/\*/)
  })
})
