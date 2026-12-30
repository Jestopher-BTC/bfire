/** Final check of #153 at 605c118. Harness copied from tests/v03/watch-review-3.test.ts. */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HttpResponseError, Transaction } from '@arkade-os/sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { openStore } from '../../server/watch/store'
import { Watcher, type FullBitcoin, type Limits, type Source } from '../../server/watch/watcher'
import { saveExit } from '../../src/ark/bondEscrow1/exit'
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
let looks: string[]
let rates: number[]
let balance: number
let alerts: string[]
let store: ReturnType<typeof openStore>
let watcher: Watcher
const psbts = new Map(data.txs.map((psbt) => [decodePsbt(psbt).id, psbt]))

const source = {
  getVtxoChain: async ({ txid }: { txid: string }) => {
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
  looks = []
  rates = []
  balance = 10_000
  alerts = []
  feeRate = 2
  open({ dayFees: 1e9 })
})
const tradeNow = () => store.trades.values().next().value!


// ---- #153 review ----
const vs = (hex: string) => Math.ceil((read(hex).toBytes(true, false).length * 3 + hex.length / 2) / 4)


const SDK_REFUSAL = (ours: number, theirs: number) => {
  const btc = (sats: number) => (sats / 1e8).toFixed(8).replace(/0+$/, '')
  // The form that mempool.space mainnet returned on 2026-12-30 (probe-refusal.mjs), wrapped as the SDK's assertPackageAccepted does.
  return new Error(`Package rejected (transaction failed) \u2014 ${'cd'.repeat(32)}: insufficient fee, rejecting replacement ${'cd'.repeat(32)}, less fees than conflicting txs; ${btc(ours)} < ${btc(theirs)}`)
}

describe('final check of #153', () => {
  let lastHex = ''
  let lastRate = 0
  const accepted: { txid: string; rate: number; fee: number }[] = []
  const withWallet = () => {
    accepted.length = 0
    watcher = new Watcher({ store, source, bitcoin, limits: { ...LIMITS, dayFees: 1e9 }, operators: [OPERATOR], clock: () => now, tell: (text) => alerts.push(text),
      wallet: { bumpAnchor: async (hex, rate) => { rates.push(rate); lastHex = hex; lastRate = rate; return [hex, CHILD] }, getBalance: async () => balance } })
  }
  const feeOf = () => Math.ceil(lastRate * (vs(lastHex) + 155))

  it('check (passes): a real Bitcoin Core refusal is parsed, and the next bid pays more than the pin', async () => {
    withWallet()
    const PIN = 2_000
    let refused = 0
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    const first = tradeNow().plan.copy.txs.find(({ txid }) => !onChain.has(txid))!
    onChain.set(first.txid, false)
    onSend = () => {
      const id = read(lastHex).id
      if (id === first.txid && feeOf() <= PIN) { refused++; throw SDK_REFUSAL(feeOf(), PIN) }
      accepted.push({ txid: id, rate: lastRate, fee: feeOf() })
    }
    for (let i = 0; i < 24 && !accepted.some(({ txid }) => txid === first.txid); i++) await later(300)
    const won = accepted.find(({ txid }) => txid === first.txid)
    expect(won?.fee).toBeGreaterThan(PIN)
    // The first refusal names the conflict's fee, so the second try already pays enough.
    expect(refused).toBe(1)
    expect(alerts.some((text) => text.includes('refused the fee'))).toBe(true)
  }, 60_000)

  it('check (passes): six hours of explorer 503s keep the rate and count one step only once', async () => {
    withWallet()
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    onSend = () => { throw new HttpResponseError('Failed to broadcast package', new Response('', { status: 503, statusText: 'Service Unavailable' })) }
    for (let i = 0; i < 72; i++) await later(300)
    expect(new Set(rates).size).toBe(1)
    const counted = store.spends.reduce((sum, { sats }) => sum + sats, 0)
    expect(counted).toBeLessThanOrEqual(feeOf())
    expect(counted).toBeGreaterThan(0)
  }, 60_000)

  it('Low: an HTTP 400 after the node took the package rolls back a fee that is paid', async () => {
    // electrs answers 400 for any RPC failure of bitcoind, also a timeout after the package was accepted. isRejected()
    // treats every 400 as "certainly not paid", so the paid record and the day spends lose a fee that is in the mempool.
    withWallet()
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    onSend = () => {
      const id = read(lastHex).id
      if (!onChain.has(id)) onChain.set(id, false)
      throw new HttpResponseError('Failed to broadcast package', new Response('', { status: 400 }), 'daemon error: operation timed out')
    }
    await watcher.tick()
    const sent = [...onChain.entries()].filter(([, confirmed]) => !confirmed).length
    expect(sent).toBeGreaterThan(0)
    expect(paid()).toBeGreaterThan(0)
  }, 60_000)

  it('rolls back the fee when Bitcoin Core refused the transaction (code -26)', async () => {
    withWallet()
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    // The text of a real Mutinynet explorer, 2026-12-29.
    onSend = () => { throw new HttpResponseError('Failed to broadcast transaction', new Response('', { status: 400 }), '{"error":"sendrawtransaction RPC error: {\\"code\\":-26}"}') }
    await watcher.tick()
    expect(rates.length).toBeGreaterThan(0)
    expect(paid()).toBe(0)
  })

  it('L2: the urgent step is accepted after one day at the limit', async () => {
    // Same setup as F4b of watch-review-3. The loop is longer than one day.
    feeRate = 20
    withWallet()
    await watcher.add(at(data.paid), AMENDED)
    await attack(data.locked)
    const { plan } = tradeNow()
    const remaining = plan.copy.txs.filter(({ txid }) => !onChain.has(txid))
    const sizes = remaining.map(({ hex }) => vs(hex))
    const laterVb = sizes.slice(1).reduce((s, v) => s + v + 155, 0)
    const NEED = 0.8 * (plan.value * 0.5 - laterVb) / (sizes[0]! + 155)
    onChain.set(remaining[0]!.txid, false)
    onSend = () => {
      const id = read(lastHex).id
      if (id === remaining[0]!.txid && lastRate < NEED) throw new Error('mempool full')
      accepted.push({ txid: id, rate: lastRate, fee: feeOf() })
    }
    for (let i = 0; i < 400 && !rates.some((r) => r >= NEED); i++) await later(300)
    expect(accepted.some(({ txid }) => txid === remaining[0]!.txid)).toBe(true)
  }, 60_000)
})
