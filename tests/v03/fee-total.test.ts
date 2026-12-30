/**
 * Grok's proof for the review of PR #145: the fee limit applies to the full exit, not to each step.
 * It fails on 19969ec. The checks are the same as in the review. Only the fee wallet changed: it now has the `paid`
 * record that the code needs, and a fee transaction that the code can measure.
 */
import { HttpResponseError, Transaction, sequenceToTimelock } from '@arkade-os/sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { bytesToHex, hexToBytes } from '../../src/lib/bytes'
import { decodePsbt, encodePsbt } from '../../src/ark/offchain'
import { buildBondContract, contractIdentity } from '../../src/ark/bondEscrow1/contract'
import { defendExit, exitToFallback, exitVbytes, publishExit, saveExit, type Bitcoin, type ExitCopy, type ExitPlan } from '../../src/ark/bondEscrow1/exit'
import { buildFallback, finalizeOnchainFallback, signFallback } from '../../src/ark/bondEscrow1/transactions'
import { agreementFromOffer, parseOfferBody } from '../../src/protocol/v03/agreement'
import data from './exit-mutinynet.json'
import { DEADLINE, NOW, PROFILES, makeWorld } from './world'

// These tests sign many transactions, and the CI machine is slow.
vi.setConfig({ testTimeout: 60_000 })

const read = (hex: string) => Transaction.fromRaw(hexToBytes(hex), { allowUnknownOutputs: true })
/** Enough that the fee limits do not matter, except in their own tests. */
const VALUE = 1_000_000
const at = (txid: string) => ({ txid, vout: 0 })

/** Data from the recorded operator. `change` damages one transaction. */
function indexer(change: (tx: Transaction) => Transaction | null = (tx) => tx, pageSize = 1_000) {
  const txs = new Map(data.txs.map((psbt) => [decodePsbt(psbt).id, psbt]))
  return {
    getVtxoChain: async ({ txid }: { txid: string }, opts?: { pageIndex?: number }) => {
      const all = (data.chains as Record<string, { txid: string; type: string }[]>)[txid]!
      const current = opts?.pageIndex ?? 0
      const total = Math.ceil(all.length / pageSize)
      return { chain: all.slice(current * pageSize, (current + 1) * pageSize), page: { current, next: Math.min(current + 1, total - 1), total } }
    },
    getVirtualTxs: async (ids: string[]) => ({
      txs: ids.flatMap((id) => {
        const tx = change(decodePsbt(txs.get(id)!))
        return tx ? [encodePsbt(tx)] : []
      }),
    }),
  } as unknown as Parameters<typeof saveExit>[0]
}

/** Stands for the fee transaction. It is smaller than a real one, so the code counts its own estimate. */
const CHILD = '02000000000101' + '11'.repeat(32) + '00000000' + '00' + 'ffffffff' + '01' + '4a01000000000000' + '04' + '51024e73' + '01' + '00' + '00000000'

/** Bitcoin with the rules that matter here: known inputs, no double spend, absolute and relative time locks. */
class TestBitcoin implements Bitcoin {
  height = 100
  time = NOW
  online = true
  readonly confirmed = new Map<string, { height: number; time: number }>()
  readonly mempool = new Set<string>()
  readonly spends = new Map<string, string>()
  readonly rates: number[] = []
  /** Some explorers, such as the one for Mutinynet, do not say which transaction spent an output. */
  namesSpender = true

  constructor(root: string) {
    this.confirmed.set(root, { height: 1, time: 1 })
  }
  private check() {
    if (!this.online) throw new TypeError('fetch failed')
  }
  mine(seconds = 30) {
    this.height++
    for (const txid of this.mempool) this.confirmed.set(txid, { height: this.height, time: this.time })
    this.mempool.clear()
    this.time += seconds
  }
  send(hex: string) {
    const tx = read(hex)
    for (let i = 0; i < tx.inputsLength; i++) {
      const input = tx.getInput(i)
      const parent = bytesToHex(input.txid!)
      const from = this.confirmed.get(parent)
      if (!from) throw new Error('missing-inputs')
      const key = `${parent}:${input.index}`
      if (this.spends.has(key)) throw new Error('txn-mempool-conflict')
      if ((input.sequence ?? 0xffffffff) < 0x80000000) {
        const wait = sequenceToTimelock(input.sequence!)
        const open = wait.type === 'seconds' ? this.time >= from.time + Number(wait.value) : this.height + 1 >= from.height + Number(wait.value)
        if (!open) throw new Error('non-BIP68-final')
      }
      if (tx.lockTime >= this.time) throw new Error('non-final')
      if (!input.finalScriptWitness?.length) throw new Error('no witness')
    }
    for (let i = 0; i < tx.inputsLength; i++) this.spends.set(`${bytesToHex(tx.getInput(i).txid!)}:${tx.getInput(i).index}`, tx.id)
    this.mempool.add(tx.id)
    return tx.id
  }
  getTxStatus = async (txid: string) => {
    this.check()
    const seen = this.confirmed.get(txid)
    if (seen) return { confirmed: true as const, blockHeight: seen.height, blockTime: seen.time }
    if (this.mempool.has(txid)) return { confirmed: false as const }
    throw new HttpResponseError('Failed', new Response('', { status: 404 }))
  }
  getTxOutspends = async (txid: string) => {
    this.check()
    const by = this.spends.get(`${txid}:0`)
    return [by ? { spent: true, ...(this.namesSpender ? { txid: by } : {}) } : { spent: false }]
  }
  getChainTip = async () => ({ height: this.height, time: this.time, hash: '' })
  getMedianTimePast = async (height: number) => [...this.confirmed.values()].find((block) => block.height === height + 1)!.time
  getFeeRate = async () => 3
  broadcastTransaction = async (...txs: string[]) => {
    this.check()
    expect(txs).toHaveLength(2)
    // A step that waits can get a new fee transaction.
    const { id } = read(txs[0]!)
    return this.mempool.has(id) ? id : this.send(txs[0]!)
  }
  /** The fee record of one trade. */
  static record() {
    let saved: Record<string, number> = {}
    return { load: async () => ({ ...saved }), save: async (next: Record<string, number>) => { saved = { ...next } } }
  }
  fees = { bumpAnchor: async (hex: string, rate: number): Promise<[string, string]> => { this.rates.push(rate); return [hex, CHILD] }, paid: TestBitcoin.record() }
}

/** The batch transaction on Bitcoin proves the first signature in the path. */
const batch = {
  getRawTransaction: async () => hexToBytes(data.batch),
  getTxStatus: async (txid: string) => {
    if (txid !== root) throw new HttpResponseError('Failed', new Response('', { status: 404 }))
    return { confirmed: true as const, blockHeight: 1, blockTime: 1 }
  },
}
const root = data.chains[data.locked as keyof typeof data.chains].find(({ type }) => type.endsWith('COMMITMENT'))!.txid
let bitcoin: TestBitcoin
let locked: ExitCopy
let amended: ExitCopy
let paid: ExitCopy
beforeEach(async () => {
  bitcoin = new TestBitcoin(root)
  locked = await saveExit(indexer(), at(data.locked), batch)
  amended = await saveExit(indexer(), at(data.amended), batch)
  paid = await saveExit(indexer(), at(data.paid), batch)
})
const publishAll = async (copy: ExitCopy) => {
  for (let i = 0; i < 100; i++) {
    const step = await publishExit(copy, bitcoin, bitcoin.fees)
    if (step.kind === 'done') return
    bitcoin.mine()
  }
  throw new Error('Not finished')
}


// ---------------------------------------------------------------------------
// Audit of #145 (Grok). Finding D-2: the fee limit is per call, not for the whole exit.
// Each call caps the *remaining* steps at value * share, but forgets what earlier steps already paid.
// With a high fee rate, the total over the whole exit is about H(n) * limit (n = number of steps).
// ---------------------------------------------------------------------------
type Paid = { sats: number }
const meter = (b: TestBitcoin, paid: Paid) => ({
  bumpAnchor: async (hex: string, rate: number): Promise<[string, string]> => {
    paid.sats += rate * (read(hex).vsize + 155)
    return b.fees.bumpAnchor(hex, rate)
  },
  paid: TestBitcoin.record(),
})

async function openTrade() {
  const w = await makeWorld()
  const offer = parseOfferBody(w.offerBody(), PROFILES)
  if (!offer.ok) throw new Error(offer.error)
  const contract = buildBondContract(agreementFromOffer('0f'.repeat(32), offer.value.offer, w.sellerParty))
  const fallback = buildFallback(contract, at(data.locked), w.info)
  const parts = [await signFallback(fallback, contractIdentity(w.buyer.secret, contract)), await signFallback(fallback, contractIdentity(w.seller.secret, contract))]
  const hex = finalizeOnchainFallback(fallback, parts).hex
  const exitDelay = Number(w.info.unilateralExitDelay)
  return { exitDelay, fallback: { hex, deadline: DEADLINE, exitDelay } }
}

describe('audit #145: total fee of a whole exit', () => {
  it('the fallback exit spends at most a tenth of the trade value in total', async () => {
    const { fallback, exitDelay } = await openTrade()
    const size = exitVbytes({ copy: locked, fallback })
    // The limit allows 20 sat/vB for the whole path at once.
    const value = size * 20 * 10
    const plan: ExitPlan = { value, copy: locked, replaced: [], fallback }
    const paid = { sats: 0 }
    const fees = meter(bitcoin, paid)
    bitcoin.time = DEADLINE + 1
    let steps = 0
    for (let i = 0; i < 200; i++) {
      // A fee spike, or an explorer that reports a high rate.
      const step = await exitToFallback(plan, bitcoin, fees, { rate: 1_000 })
      if (step.kind === 'done') break
      if (step.kind === 'published') steps++
      if (step.kind === 'locked') bitcoin.time += exitDelay
      expect(step.kind).not.toBe('costly')
      bitcoin.mine()
    }
    console.log('fallback exit:', { steps, limit: value * 0.1, paid: paid.sats, ratio: (paid.sats / (value * 0.1)).toFixed(2) })
    expect(paid.sats).toBeLessThanOrEqual(value * 0.1)
  })

  it('the defense spends at most half of the trade value in total', async () => {
    const plan: ExitPlan = { value: 0, copy: paid, replaced: [data.locked, data.amended] }
    await publishAll(locked)
    const remaining = paid.txs.filter(({ txid }) => !bitcoin.confirmed.has(txid)).map(({ hex }) => hex)
    const size = remaining.reduce((s, hex) => s + read(hex).vsize + 155, 0)
    plan.value = size * 20 * 2
    const spent = { sats: 0 }
    const fees = meter(bitcoin, spent)
    for (let i = 0; i < 50; i++) {
      const step = await defendExit(plan, bitcoin, fees, { rate: 1_000 })
      if (step.kind === 'done' || step.kind === 'quiet') break
      expect(step.kind).not.toBe('costly')
      bitcoin.mine()
    }
    console.log('defense:', { steps: remaining.length, limit: plan.value * 0.5, paid: spent.sats, ratio: (spent.sats / (plan.value * 0.5)).toFixed(2) })
    expect(spent.sats).toBeLessThanOrEqual(plan.value * 0.5)
  })
})
