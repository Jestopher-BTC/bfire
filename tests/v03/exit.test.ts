/**
 * The exit to Bitcoin without the operator, and the defense against an older contract output.
 * The transactions are real: the Mutinynet operator signed them in a funded test trade.
 */
import { HttpResponseError, Transaction, sequenceToTimelock } from '@arkade-os/sdk'
import { beforeEach, describe, expect, it } from 'vitest'
import { bytesToHex, hexToBytes } from '../../src/lib/bytes'
import { decodePsbt, encodePsbt } from '../../src/ark/offchain'
import { buildBondContract, contractIdentity } from '../../src/ark/bondEscrow1/contract'
import { defendExit, exitToFallback, exitVbytes, publishExit, saveExit, type Bitcoin, type ExitCopy, type ExitPlan } from '../../src/ark/bondEscrow1/exit'
import { buildFallback, finalizeOnchainFallback, signFallback } from '../../src/ark/bondEscrow1/transactions'
import { agreementFromOffer, parseOfferBody } from '../../src/protocol/v03/agreement'
import data from './exit-mutinynet.json'
import { DEADLINE, NOW, PROFILES, makeWorld } from './world'

const read = (hex: string) => Transaction.fromRaw(hexToBytes(hex), { allowUnknownOutputs: true })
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
  fees = { bumpAnchor: async (hex: string, rate: number): Promise<[string, string]> => { this.rates.push(rate); return [hex, 'child'] } }
}

/** The batch transaction on Bitcoin proves the first signature in the path. */
const batch = { getRawTransaction: async () => hexToBytes(data.batch) }
const root = data.chains[data.locked as keyof typeof data.chains].find(({ type }) => type.endsWith('COMMITMENT'))!.txid
let bitcoin: TestBitcoin
let locked: ExitCopy
let amended: ExitCopy
let paid: ExitCopy
beforeEach(async () => {
  bitcoin = new TestBitcoin(root)
  locked = await saveExit(indexer(), at(data.locked))
  amended = await saveExit(indexer(), at(data.amended))
  paid = await saveExit(indexer(), at(data.paid))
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

  it('gives the same copy with a check of the batch transaction', async () => {
    expect(await saveExit(indexer(), at(data.amended), batch)).toEqual(amended)
  })

  it('reads every page', async () => {
    expect(await saveExit(indexer(undefined, 3), at(data.amended))).toEqual(amended)
  })

  it('refuses a missing transaction', async () => {
    for (const { txid } of amended.txs) await expect(saveExit(indexer((tx) => (tx.id === txid ? null : tx)), at(data.amended))).rejects.toThrow(/did not show/)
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

  it('refuses a batch transaction that is not the correct one', async () => {
    const other = hexToBytes(amended.txs[1]!.hex)
    await expect(saveExit(indexer(), at(data.amended), { getRawTransaction: async () => other })).rejects.toThrow(/different batch/)
  })

  it('refuses a transaction that names a different value for its input', async () => {
    const change = (tx: Transaction) => {
      if (tx.id === data.amended) tx.updateInput(0, { witnessUtxo: { ...tx.getInput(0).witnessUtxo!, amount: 1n } }, true)
      return tx
    }
    await expect(saveExit(indexer(change), at(data.amended))).rejects.toThrow(/does not spend/)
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
  })

  it('limits the fee rate', async () => {
    await publishExit(amended, bitcoin, bitcoin.fees, { rate: 1e9 })
    bitcoin.mine()
    await publishExit(amended, bitcoin, bitcoin.fees, { rate: 0 })
    expect(bitcoin.rates).toEqual([1_000, 1])
  })
})

describe('defense against an older contract output', () => {
  const plan = (copy: ExitCopy, replaced: string[]): ExitPlan => ({ copy, replaced })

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

  it('acts as soon as the older output is in the mempool', async () => {
    for (const { txid } of locked.txs.slice(0, -1)) bitcoin.confirmed.set(txid, { height: 2, time: 2 })
    bitcoin.send(locked.txs.at(-1)!.hex)
    expect(await defendExit(plan(amended, [data.locked]), bitcoin, bitcoin.fees)).toEqual({ kind: 'waiting', txid: data.locked })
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
    return { txid: read(hex).id, exitDelay, plan: { copy: locked, replaced: [], fallback: { hex, deadline: DEADLINE, exitDelay } } satisfies ExitPlan }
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
    expect((await defendExit({ copy: amended, replaced: [data.locked] }, bitcoin, bitcoin.fees)).kind).toBe('lost')
    // One device watches: the older fallback fails.
    expect((await defendExit({ copy: amended, replaced: [data.locked] }, defended, defended.fees)).kind).toBe('published')
    expect((await exitToFallback(plan, defended, defended.fees)).kind).toBe('lost')
  })

  it('refuses a settled trade, and shows the cost', async () => {
    await expect(exitToFallback({ copy: paid, replaced: [] }, bitcoin, bitcoin.fees)).rejects.toThrow(/no open/)
    const { plan } = await openTrade()
    expect(exitVbytes(plan)).toBeGreaterThan(exitVbytes({ copy: locked, replaced: [] }))
    expect(exitVbytes({ copy: amended, replaced: [] })).toBe(amended.txs.reduce((sum, { hex }) => sum + read(hex).vsize + 155, 0))
  })
})
