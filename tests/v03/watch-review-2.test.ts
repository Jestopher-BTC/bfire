/** Grok's adversarial tests for the review of PR #151 (merge 2235164). Harness copied from tests/v03/watch-review.test.ts. The chain tip is at height 100, so that a confirmed transaction is final. Tests marked "check (passes)" are confirmations; every other test fails on 2235164. */
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HttpResponseError, Transaction } from '@arkade-os/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWatchServer } from '../../server/watch/http'
import { openStore } from '../../server/watch/store'
import { Watcher, type FullBitcoin, type Limits, type Source } from '../../server/watch/watcher'
import { exitIsOver, planFromCopy, saveExit } from '../../src/ark/bondEscrow1/exit'
import { MultisigTapscript } from '@arkade-os/sdk'
import { schnorr } from '@noble/curves/secp256k1.js'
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


const tradeNow = () => store.trades.values().next().value!
const key = () => schnorr.getPublicKey(schnorr.utils.randomSecretKey())

describe('review of #151', () => {
  it('P1: escalates the fee when its replacement of a pinned next transaction is refused', async () => {
    // The old contract output is confirmed, so the watcher must publish the newer path. The attacker sends the next
    // transaction of that path first, with a 1,000 vB TRUC child at a rate just under what confirms. BIP 125 rule 3 then
    // needs our child to pay more in absolute fees than the attacker's child, here a rate of 20 sat/vB or more on our
    // ~300 vB package. Each refused replacement must raise the rate, or the defense never confirms.
    let lastParent = ''
    let lastRate = 0
    const NEED = 20
    const pinned = new Set<string>()
    watcher = new Watcher({ store, source, bitcoin, limits: { ...LIMITS, dayFees: 1e9 }, operators: [OPERATOR], clock: () => now, tell: (text) => alerts.push(text),
      wallet: { bumpAnchor: async (hex, rate) => { rates.push(rate); lastParent = read(hex).id; lastRate = rate; return [hex, CHILD] }, getBalance: async () => balance } })
    onSend = () => { refuse = pinned.has(lastParent) && lastRate < NEED }
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    const next = tradeNow().plan.copy.txs.find(({ txid }) => !onChain.has(txid))!
    onChain.set(next.txid, false)
    pinned.add(next.txid)
    // Two days without a block for the pinned transaction: 48 hourly retries.
    for (let i = 0; i < 48; i++) await later(3_600)
    expect(rates.length).toBeGreaterThan(10)
    // Today every retry uses the estimate (2 sat/vB): a refused replacement never raises trade.waiting.rate.
    expect(Math.max(...rates)).toBeGreaterThanOrEqual(NEED)
  })

  it('P2: does not end the watch while the newest output is only in the mempool', async () => {
    expiry = START + 1
    const { until } = await watcher.add(at(data.paid), AMENDED)
    now = until - 600
    await attack(data.locked)
    await watcher.tick()
    for (let i = 0; i < 10 && !onChain.has(data.paid); i++) { mine(); await watcher.tick() }
    // Our own settlement transaction is sent, but no block has it yet.
    expect(onChain.get(data.paid)).toBe(false)
    now = until + 60
    await watcher.tick()
    // Today exitIsOver counts a mempool transaction as "sent", so the watch ends here. If the settlement then stays
    // unconfirmed (low estimate, or pinned as in P1), nobody re-bumps it, and the attacker's old fallback can replace the
    // unconfirmed amendment checkpoint after deadline + exitDelay.
    expect(store.trades.size).toBe(1)
  })

  it('P2b: exitIsOver is false when the whole path is unconfirmed', async () => {
    await watcher.add(at(data.paid), AMENDED)
    const { copy } = tradeNow().plan
    for (const { txid } of copy.txs) onChain.set(txid, false)
    expect(await exitIsOver(copy, bitcoin)).toBe(false)
  })

  it('P3: without terms, refuses a path whose spent output is not a bond-escrow contract', () => {
    // A 4-of-4 with the pinned operator in third place. No bond-escrow leaf has four keys, but assertTrade only reads the
    // third key of the leaf that the parent of the tip spent. Arkade accepts custom scripts with the operator in them.
    const script = MultisigTapscript.encode({ pubkeys: [key(), key(), hexToBytes(OPERATOR), key()] }).script
    const witness = [new Uint8Array(64), script, new Uint8Array(33).fill(0xc0, 0, 1)]
    const p2tr = (k: Uint8Array) => Uint8Array.from([0x51, 0x20, ...k])
    const parent = new Transaction({ version: 3, allowUnknownOutputs: true, allowUnknownInputs: true })
    parent.addOutput({ script: p2tr(key()), amount: 50_000n })
    parent.addInput({ txid: hexToBytes('22'.repeat(32)), index: 0, finalScriptWitness: witness })
    const last = new Transaction({ version: 3, allowUnknownOutputs: true, allowUnknownInputs: true })
    last.addOutput({ script: p2tr(key()), amount: 50_000n })
    last.addInput({ txid: hexToBytes(parent.id), index: 0, finalScriptWitness: [new Uint8Array(64), MultisigTapscript.encode({ pubkeys: [key(), hexToBytes(OPERATOR)] }).script, new Uint8Array(33)] })
    const copy = { v: 1 as const, tip: at(last.id), txs: [{ txid: parent.id, hex: parent.hex }, { txid: last.id, hex: last.hex }] }
    expect(() => (watcher as unknown as { assertTrade(c: typeof copy): void }).assertTrade(copy)).toThrow()
  })

  it('check (passes): N3b with strict ends. Four transactions remain, the settlement confirms, then the watch ends', async () => {
    expiry = START + 1
    const { until } = await watcher.add(at(data.paid), AMENDED)
    now = until - 600
    await attack(data.locked)
    const remaining = tradeNow().plan.copy.txs.filter(({ txid }) => !onChain.has(txid)).length
    expect(remaining).toBe(4)
    await watcher.tick()
    mine()
    now = until + 1
    await watcher.tick()
    expect(store.trades.size).toBe(1)
    let rounds = 1
    while (!onChain.get(data.paid) && rounds < 20) { mine(); await watcher.tick(); rounds++ }
    expect(onChain.get(data.paid)).toBe(true)
    expect(rounds).toBe(4)
    await later()
    expect(store.trades.size).toBe(0)
  })
})
