/** Grok's adversarial tests for the review of PR #153. Six of them failed on 1c329d2. One change: the watcher now always needs the contract terms. */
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


// ---- #153 review ----
const vs = (hex: string) => Math.ceil((read(hex).toBytes(true, false).length * 3 + hex.length / 2) / 4)
const CHILD_VB = 155
/** Fee wallet errors and explorer faults, as the SDK throws them. */
const http503 = () => new HttpResponseError('Failed to broadcast package', new Response('', { status: 503, statusText: 'Service Unavailable' }))
const spentToday = () => store.spends.reduce((sum, { sats }) => sum + sats, 0)

describe('review of #153', () => {
  it('numbers (passes): path sizes, budget and the rate needed to replace a 1,000 vB TRUC pin', async () => {
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    const { plan } = tradeNow()
    const remaining = plan.copy.txs.filter(({ txid }) => !onChain.has(txid))
    const sizes = remaining.map(({ hex }) => vs(hex))
    const budget = plan.value * 0.5
    const later = sizes.slice(1).reduce((s, v) => s + v + CHILD_VB, 0)
    const first = sizes[0]! + CHILD_VB
    const urgentMax = Math.min(1000, (budget - later) / first)
    const normalMax = Math.min(1000, budget / (first + later))
    // To replace a pin, our child must pay more in total than the attacker's 1,000 vB child (BIP 125 rule 3) plus the
    // incremental relay fee for our own size (rule 4). Pin rate a over (P + 1,000) vB versus ours over (P + 155) vB.
    const factor = (sizes[0]! + 1000) / first
    expect(remaining.length).toBe(4)
  })

  it('F1: an explorer fault (HTTP 503) during the broadcast does not raise the fee', async () => {
    // No attacker and no pin. The explorer answers 503 for one hour, then works. The estimate stays at 2 sat/vB.
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    const t0 = now
    onSend = () => { if (now < t0 + 3_600) throw http503() }
    await watcher.tick()
    for (let i = 0; i < 16; i++) await later(300)
    const published = rates.at(-1)!
    // Today each fault counts as a refusal: floor x1.5 every 5 minutes, then the "urgent" rule spends the whole limit.
    expect(published).toBeLessThanOrEqual(3)
  })

  it('F1b: a fee wallet error (no free confirmed coin) does not raise the fee', async () => {
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    const t0 = now
    let calls = 0
    watcher = new Watcher({ store, source, bitcoin, limits: { ...LIMITS, dayFees: 1e9 }, operators: [OPERATOR], clock: () => now, tell: (text) => alerts.push(text),
      wallet: { bumpAnchor: async (hex, rate) => { calls++; rates.push(rate); if (now < t0 + 3_600) throw new Error('Insufficient funds'); return [hex, CHILD] }, getBalance: async () => balance } })
    await watcher.tick()
    for (let i = 0; i < 16; i++) await later(300)
    expect(calls).toBeGreaterThan(5)
    expect(rates.at(-1)!).toBeLessThanOrEqual(3)
  })

  it('F2: a raised fee for one step does not carry over to the next step', async () => {
    // The attacker pins the first remaining step. Three of our replacements are refused (2, 3, 4.5 sat/vB), so the floor
    // is 6.75. Then the attacker's own pin confirms. The next step was never refused, so it should go at the estimate (2).
    let lastParent = ''
    const pinned = new Set<string>()
    watcher = new Watcher({ store, source, bitcoin, limits: { ...LIMITS, dayFees: 1e9 }, operators: [OPERATOR], clock: () => now, tell: (text) => alerts.push(text),
      wallet: { bumpAnchor: async (hex, rate) => { rates.push(rate); lastParent = read(hex).id; return [hex, CHILD] }, getBalance: async () => balance } })
    onSend = () => { refuse = pinned.has(lastParent) }
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    const first = tradeNow().plan.copy.txs.find(({ txid }) => !onChain.has(txid))!
    onChain.set(first.txid, false)
    pinned.add(first.txid)
    for (let i = 0; i < 24 && rates.length < 3; i++) await later(300)
    const before = rates.length
    mine()
    await later(300)
    const next = rates.slice(before)
    expect(next.length).toBeGreaterThan(0)
    expect(next[0]!).toBeLessThanOrEqual(2)
  })

  it('F3: refused fee transactions do not use up the day limit', async () => {
    // Every replacement is refused, so the wallet pays nothing. The day limit is shared by all trades.
    open({ dayFees: 50_000 })
    let lastParent = ''
    const pinned = new Set<string>()
    watcher = new Watcher({ store, source, bitcoin, limits: { ...LIMITS, dayFees: 50_000 }, operators: [OPERATOR], clock: () => now, tell: (text) => alerts.push(text),
      wallet: { bumpAnchor: async (hex, rate) => { rates.push(rate); lastParent = read(hex).id; return [hex, CHILD] }, getBalance: async () => balance } })
    let accepted = 0
    onSend = () => { refuse = pinned.has(lastParent); if (!refuse) accepted++ }
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    const first = tradeNow().plan.copy.txs.find(({ txid }) => !onChain.has(txid))!
    onChain.set(first.txid, false)
    pinned.add(first.txid)
    for (let i = 0; i < 36; i++) await later(300)
    expect(accepted).toBe(0)
    expect(spentToday()).toBe(0)
  })

  it('F4b: a cheap pin on a later step stalls the defense once the urgent step used the limit', async () => {
    // Step 1 is pinned so that it needs ~80% of the urgent limit. Step 2 is pinned with a small pin: the attacker's
    // 1,000 vB child at 2.5 sat/vB, which beats our ~1-3 sat/vB child on absolute fee (BIP 125 rule 3).
    feeRate = 20
    let lastParent = ''
    let lastRate = 0
    const need = new Map<string, number>()
    watcher = new Watcher({ store, source, bitcoin, limits: { ...LIMITS, dayFees: 1e9 }, operators: [OPERATOR], clock: () => now, tell: (text) => alerts.push(text),
      wallet: { bumpAnchor: async (hex, rate) => { rates.push(rate); lastParent = read(hex).id; lastRate = rate; return [hex, CHILD] }, getBalance: async () => balance } })
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    const { plan } = tradeNow()
    const remaining = plan.copy.txs.filter(({ txid }) => !onChain.has(txid))
    const sizes = remaining.map(({ hex }) => vs(hex))
    const laterVb = sizes.slice(1).reduce((s, v) => s + v + CHILD_VB, 0)
    need.set(remaining[0]!.txid, 0.8 * (plan.value * 0.5 - laterVb) / (sizes[0]! + CHILD_VB))
    // Pin on step 2: 2.5 sat/vB over (P2 + 1,000) vB. To replace it we need that total over (P2 + 155) vB.
    need.set(remaining[1]!.txid, (2.5 * (sizes[1]! + 1000)) / (sizes[1]! + CHILD_VB))
    onSend = () => { refuse = (need.get(lastParent) ?? 0) > lastRate }
    onChain.set(remaining[0]!.txid, false)
    for (let i = 0; i < 30 && !rates.some((r) => r >= need.get(remaining[0]!.txid)!); i++) await later(300)
    mine()
    // The attacker sends step 2 first, with the pin.
    onChain.set(remaining[1]!.txid, false)
    const from = rates.length
    // One week: the operator can take the checkpoint output after 605,184 s.
    for (let i = 0; i < 7 * 24; i++) await later(3_600)
    // Our watcher never got step 2 replaced, so it is still the attacker's pinned copy.
    expect(onChain.get(remaining[1]!.txid)).toBe(false)
    expect(Math.max(...rates.slice(from))).toBeGreaterThanOrEqual(need.get(remaining[1]!.txid)!)
  }, 60_000)
  it('P3b (Low): without terms, a 3-key leaf that is not a bond-escrow leaf passes when the operator is third', () => {
    // Same as P3 with three keys: two of the attacker's keys and the pinned operator. The check reads only the key count
    // and the third key, not the script of the spent output, so any 3-of-3 with the operator last is a "trade".
    const script = MultisigTapscript.encode({ pubkeys: [key(), key(), hexToBytes(OPERATOR)] }).script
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
})
