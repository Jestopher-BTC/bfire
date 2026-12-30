/**
 * The exit to Bitcoin without the operator, and the defense against an older contract output.
 * The transactions are real: the Mutinynet operator signed them in a funded test trade.
 */
import { OnchainWallet, SingleKey, HttpResponseError, Transaction, sequenceToTimelock } from '@arkade-os/sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { bytesToHex, hexToBytes } from '../../src/lib/bytes'
import { decodePsbt, encodePsbt } from '../../src/ark/offchain'
import { buildBondContract, contractIdentity } from '../../src/ark/bondEscrow1/contract'
import { FeeTooLow, defendExit, exitIsOver, exitToFallback, exitVbytes, publishExit, saveExit, type Bitcoin, type ExitCopy, type ExitPlan } from '../../src/ark/bondEscrow1/exit'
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

const total = (record: Record<string, number>) => Object.values(record).reduce((sum, sats) => sum + sats, 0)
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
  record: Record<string, number> = {}
  child = CHILD
  fees = {
    bumpAnchor: async (hex: string, rate: number): Promise<[string, string]> => { this.rates.push(rate); return [hex, this.child] },
    // A copy, as a real store gives.
    paid: { load: async () => ({ ...this.record }), save: async (paid: Record<string, number>) => { this.record = { ...paid } } },
  }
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

describe('save', () => {
  it('has the full path, parents first, and nothing else', () => {
    expect(amended.txs).toHaveLength(11)
    expect(amended.txs.at(-1)!.txid).toBe(data.amended)
    const known = new Set([root])
    for (const { txid, hex } of amended.txs) {
      const tx = read(hex)
      expect(tx.id).toBe(txid)
      for (let i = 0; i < tx.inputsLength; i++) expect(known.has(bytesToHex(tx.getInput(i).txid!))).toBe(true)
      known.add(txid)
    }
    // An amendment only adds to the path of the lock.
    expect(amended.txs.slice(0, locked.txs.length)).toEqual(locked.txs)
    expect(JSON.parse(JSON.stringify(amended))).toEqual(amended)
  })

  it('reads every page', async () => {
    expect(await saveExit(indexer(undefined, 3), at(data.amended), batch)).toEqual(amended)
  })

  it('refuses a missing transaction', async () => {
    for (const { txid } of amended.txs) await expect(saveExit(indexer((tx) => (tx.id === txid ? null : tx)), at(data.amended), batch)).rejects.toThrow(/did not show/)
  })

  it('refuses a changed signature', async () => {
    for (const { txid } of amended.txs) {
      const damaged = indexer((tx) => {
        if (tx.id !== txid) return tx
        const { tapKeySig, tapScriptSig } = tx.getInput(0)
        const signature = bytesToHex(tapKeySig ?? tapScriptSig![0]![1])
        const changed = `${signature.slice(0, 80)}${signature[80] === '0' ? '1' : '0'}${signature.slice(81)}`
        return Transaction.fromPSBT(hexToBytes(bytesToHex(tx.toPSBT()).replace(signature, changed)))
      })
      await expect(saveExit(damaged, at(data.amended), batch), txid).rejects.toThrow()
    }
  })

  it('refuses a batch that is not confirmed on Bitcoin', async () => {
    const pending = { ...batch, getTxStatus: async () => ({ confirmed: false as const }) }
    await expect(saveExit(indexer(), at(data.amended), pending)).rejects.toThrow(/not confirmed/)
    const offline = { ...batch, getTxStatus: async () => Promise.reject(new TypeError('fetch failed')) }
    await expect(saveExit(indexer(), at(data.amended), offline)).rejects.toThrow('fetch failed')
  })

  it('refuses a batch transaction that is not the correct one', async () => {
    const other = hexToBytes(amended.txs[1]!.hex)
    await expect(saveExit(indexer(), at(data.amended), { ...batch, getRawTransaction: async () => other })).rejects.toThrow(/different batch/)
  })

  it('refuses a transaction that names a different value for its input', async () => {
    const change = (tx: Transaction) => {
      if (tx.id === data.amended) tx.updateInput(0, { witnessUtxo: { ...tx.getInput(0).witnessUtxo!, amount: 1n } }, true)
      return tx
    }
    await expect(saveExit(indexer(change), at(data.amended), batch)).rejects.toThrow(/does not spend/)
  })
})

describe('publish', () => {
  it('publishes the full path in order, one block at a time, with a fee for each step', async () => {
    await publishAll(amended)
    expect([...bitcoin.confirmed.keys()].slice(1)).toEqual(amended.txs.map(({ txid }) => txid))
    expect(bitcoin.rates).toEqual(amended.txs.map(() => 3))
  })

  it('waits for a block, and continues after a restart', async () => {
    const first = await publishExit(amended, bitcoin, bitcoin.fees)
    expect(first).toEqual({ kind: 'published', txid: amended.txs[0]!.txid })
    expect(await publishExit(amended, bitcoin, bitcoin.fees)).toEqual({ kind: 'waiting', txid: amended.txs[0]!.txid })
    bitcoin.mine()
    const restored = JSON.parse(JSON.stringify(amended)) as ExitCopy
    expect(await publishExit(restored, bitcoin, bitcoin.fees)).toEqual({ kind: 'published', txid: amended.txs[1]!.txid })
  })

  it('pays a higher fee for a step that waits', async () => {
    await publishExit(amended, bitcoin, bitcoin.fees)
    expect(await publishExit(amended, bitcoin, bitcoin.fees, { rate: 40 })).toMatchObject({ kind: 'waiting' })
    expect(await publishExit(amended, bitcoin, bitcoin.fees, { rate: 40, replace: true })).toEqual({ kind: 'published', txid: amended.txs[0]!.txid })
    expect(bitcoin.rates).toEqual([3, 40])
    // The new fee replaces the old one, so the old one does not use a part of the limit.
    const limit = exitVbytes({ copy: amended }) * 50
    expect((await publishExit(amended, bitcoin, bitcoin.fees, { rate: 50, replace: true, maxFee: limit })).kind).toBe('published')
    expect(bitcoin.rates).toEqual([3, 40, 50])
  })

  it('limits the fee rate', async () => {
    await publishExit(amended, bitcoin, bitcoin.fees, { rate: 1e9 })
    bitcoin.mine()
    await publishExit(amended, bitcoin, bitcoin.fees, { rate: 0 })
    expect(bitcoin.rates).toEqual([1_000, 1])
  })
})

describe('defense against an older contract output', () => {
  const plan = (copy: ExitCopy, replaced: string[]): ExitPlan => ({ value: VALUE, copy, replaced })

  it('does nothing while the older outputs are not on Bitcoin', async () => {
    expect(await defendExit(plan(amended, [data.locked]), bitcoin, bitcoin.fees)).toEqual({ kind: 'quiet' })
    expect(bitcoin.rates).toEqual([])
  })

  it.each([
    ['an amendment', () => plan(amended, [data.locked]), () => locked],
    ['a payout', () => plan(paid, [data.locked, data.amended]), () => locked],
    ['a payout, for the amended output', () => plan(paid, [data.locked, data.amended]), () => amended],
  ])('publishes %s at once, and the older output is spent', async (_, make, attack) => {
    const mine = make()
    await publishAll(attack())
    const old = attack().tip.txid
    const step = await defendExit(mine, bitcoin, bitcoin.fees)
    expect(step.kind).toBe('published')
    // The older output is spent in the first step, before any exit delay.
    expect(bitcoin.spends.get(`${old}:0`)).toBe((step as { txid: string }).txid)
    for (let i = 0; i < 10; i++) {
      bitcoin.mine()
      if ((await defendExit(mine, bitcoin, bitcoin.fees)).kind === 'done') return
    }
    throw new Error('Not finished')
  })

  it('sees the older output in the mempool, and waits until it confirms', async () => {
    for (const { txid } of locked.txs.slice(0, -1)) bitcoin.confirmed.set(txid, { height: 2, time: 2 })
    bitcoin.send(locked.txs.at(-1)!.hex)
    expect(await defendExit(plan(amended, [data.locked]), bitcoin, bitcoin.fees)).toEqual({ kind: 'waiting', txid: data.locked })
  })

  /** Publish the path up to one transaction, as another owner of an older coin can do. */
  const publishUpTo = (copy: ExitCopy, count: number) => {
    for (const { hex } of copy.txs.slice(0, count)) {
      bitcoin.send(hex)
      bitcoin.mine()
    }
  }

  it('answers every checkpoint, because the operator alone can take it later, and nothing else', async () => {
    const answered: number[] = []
    for (let count = 1; count < amended.txs.length; count++) {
      bitcoin = new TestBitcoin(root)
      publishUpTo(amended, count)
      const first = await defendExit(plan(amended, []), bitcoin, bitcoin.fees)
      if (first.kind === 'quiet') continue
      answered.push(count)
      const step = async (): Promise<string> => (await defendExit(plan(amended, []), bitcoin, bitcoin.fees)).kind
      for (let i = 0; i < 20 && (bitcoin.mine(), await step()) !== 'quiet'; i++);
      // Each checkpoint on Bitcoin is now spent by our own next transaction.
      for (const { txid, hex } of amended.txs) {
        const next = amended.txs.find((tx) => bytesToHex(read(tx.hex).getInput(0).txid!) === txid || (read(tx.hex).inputsLength > 1 && bytesToHex(read(tx.hex).getInput(1).txid!) === txid))
        const isCheckpoint = read(hex).getInput(0).finalScriptWitness!.length > 1 && data.chains[data.amended as keyof typeof data.chains].find((c) => c.txid === txid)!.type.endsWith('CHECKPOINT')
        if (isCheckpoint && bitcoin.confirmed.has(txid)) expect(bitcoin.spends.get(`${txid}:0`), txid).toBe(next!.txid)
      }
    }
    // Positions of the path that end with an open checkpoint. The first is the tree, then transfers are safe.
    const types = amended.txs.map(({ txid }) => data.chains[data.amended as keyof typeof data.chains].find((c) => c.txid === txid)!.type)
    const open = types.map((type, i) => (type.endsWith('CHECKPOINT') ? i + 1 : 0)).filter(Boolean)
    expect(answered).toEqual(open)
  })

  it('pays nothing for a transaction of another person that does not confirm, also not for the other coins of the trade', async () => {
    for (let count = 0; count < amended.txs.length - 1; count++) {
      bitcoin = new TestBitcoin(root)
      publishUpTo(amended, count)
      const steps = async () => (await defendExit(plan(amended, [data.locked]), bitcoin, bitcoin.fees)).kind
      if ((await steps()) !== 'quiet') continue
      const { txid, hex } = amended.txs[count]!
      bitcoin.rates.length = 0
      bitcoin.send(hex)
      const step = await defendExit(plan(amended, [data.locked]), bitcoin, bitcoin.fees, { replace: true, rate: 50 })
      expect(['quiet', 'waiting']).toContain(step.kind)
      if (step.kind === 'waiting') expect(step.txid).toBe(txid)
      const next = amended.txs.some((tx) => bytesToHex(read(tx.hex).getInput(0).txid!) === txid && read(tx.hex).getInput(0).finalScriptWitness!.length > 1)
      const checkpoint = data.chains[data.amended as keyof typeof data.chains].find((c) => c.txid === txid)!.type.endsWith('CHECKPOINT')
      if (checkpoint && next) expect(step.kind).toBe('waiting')
      expect(bitcoin.rates).toEqual([])
      bitcoin.mine()
      if (step.kind === 'waiting') expect(await steps()).toBe('published')
    }
  })

  it('raises the fee of its next transaction if an attacker sent that one with a fee that is too small', async () => {
    // A checkpoint: the operator can take it if the next transaction never confirms.
    publishUpTo(amended, 2)
    bitcoin.send(amended.txs[2]!.hex)
    expect(await defendExit(plan(amended, []), bitcoin, bitcoin.fees)).toEqual({ kind: 'waiting', txid: amended.txs[2]!.txid })
    expect(await defendExit(plan(amended, []), bitcoin, bitcoin.fees, { replace: true, rate: 5 })).toEqual({ kind: 'published', txid: amended.txs[2]!.txid })
    // An older contract output.
    bitcoin = new TestBitcoin(root)
    publishUpTo(amended, locked.txs.length)
    const next = amended.txs[locked.txs.length]!
    bitcoin.send(next.hex)
    expect(await defendExit(plan(amended, [data.locked]), bitcoin, bitcoin.fees, { replace: true, rate: 5 })).toEqual({ kind: 'published', txid: next.txid })
  })

  it('uses the limit for the step that Bitcoin refused, but keeps enough for the later steps', async () => {
    const start = () => {
      bitcoin = new TestBitcoin(root)
      publishUpTo(amended, locked.txs.length)
      bitcoin.rates.length = 0
      bitcoin.record = {}
    }
    start()
    const [next, ...others] = amended.txs.slice(locked.txs.length)
    const size = (hex: string) => read(hex).vsize + 155
    const later = others.reduce((sum, { hex }) => sum + size(hex), 0)
    const first = size(next!.hex)
    const both = plan(amended, [data.locked])
    const rate = async (options: Parameters<typeof defendExit>[3], estimate = 1) => {
      start()
      bitcoin.getFeeRate = async () => estimate
      await defendExit(both, bitcoin, bitcoin.fees, { maxFee: (first + later) * 4, ...options })
      return bitcoin.rates.at(-1)
    }
    const floor = { txid: next!.txid, rate: 100 }
    expect(await rate({ rate: 100 })).toBe(4)
    // The later steps keep the estimate, or an equal share if the limit is too low for that.
    expect(await rate({ floor }, 2)).toBeCloseTo(((first + later) * 4 - later * 2) / first)
    expect(await rate({ floor }, 50)).toBeCloseTo(4)
    expect(await rate({ floor: { ...floor, last: true } }, 50)).toBeCloseTo(((first + later) * 4 - later) / first)
    // A floor of a different step changes nothing.
    expect(await rate({ floor: { ...floor, txid: others[0]!.txid } }, 2)).toBe(2)
  })

  it('takes a refused fee out of the record, but keeps one that can still arrive', async () => {
    publishUpTo(amended, locked.txs.length)
    const next = amended.txs[locked.txs.length]!.txid
    const both = plan(amended, [data.locked])
    const answer = async (error: unknown) => {
      bitcoin.record = { [next]: 5 }
      bitcoin.broadcastTransaction = async () => { throw error }
      return defendExit(both, bitcoin, bitcoin.fees, { rate: 2 }).then(() => null, (caught: unknown) => caught as FeeTooLow)
    }
    const http = (status: number, text: string) => new HttpResponseError('Failed to broadcast package', new Response('', { status }), text)
    const reject = (reason: string) => new Error(`Package rejected (transaction failed) \u2014 ${'ab'.repeat(32)}: ${reason}`)
    for (const reason of ['insufficient fee, rejecting replacement', 'mempool min fee not met', 'min relay fee not met', 'mempool full', 'package RBF failed: insufficient anti-DoS fees']) {
      expect(await answer(reject(reason)), reason).toBeInstanceOf(FeeTooLow)
      expect(bitcoin.record[next]).toBe(5)
    }
    // Refused for a different reason: not paid, and a higher fee does not help.
    for (const error of [reject('bad-txns-inputs-missingorspent'), http(400, 'sendrawtransaction RPC error: {"code":-26}')]) {
      expect(await answer(error)).not.toBeInstanceOf(FeeTooLow)
      expect(bitcoin.record[next]).toBe(5)
    }
    // Not certain. An explorer also answers 400 when its own request to Bitcoin Core timed out.
    for (const error of [http(400, 'daemon error: operation timed out'), http(503, 'Service Unavailable'), http(429, 'Too Many Requests'), new TypeError('fetch failed'), reject('txn-already-in-mempool')]) {
      expect(await answer(error)).not.toBeInstanceOf(FeeTooLow)
      expect(bitcoin.record[next]).toBeGreaterThan(5)
    }
  })

  it('reads the necessary fee from the answer of Bitcoin', async () => {
    publishUpTo(amended, locked.txs.length)
    const { txid, hex } = amended.txs[locked.txs.length]!
    const size = read(hex).vsize + 155
    const needed = async (text: (ours: number) => string) => {
      bitcoin.broadcastTransaction = async () => { throw new Error(`Package rejected (x) \u2014 y: insufficient fee, rejecting replacement ${text(size * 2)}`) }
      return ((await defendExit(plan(amended, [data.locked]), bitcoin, bitcoin.fees, { rate: 2 }).catch((error: unknown) => error)) as FeeTooLow)
    }
    const btc = (sats: number) => (sats / 1e8).toFixed(8)
    const conflict = await needed((ours) => `z, less fees than conflicting txs; ${btc(ours)} < ${btc(4_000)}`)
    expect(conflict).toMatchObject({ txid, rate: 2 })
    expect(conflict.needed! * size).toBeCloseTo(4_000 + size, 0)
    const relay = await needed((ours) => `z, not enough additional fees to relay; ${btc(10)} < ${btc(ours / 2)}`)
    expect(relay.needed! * size).toBeCloseTo(size * 2 + size - 10 + size, 0)
    expect((await needed(() => 'z')).needed).toBeUndefined()
  })

  it('protects a confirmed older output while a newer one is only in the mempool', async () => {
    publishUpTo(paid, amended.txs.length - 1)
    bitcoin.send(amended.txs.at(-1)!.hex)
    const both = plan(paid, [data.locked, data.amended])
    expect(await defendExit(both, bitcoin, bitcoin.fees, { replace: true, rate: 5 })).toEqual({ kind: 'published', txid: data.amended })
  })

  it('is over when nothing more can come to Bitcoin', async () => {
    const sweep = (txid: string, vout: number) => bitcoin.spends.set(`${txid}:${vout}`, 'ee'.repeat(32))
    bitcoin.getTxOutspends = async (txid) => Array.from({ length: 200 }, (_, vout) => ({ spent: bitcoin.spends.has(`${txid}:${vout}`), status: { block_height: 1 } }))
    const first = amended.txs.map(({ hex }) => read(hex).getInput(0)).filter((input) => bytesToHex(input.txid!) === root)
    expect(first.length).toBeGreaterThan(0)
    expect(await exitIsOver(amended, bitcoin)).toBe(false)
    // The operator swept the batch.
    for (const input of first) sweep(root, input.index!)
    expect(await exitIsOver(amended, bitcoin)).toBe(true)
    // A part of the path was on Bitcoin before. The rest can still follow, until an output on the way is spent.
    bitcoin = new TestBitcoin(root)
    bitcoin.getTxOutspends = async (txid) => Array.from({ length: 200 }, (_, vout) => ({ spent: bitcoin.spends.has(`${txid}:${vout}`), status: { block_height: 1 } }))
    publishUpTo(amended, 1)
    for (let i = 0; i < 6; i++) bitcoin.mine()
    expect(await exitIsOver(amended, bitcoin)).toBe(false)
    publishUpTo({ ...amended, txs: amended.txs.slice(1) }, amended.txs.length - 1)
    // The newest output has two blocks, and needs six.
    expect(await exitIsOver(amended, bitcoin)).toBe(false)
    for (let i = 0; i < 6; i++) bitcoin.mine()
    expect(await exitIsOver(amended, bitcoin)).toBe(true)
    // Only the output that the path needs counts, and the explorer knows no outputs of a transaction that is not there.
    const [index, output] = amended.txs.map(({ hex }, i) => [i, read(hex).getInput(0)] as const).find(([, input]) => input.index! > 0 && bytesToHex(input.txid!) !== root)!
    for (const [vout, over] of [[0, false], [output.index!, true]] as const) {
      bitcoin = new TestBitcoin(root)
      bitcoin.getTxOutspends = async (txid) => {
        if (!bitcoin.confirmed.has(txid)) throw new HttpResponseError('Failed', new Response('', { status: 404 }))
        return Array.from({ length: 200 }, (_, i) => ({ spent: bitcoin.spends.has(`${txid}:${i}`), status: { block_height: 1 } }))
      }
      publishUpTo(amended, index)
      sweep(bytesToHex(output.txid!), vout)
      for (let i = 0; i < 6; i++) bitcoin.mine()
      expect(await exitIsOver(amended, bitcoin)).toBe(over)
    }
    bitcoin.online = false
    await expect(exitIsOver(amended, bitcoin)).rejects.toThrow()
  })

  it('leaves the trade inside Arkade if the first transfer answers the checkpoint', async () => {
    publishUpTo(amended, 2)
    for (let i = 0; i < 20 && (await defendExit(plan(amended, []), bitcoin, bitcoin.fees)).kind !== 'quiet'; i++) bitcoin.mine()
    expect([...bitcoin.confirmed.keys(), ...bitcoin.mempool].slice(1)).toEqual(amended.txs.slice(0, 3).map(({ txid }) => txid))
  })

  // Each step at the highest rate that the explorer can ask for, one block at a time.
  it.each([[1_000], [40]])('never spends more than the limit on the full defense, at %i sats for each vB', async (rate) => {
    await publishAll(locked)
    bitcoin.record = {}
    const value = 60_000
    for (let i = 0; i < 10 && (await defendExit({ ...plan(amended, [data.locked]), value }, bitcoin, bitcoin.fees, { rate })).kind !== 'done'; i++) bitcoin.mine()
    expect(bitcoin.confirmed.has(data.amended)).toBe(true)
    expect(Object.keys(bitcoin.record)).toHaveLength(2)
    expect(total(bitcoin.record)).toBeLessThanOrEqual(value / 2 + 2)
  })

  it('works with the fee wallet of the SDK, and never records less than it pays', async () => {
    const coins = [1, 2, 3].map((n) => ({ txid: `${n}${n}`.repeat(32), vout: 0, value: 700, status: { confirmed: true } }))
    const provider = { getCoins: async () => coins } as unknown as Parameters<typeof OnchainWallet.create>[2]
    const wallet = await OnchainWallet.create(SingleKey.fromHex('5b'.repeat(32)), 'mutinynet', provider)
    let real = 0
    const fees = {
      bumpAnchor: async (hex: string, rate: number): Promise<[string, string]> => {
        const [parent, child] = await wallet.bumpAnchor(hex, rate)
        expect(read(child).inputsLength).toBeGreaterThan(2)
        real = 700 * (read(child).inputsLength - 1) - Number(read(child).getOutput(0).amount)
        return [parent, child]
      },
      paid: bitcoin.fees.paid,
    }
    expect((await publishExit(amended, bitcoin, fees, { rate: 2.5 })).kind).toBe('published')
    const recorded = bitcoin.record[amended.txs[0]!.txid]!
    expect(recorded).toBeGreaterThanOrEqual(real)
    expect(recorded).toBeLessThanOrEqual(real + 10)
  })

  it('counts a real fee transaction that is larger than the estimate', async () => {
    await publishAll(locked)
    bitcoin.record = {}
    bitcoin.child = amended.txs.find(({ hex }) => read(hex).vsize > 300)!.hex
    const size = amended.txs.slice(locked.txs.length).reduce((sum, { hex }) => sum + read(hex).vsize + 155, 0)
    const last = amended.txs.at(-1)!
    bitcoin.send(amended.txs.at(-2)!.hex)
    bitcoin.mine()
    const limit = read(last.hex).vsize + 155
    expect(limit).toBeLessThan(size)
    expect((await defendExit(plan(amended, [data.locked]), bitcoin, bitcoin.fees, { maxFee: limit })).kind).toBe('costly')
    expect(bitcoin.record).toEqual({})
    expect(bitcoin.mempool.size).toBe(0)
  })

  it('counts only the necessary transactions against the fee limit', async () => {
    publishUpTo(amended, 2)
    const size = read(amended.txs[2]!.hex).vsize + 155
    expect((await defendExit(plan(amended, []), bitcoin, bitcoin.fees, { maxFee: size })).kind).toBe('published')
  })

  it('says so if the operator took a checkpoint', async () => {
    publishUpTo(amended, 2)
    bitcoin.spends.set(`${amended.txs[1]!.txid}:0`, 'ee'.repeat(32))
    expect(await defendExit(plan(amended, []), bitcoin, bitcoin.fees)).toEqual({ kind: 'lost', txid: 'ee'.repeat(32) })
  })

  it('spends at most half of the trade value, and asks the user above that', async () => {
    await publishAll(locked)
    bitcoin.rates.length = 0
    bitcoin.record = {}
    const size = amended.txs.slice(locked.txs.length).reduce((sum, { hex }) => sum + read(hex).vsize + 155, 0)
    const small = (value: number) => ({ ...plan(amended, [data.locked]), value })
    const tooSmall = small(size * 2 - 2)
    expect(await defendExit(tooSmall, bitcoin, bitcoin.fees, { rate: 50 })).toEqual({ kind: 'costly', sats: size })
    expect(await defendExit({ ...tooSmall, value: Number.NaN }, bitcoin, bitcoin.fees)).toEqual({ kind: 'costly', sats: size })
    expect(bitcoin.rates).toEqual([])
    expect((await defendExit(small(size * 20), bitcoin, bitcoin.fees, { rate: 50 })).kind).toBe('published')
    expect(bitcoin.rates).toEqual([10])
    bitcoin.mine()
    // The first step already used more than this limit.
    const spent = total(bitcoin.record)
    const rest = read(amended.txs.at(-1)!.hex).vsize + 155
    expect(await defendExit(tooSmall, bitcoin, bitcoin.fees, { maxFee: size * 5, rate: 2 })).toEqual({ kind: 'costly', sats: spent + rest })
    expect((await defendExit(tooSmall, bitcoin, bitcoin.fees, { maxFee: size * 10, rate: 2 })).kind).toBe('published')
    expect(bitcoin.rates).toEqual([10, 2])
  })

  it('reports a network fault, and never calls it quiet', async () => {
    bitcoin.online = false
    await expect(defendExit(plan(amended, [data.locked]), bitcoin, bitcoin.fees)).rejects.toThrow()
    bitcoin.online = true
    bitcoin.getTxStatus = async () => { throw new HttpResponseError('Failed', new Response('', { status: 502 })) }
    await expect(defendExit(plan(amended, [data.locked]), bitcoin, bitcoin.fees)).rejects.toThrow()
  })

  it.each([true, false])('says so if the older output is already lost (explorer names the transaction: %s)', async (names) => {
    bitcoin.namesSpender = names
    await publishAll(locked)
    bitcoin.spends.set(`${data.locked}:0`, 'ff'.repeat(32))
    expect(await defendExit(plan(amended, [data.locked]), bitcoin, bitcoin.fees)).toEqual(names ? { kind: 'lost', txid: 'ff'.repeat(32) } : { kind: 'lost' })
  })
})

describe('fallback on Bitcoin', () => {
  async function openTrade() {
    const w = await makeWorld()
    const offer = parseOfferBody(w.offerBody(), PROFILES)
    if (!offer.ok) throw new Error(offer.error)
    const contract = buildBondContract(agreementFromOffer('0f'.repeat(32), offer.value.offer, w.sellerParty))
    // The recorded trade has other keys, so this uses only its transaction id.
    const fallback = buildFallback(contract, at(data.locked), w.info)
    const parts = [await signFallback(fallback, contractIdentity(w.buyer.secret, contract)), await signFallback(fallback, contractIdentity(w.seller.secret, contract))]
    const hex = finalizeOnchainFallback(fallback, parts).hex
    const exitDelay = Number(w.info.unilateralExitDelay)
    return { txid: read(hex).id, exitDelay, plan: { value: VALUE, copy: locked, replaced: [], fallback: { hex, deadline: DEADLINE, exitDelay } } satisfies ExitPlan }
  }

  it('pays the fallback after the deadline and the exit delay, with no operator', async () => {
    const { plan, txid, exitDelay } = await openTrade()
    await publishAll(locked)
    const step = () => exitToFallback(plan, bitcoin, bitcoin.fees)
    expect(await step()).toEqual({ kind: 'locked' })
    bitcoin.time += exitDelay
    expect(await step(), 'before the deadline').toEqual({ kind: 'locked' })
    bitcoin.time = DEADLINE
    expect(await step(), 'at the deadline').toEqual({ kind: 'locked' })
    bitcoin.time = DEADLINE + 1
    expect(await step()).toEqual({ kind: 'published', txid })
    expect(await step()).toEqual({ kind: 'waiting', txid })
    expect(await exitToFallback(plan, bitcoin, bitcoin.fees, { rate: 50, replace: true })).toEqual({ kind: 'published', txid })
    bitcoin.mine()
    expect(await step()).toEqual({ kind: 'done', txid })
  })

  it('publishes nothing before the deadline, unless the user says that the operator is gone', async () => {
    const { plan } = await openTrade()
    bitcoin.time = DEADLINE
    expect(await exitToFallback(plan, bitcoin, bitcoin.fees)).toEqual({ kind: 'locked' })
    expect(await exitToFallback(plan, bitcoin, bitcoin.fees, { operatorGone: false })).toEqual({ kind: 'locked' })
    expect(bitcoin.mempool.size).toBe(0)
    expect((await exitToFallback(plan, bitcoin, bitcoin.fees, { operatorGone: true })).kind).toBe('published')
    bitcoin = new TestBitcoin(root)
    bitcoin.time = DEADLINE + 1
    expect((await exitToFallback(plan, bitcoin, bitcoin.fees)).kind).toBe('published')
  })

  it('spends at most a tenth of the trade value on the fallback', async () => {
    const { plan } = await openTrade()
    bitcoin.time = DEADLINE + 1
    const size = exitVbytes(plan)
    expect(await exitToFallback({ ...plan, value: size * 10 - 10 }, bitcoin, bitcoin.fees)).toEqual({ kind: 'costly', sats: size })
    expect((await exitToFallback({ ...plan, value: size * 20 }, bitcoin, bitcoin.fees)).kind).toBe('published')
    expect(bitcoin.rates).toEqual([2])
  })

  it('never spends more than the limit on the full exit, also after a restart, a new fee and a lost answer', async () => {
    const { plan } = await openTrade()
    bitcoin.time = DEADLINE + 1_000_000
    const small = { ...plan, value: 400_000 }
    const send = bitcoin.broadcastTransaction
    let calls = 0
    // Every third answer is lost after the transaction is sent.
    bitcoin.broadcastTransaction = async (...txs) => { const id = await send(...txs); if (++calls % 3 === 0) throw new Error('lost answer'); return id }
    const step = (options = {}) => exitToFallback(small, bitcoin, bitcoin.fees, { rate: 1_000, ...options }).catch(() => ({ kind: 'error' }))
    for (let i = 0; i < 80 && (await step()).kind !== 'done'; i++) {
      if (i % 2) await step({ replace: true })
      bitcoin.mine(3_000)
    }
    expect((await step()).kind).toBe('done')
    const sats = Object.values(bitcoin.record).reduce((sum, n) => sum + n, 0)
    expect(Object.keys(bitcoin.record)).toHaveLength(locked.txs.length + 1)
    expect(sats).toBeLessThanOrEqual(small.value / 10 + locked.txs.length + 1)
    expect(sats).toBeGreaterThan(small.value / 20)
  })

  it('records the fee before it sends, and counts a new fee for one step only one time', async () => {
    bitcoin.broadcastTransaction = async () => { expect(Object.keys(bitcoin.record)).toEqual([amended.txs[0]!.txid]); throw new Error('offline') }
    await expect(publishExit(amended, bitcoin, bitcoin.fees, { rate: 5 })).rejects.toThrow('offline')
    const first = bitcoin.record[amended.txs[0]!.txid]!
    await expect(publishExit(amended, bitcoin, bitcoin.fees, { rate: 2 })).rejects.toThrow('offline')
    expect(bitcoin.record).toEqual({ [amended.txs[0]!.txid]: first })
    await expect(publishExit(amended, bitcoin, bitcoin.fees, { rate: 10 })).rejects.toThrow('offline')
    expect(bitcoin.record).toEqual({ [amended.txs[0]!.txid]: first * 2 })
  })

  it('waits for the full exit delay if the output comes after the deadline', async () => {
    const { plan, exitDelay } = await openTrade()
    bitcoin.time = DEADLINE + 100
    await publishAll(locked)
    const start = bitcoin.confirmed.get(data.locked)!.time
    bitcoin.time = start + exitDelay - 1
    expect(await exitToFallback(plan, bitcoin, bitcoin.fees)).toEqual({ kind: 'locked' })
    bitcoin.time = start + exitDelay
    expect((await exitToFallback(plan, bitcoin, bitcoin.fees)).kind).toBe('published')
  })

  it('counts blocks if the exit delay is less than 512', async () => {
    const { plan } = await openTrade()
    await publishAll(locked)
    bitcoin.time = DEADLINE + 1_000_000
    const start = bitcoin.confirmed.get(data.locked)!.height
    const inBlocks: ExitPlan = { ...plan, fallback: { ...plan.fallback, exitDelay: 20 } }
    bitcoin.height = start + 18
    expect(await exitToFallback(inBlocks, bitcoin, bitcoin.fees)).toEqual({ kind: 'locked' })
    bitcoin.height = start + 19
    expect((await exitToFallback(inBlocks, bitcoin, bitcoin.fees)).kind).toBe('published')
  })

  it.each([true, false])('shows the attack that the defense stops (explorer names the transaction: %s)', async (names) => {
    bitcoin.namesSpender = names
    const { plan } = await openTrade()
    await publishAll(locked)
    bitcoin.time = DEADLINE + 1_000_000
    const defended = Object.assign(new TestBitcoin(root), { height: bitcoin.height, time: bitcoin.time, namesSpender: names })
    for (const [txid, block] of bitcoin.confirmed) defended.confirmed.set(txid, block)
    // Nobody watches: the older fallback succeeds.
    expect((await exitToFallback(plan, bitcoin, bitcoin.fees)).kind).toBe('published')
    expect((await defendExit({ value: VALUE, copy: amended, replaced: [data.locked] }, bitcoin, bitcoin.fees)).kind).toBe('lost')
    // One device watches: the older fallback fails.
    expect((await defendExit({ value: VALUE, copy: amended, replaced: [data.locked] }, defended, defended.fees)).kind).toBe('published')
    expect((await exitToFallback(plan, defended, defended.fees)).kind).toBe('lost')
  })

  it('refuses a settled trade, and shows the cost', async () => {
    await expect(exitToFallback({ value: VALUE, copy: paid, replaced: [] }, bitcoin, bitcoin.fees)).rejects.toThrow(/no open/)
    const { plan } = await openTrade()
    expect(exitVbytes(plan)).toBeGreaterThan(exitVbytes({ copy: locked, replaced: [] }))
    expect(exitVbytes({ copy: amended, replaced: [] })).toBe(amended.txs.reduce((sum, { hex }) => sum + read(hex).vsize + 155, 0))
  })
})
