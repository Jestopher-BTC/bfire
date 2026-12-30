import {
  HttpResponseError,
  Transaction,
  decodeTapscript,
  verifyTapscriptSignatures,
  type OnchainProvider,
  type RestIndexerProvider,
} from '@arkade-os/sdk'
import { schnorr } from '@noble/curves/secp256k1.js'
import { tapLeafHash } from '@scure/btc-signer/payment.js'
import { bytesToHex } from '../../lib/bytes'
import { decodePsbt } from '../offchain'
import type { Outpoint } from './transactions'

/**
 * Every transaction that takes one output from Arkade to Bitcoin, in the order to publish them.
 * It is plain JSON. Save it when the output is new, because the operator can be gone when it is necessary.
 */
export interface ExitCopy {
  v: 1
  tip: Outpoint
  txs: { txid: string; hex: string }[]
}

/** What one device saves for one trade. */
export interface ExitPlan {
  /** The sats that the trade locks or paid out. The fee limits are a share of it. */
  value: number
  /** For the newest contract output or, after a settlement, for the settlement transaction. */
  copy: ExitCopy
  /** Transactions of the older contract outputs: the lock and earlier amendments. */
  replaced: string[]
  /** For an open trade: the on-chain fallback of the newest contract output, with both signatures. */
  fallback?: { hex: string; deadline: number; exitDelay: number }
}

export type ExitStep =
  /** Nothing to do. */
  | { kind: 'quiet' }
  /** This transaction is now sent. */
  | { kind: 'published'; txid: string }
  /** This transaction waits for a block. */
  | { kind: 'waiting'; txid: string }
  /** It is too early: before the deadline, or before the exit delay ends. */
  | { kind: 'locked' }
  /** The full exit costs at least `sats`, with the fees already paid, and that is more than the limit. Ask the user, then set `maxFee`. */
  | { kind: 'costly'; sats: number }
  | { kind: 'done'; txid: string }
  /** The contract output was spent in a different way. Tell the user. Some explorers do not name the transaction. */
  | { kind: 'lost'; txid?: string }

type Indexer = Pick<RestIndexerProvider, 'getVtxoChain' | 'getVirtualTxs'>
export type Bitcoin = Pick<OnchainProvider, 'getTxStatus' | 'getTxOutspends' | 'getChainTip' | 'getMedianTimePast' | 'getFeeRate' | 'broadcastTransaction'>
/** Pays the miner fee through the anchor output. The SDK's `OnchainWallet` does this. It needs confirmed coins on Bitcoin. */
export interface FeeWallet {
  bumpAnchor(parentHex: string, feeRate: number): Promise<[parent: string, child: string]>
  /** One record for each trade. It must survive a restart, or the fee limit starts again. */
  paid: FeeRecord
}

/** The sats paid for each step, by the id of its transaction. A new fee transaction for a step replaces the old one. */
export interface FeeRecord {
  load(): Promise<Record<string, number>>
  save(paid: Record<string, number>): Promise<void>
}

export interface FeeOptions {
  /** In sats for each vB. Without it, the explorer's estimate applies. */
  rate?: number
  /** Send a new fee transaction for the step that waits. The rate must be higher, and the fee wallet needs a coin that is not in use. */
  replace?: boolean
  /**
   * Bitcoin refused a lower fee for this one transaction. It then pays at least `rate`, and can use all of the limit
   * except the current estimate for the later steps. With `last`, it keeps only 1 sat for each vB of them.
   */
  floor?: { txid: string; rate: number; last?: boolean }
  /** The most sats for the full exit, with the fees already paid. Without it, the limit is a share of the trade value. */
  maxFee?: number
}

/**
 * Bitcoin saw the fee transaction and refused it because the fee is too low. Only this error means that a higher fee
 * helps. `needed` is the rate that Bitcoin asked for, if it said so.
 */
export class FeeTooLow extends Error {
  readonly txid: string
  readonly rate: number
  readonly needed: number | undefined
  constructor(txid: string, rate: number, needed: number | undefined, reason: string) {
    super(`Bitcoin refused the fee: ${reason}`)
    this.txid = txid
    this.rate = rate
    this.needed = needed
  }
}

/** The reasons of Bitcoin Core for a fee that is too low. A fault of the explorer or of the fee wallet has none of them. */
const FEE_REASON = /insufficient (anti-DoS )?fee|mempool min fee not met|min relay fee not met|mempool full/i
/**
 * Any other answer that Bitcoin Core itself gave after it checked the transaction: a package result, or code -26.
 * A plain HTTP 400 is not sufficient, because an explorer also answers 400 when its own request to Bitcoin Core timed
 * out, and the transaction can then be in the mempool. `already` means that an earlier try arrived.
 */
const isRejected = (error: unknown) =>
  !/already|known/i.test(String(error)) && /Package rejected|\bcode\W+-26\b/.test(String(error))

/** "less fees than conflicting txs; 0.00001 < 0.00004" or "not enough additional fees to relay; 0.0000001 < 0.000003", in BTC. */
function neededSats(reason: string, paid: number): number | undefined {
  const [, ours, theirs] = /; (\d+\.\d+) < (\d+\.\d+)/.exec(reason) ?? []
  if (!ours || !theirs) return undefined
  const [low, high] = [ours, theirs].map((btc) => Math.round(Number(btc) * 1e8)) as [number, number]
  return paid + high - low
}

const MAX_PAGES = 100
/** The usual depth at which a Bitcoin transaction counts as final. */
const FINAL_DEPTH = 6
const MAX_FEE_RATE = 1_000
/** The fallback pays neither trader, so an app must not spend much on it without a question to the user. */
export const FALLBACK_FEE_SHARE = 0.1
/** The defense saves the full value for the traders. */
export const DEFENSE_FEE_SHARE = 0.5
/** One anchor input, one key-path input and one change output. */
const FEE_CHILD_VBYTES = 155
/** The SDK rule: an exit delay of 512 or more is seconds, otherwise blocks. */
const SECONDS_FROM = 512

// ---------------------------------------------------------------------------
// Save
// ---------------------------------------------------------------------------

async function chainOf(indexer: Indexer, tip: Outpoint) {
  const commitments = new Set<string>()
  const wanted = new Set<string>()
  for (let index = 0, more = true; more; index++) {
    if (index === MAX_PAGES) throw new Error('The history of this output is too long')
    const { chain, page } = await indexer.getVtxoChain(tip, index ? { pageIndex: index } : undefined)
    for (const { txid, type } of chain) (String(type).endsWith('_COMMITMENT') ? commitments : wanted).add(txid)
    more = Boolean(page && page.next > page.current && index + 1 < page.total)
  }
  return { commitments, wanted: [...wanted] }
}

const parents = (tx: Transaction) => Array.from({ length: tx.inputsLength }, (_, index) => bytesToHex(tx.getInput(index).txid!))

/** The operator's tree transactions do not name the output that they spend, so `output` gives it. */
type SpentOutput = { script: Uint8Array; amount: bigint }

/** Check every signature, then put the witness in its place. */
function complete(tx: Transaction, spent: SpentOutput[]): Transaction {
  for (let index = 0; index < tx.inputsLength; index++) {
    const input = tx.getInput(index)
    const [leaf] = input.tapLeafScript ?? []
    if (leaf) {
      const script = leaf[1].subarray(0, leaf[1].length - 1)
      const signers = decodeTapscript(script).params.pubkeys.map((key: Uint8Array) => bytesToHex(key))
      verifyTapscriptSignatures(tx, index, signers, [], undefined, tapLeafHash(script))
      tx.finalizeIdx(index)
      continue
    }
    const signature = input.tapKeySig
    const output = spent[index]!
    if (tx.inputsLength !== 1 || !signature) throw new Error('A signature is missing')
    if (!schnorr.verify(signature, tx.preimageWitnessV1(0, [output.script], 0, [output.amount]), output.script.subarray(2))) {
      throw new Error('A signature is not correct')
    }
    tx.updateInput(0, { finalScriptWitness: [signature] })
  }
  return tx
}

/**
 * Get and check the full path from a confirmed batch to `tip`.
 * It throws if one transaction, link or signature is missing, so a saved copy is always complete.
 * `bitcoin` proves that the path starts at a confirmed batch. The operator's own word is not sufficient: it could
 * call a virtual transaction a batch, and the copy could then never start.
 */
export async function saveExit(indexer: Indexer, tip: Outpoint, bitcoin: Pick<OnchainProvider, 'getRawTransaction' | 'getTxStatus'>): Promise<ExitCopy> {
  const { commitments, wanted } = await chainOf(indexer, tip)
  const psbts = new Map<string, Transaction>()
  for (let start = 0; start < wanted.length; start += 50) {
    const { txs } = await indexer.getVirtualTxs(wanted.slice(start, start + 50))
    for (const tx of txs.map(decodePsbt)) psbts.set(tx.id, tx)
  }
  const batches = new Map<string, Transaction>()
  const batch = async (txid: string) => {
    const known = batches.get(txid)
    if (known) return known
    if (!(await look(bitcoin, txid))?.confirmed) throw new Error('The batch transaction is not confirmed on Bitcoin')
    const tx = Transaction.fromRaw(await bitcoin.getRawTransaction(txid), { allowUnknownOutputs: true })
    if (tx.id !== txid) throw new Error('The explorer showed a different batch transaction')
    batches.set(txid, tx)
    return tx
  }
  const txs: ExitCopy['txs'] = []
  const added = new Set<string>()
  // A stack, because a coin with a long history has a deep path.
  const stack: { txid: string; ready: boolean }[] = [{ txid: tip.txid, ready: false }]
  while (stack.length > 0) {
    const { txid, ready } = stack.pop()!
    if (added.has(txid)) continue
    const tx = psbts.get(txid)
    if (!tx) throw new Error(`The operator did not show transaction ${txid}`)
    if (!ready) {
      stack.push({ txid, ready: true })
      for (const parent of parents(tx)) {
        if (commitments.has(parent)) continue
        if (!psbts.has(parent)) throw new Error(`The operator did not show transaction ${parent}`)
        stack.push({ txid: parent, ready: false })
      }
      continue
    }
    const spent: SpentOutput[] = []
    for (const [index, parent] of parents(tx).entries()) {
      const { index: vout, witnessUtxo } = tx.getInput(index)
      const source = psbts.get(parent) ?? (await batch(parent))
      const { script, amount } = vout! < source.outputsLength ? source.getOutput(vout!) : {}
      if (!script || amount === undefined) throw new Error('A transaction spends an output that does not exist')
      const output = { script, amount }
      if (witnessUtxo && (witnessUtxo.amount !== output.amount || bytesToHex(witnessUtxo.script) !== bytesToHex(output.script))) {
        throw new Error('A transaction does not spend the output that it names')
      }
      spent.push(output)
    }
    txs.push({ txid, hex: complete(tx, spent).hex })
    added.add(txid)
  }
  return { v: 1, tip: { txid: tip.txid, vout: tip.vout }, txs }
}

/** The most virtual bytes that a device pays for, with one fee transaction for each step. */
export const exitVbytes = (plan: Pick<ExitPlan, 'copy' | 'fallback'>): number =>
  vbytes([...plan.copy.txs.map(({ hex }) => hex), ...(plan.fallback ? [plan.fallback.hex] : [])])
const vbytes = (all: string[]) => all.reduce((total, hex) => total + vsize(hex) + FEE_CHILD_VBYTES, 0)

// ---------------------------------------------------------------------------
// Publish
// ---------------------------------------------------------------------------

/** BIP 141. The library's own `vsize` refuses a fee transaction, because an anchor input has no signature. */
const vsize = (hex: string) => Math.ceil((read(hex).toBytes(true, false).length * 3 + hex.length / 2) / 4)
const read = (hex: string) => Transaction.fromRaw(Uint8Array.from(hex.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16)), { allowUnknownOutputs: true })

type Seen = Awaited<ReturnType<Bitcoin['getTxStatus']>> | null

/** `null` only if the explorer says that it does not know the transaction. A network fault throws, and never looks like "not there". */
async function look(bitcoin: Pick<Bitcoin, 'getTxStatus'>, txid: string): Promise<Seen> {
  try {
    return await bitcoin.getTxStatus(txid)
  } catch (error) {
    if (error instanceof HttpResponseError && error.status === 404) return null
    throw error
  }
}

const lost = ({ txid }: { txid?: string }): ExitStep => (txid ? { kind: 'lost', txid } : { kind: 'lost' })

type SavedTx = ExitCopy['txs'][number]

/** `remaining` has the transactions that this device still pays for, with `tx` first. */
async function publish(tx: SavedTx, remaining: string[], bitcoin: Bitcoin, fees: FeeWallet, options: FeeOptions): Promise<ExitStep> {
  const paid = await fees.paid.load()
  const spent = Object.entries(paid).reduce((total, [txid, sats]) => (txid === tx.txid ? total : total + sats), 0)
  const left = (options.maxFee ?? Infinity) - spent
  const size = vbytes(remaining)
  // At 1 sat for each vB, the size is also the lowest cost.
  const floor = options.floor?.txid === tx.txid ? options.floor : undefined
  const share = left / size
  const later = vbytes(remaining.slice(1))
  const estimate = Math.max((await bitcoin.getFeeRate()) ?? 1, 1)
  const reserve = later * (floor?.last ? 1 : Math.min(estimate, share))
  const highest = Math.min(MAX_FEE_RATE, floor ? (left - reserve) / (size - later) : share)
  // This form also refuses a limit that is not a number.
  if (!(highest >= 1)) return { kind: 'costly', sats: spent + size }
  const rate = Math.min(Math.max(options.rate ?? estimate, floor?.rate ?? 1, 1), highest)
  const [parent, child] = await fees.bumpAnchor(tx.hex, rate)
  // The real size, because a fee wallet with many small coins makes a larger transaction.
  // The fee wallet pays for its own estimate, which can be up to 1 vB larger for each input.
  const cost = Math.ceil(rate * (vsize(parent) + Math.max(vsize(child) + read(child).inputsLength, FEE_CHILD_VBYTES)))
  if (cost > Math.ceil(left)) return { kind: 'costly', sats: spent + cost }
  // Save first. After a lost answer or a restart, the record can then be too high but never too low.
  await fees.paid.save({ ...paid, [tx.txid]: Math.max(cost, paid[tx.txid] ?? 0) })
  try {
    await bitcoin.broadcastTransaction(parent, child)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    const low = FEE_REASON.test(reason)
    // This fee was certainly not paid. After any other fault, the transaction can still arrive, so it counts.
    if (low || isRejected(error)) await fees.paid.save(paid)
    if (!low) throw error
    const needed = neededSats(reason, cost)
    // One more sat for each vB, because Bitcoin asks for more than the conflict, and also for its own relay.
    throw new FeeTooLow(tx.txid, rate, needed === undefined ? undefined : needed / (cost / rate) + 1, reason)
  }
  return { kind: 'published', txid: tx.txid }
}

/** `later` has transactions that follow this path. They count for the fee limit only. */
async function advance(txs: SavedTx[], later: string[], bitcoin: Bitcoin, fees: FeeWallet, options: FeeOptions): Promise<ExitStep> {
  const target = txs.at(-1)
  if (!target) throw new Error('The saved exit is not complete')
  if ((await look(bitcoin, target.txid))?.confirmed) return { kind: 'done', txid: target.txid }
  for (const [index, tx] of txs.entries()) {
    const seen = await look(bitcoin, tx.txid)
    if (!seen || (!seen.confirmed && options.replace)) {
      return publish(tx, [...txs.slice(index).map(({ hex }) => hex), ...later], bitcoin, fees, options)
    }
    if (!seen.confirmed) return { kind: 'waiting', txid: tx.txid }
  }
  throw new Error('The saved exit is not complete')
}

/** Send the next transaction of the path. Call it again after each block. It continues from any point after a restart. */
export const publishExit = (copy: ExitCopy, bitcoin: Bitcoin, fees: FeeWallet, options: FeeOptions = {}): Promise<ExitStep> =>
  advance(copy.txs, [], bitcoin, fees, options)

interface PathStep {
  saved: SavedTx
  parents: string[]
  /** The operator alone can take the output of a checkpoint after the checkpoint delay. */
  checkpoint: boolean
}

/**
 * The structure of the path, from the transactions and not from the operator's labels. A tree transaction has one
 * key-path signature. After the tree, checkpoints and Arkade transactions alternate.
 */
function pathSteps(copy: ExitCopy): PathStep[] {
  const checkpoints = new Set<string>()
  return copy.txs.map((saved) => {
    const tx = read(saved.hex)
    const from = parents(tx)
    const tree = tx.getInput(0).finalScriptWitness?.length === 1
    const checkpoint = !tree && !from.some((parent) => checkpoints.has(parent))
    if (checkpoint) checkpoints.add(saved.txid)
    return { saved, parents: from, checkpoint }
  })
}

/** How many keys sign for the output that this transaction spends. A trader's own coin has two, a contract output has three. */
const signers = (hex: string): number => {
  const script = read(hex).getInput(0).finalScriptWitness?.at(-2)
  return script ? decodeTapscript(script).params.pubkeys.length : 0
}

/** The scripts that show the trade of `tip`: of its own output and, after an amendment or a settlement, of each output that it spends. */
export function scriptsOf(copy: ExitCopy): string[] {
  const txs = new Map(copy.txs.map(({ txid, hex }) => [txid, read(hex)]))
  const last = txs.get(copy.tip.txid)!
  // An Arkade transaction spends each output through a checkpoint.
  const spent = parents(last).flatMap((checkpoint) => {
    const input = txs.get(checkpoint)?.getInput(0)
    return input ? [txs.get(bytesToHex(input.txid!))?.getOutput(input.index!).script] : []
  })
  return [last.getOutput(copy.tip.vout).script, ...spent].flatMap((script) => (script ? [bytesToHex(script)] : []))
}

/**
 * Read the plan for `defendExit` from the path alone, for a device that knows only the output.
 * `replaced` also has the contract outputs of earlier trades, if a coin of this trade came from one of them. The same
 * attack works there, and it takes the coin away from this trade.
 */
export function planFromCopy(copy: ExitCopy): ExitPlan {
  const steps = pathSteps(copy)
  const outputs = new Map(steps.map(({ saved }) => [saved.txid, read(saved.hex)]))
  const sats = ({ txid, vout }: Outpoint) => Number(outputs.get(txid)?.getOutput(vout).amount ?? 0n)
  const spends = steps.filter(({ saved, checkpoint }) => checkpoint && signers(saved.hex) >= 3)
    .map(({ saved, parents: [txid] }) => ({ checkpoint: saved.txid, txid: txid!, vout: outputs.get(saved.txid)!.getInput(0).index! }))
  const last = steps.at(-1)!
  // After a settlement, the value is the contract output that the settlement paid out.
  const settled = spends.filter(({ checkpoint }) => last.parents.includes(checkpoint)).map(sats)
  return { value: Math.max(sats(copy.tip), ...settled), copy, replaced: [...new Set(spends.map(({ txid }) => txid))] }
}

/** `target` and everything that must be on Bitcoin before it, in order. */
function pathTo(steps: PathStep[], target: string): SavedTx[] {
  const wanted = new Set([target])
  for (const step of [...steps].reverse()) if (wanted.has(step.saved.txid)) step.parents.forEach((parent) => wanted.add(parent))
  return steps.filter(({ saved }) => wanted.has(saved.txid)).map(({ saved }) => saved)
}

/**
 * Protect the funds of a trade when another person publishes a part of its history.
 *
 * 1. An older contract output. An amendment or a settlement does not cancel its on-chain fallback. A trader can still
 *    use that fallback after the older deadline and the exit delay.
 * 2. A checkpoint. After the checkpoint delay, the operator alone can take its output.
 *
 * In both cases, the next transaction in the path has no delay, so it always wins if this device publishes it in time.
 * The delays start when the other person's transaction confirms. Until then this pays nothing, or a transaction with a
 * very small fee could make this device pay for it.
 *
 * Call this for every trade, from the lock until `exitIsOver`, and more often than half of the shorter of the two delays.
 * It does nothing while neither case is on Bitcoin.
 */
export async function defendExit(plan: ExitPlan, bitcoin: Bitcoin, fees: FeeWallet, options: FeeOptions = {}): Promise<ExitStep> {
  const steps = pathSteps(plan.copy)
  const child = (txid: string) => steps.find((step) => step.parents.includes(txid))?.saved.txid
  let found: string | undefined
  let target: string | undefined
  let coming: string | undefined
  for (const txid of plan.replaced) {
    const seen = await look(bitcoin, txid)
    if (seen?.confirmed) [found, target] = [txid, plan.copy.tip.txid]
    else if (seen) coming = txid
  }
  for (const { saved, checkpoint } of target ? [] : steps) {
    const next = checkpoint ? child(saved.txid) : undefined
    if (!next || target) continue
    const seen = await look(bitcoin, saved.txid)
    // The next transaction counts only when it confirms. Another person can send it with a fee that is too small.
    if (seen?.confirmed && !(await look(bitcoin, next))?.confirmed) [found, target] = [saved.txid, next]
    else if (seen && !seen.confirmed) coming ??= saved.txid
  }
  if (!found || !target) return coming ? { kind: 'waiting', txid: coming } : { kind: 'quiet' }
  try {
    return await advance(pathTo(steps, target), [], bitcoin, fees, { ...options, maxFee: options.maxFee ?? plan.value * DEFENSE_FEE_SHARE })
  } catch (error) {
    // The output that matters is always output 0. If our own next transaction is not there, a different one spent it.
    const next = child(found)
    const [spend] = await bitcoin.getTxOutspends(found).catch(() => [])
    if (next && spend?.spent && !(await look(bitcoin, next))) return lost(spend)
    throw error
  }
}

/**
 * True when no more transactions of the path can come to Bitcoin, so there is nothing to defend. This is so when the
 * newest output is confirmed, or when each remaining transaction needs an output that a different one spent, such as the
 * operator's sweep. Both need six confirmations, because a transaction without them can still be replaced or disappear. An expiry time alone does not prove it: the operator can sweep late, and cannot sweep a published leaf.
 */
export async function exitIsOver(copy: ExitCopy, bitcoin: Pick<Bitcoin, 'getTxStatus' | 'getTxOutspends' | 'getChainTip'>): Promise<boolean> {
  const { height } = await bitcoin.getChainTip()
  const final = (block: number | undefined) => block !== undefined && height - block + 1 >= FINAL_DEPTH
  const newest = await look(bitcoin, copy.tip.txid)
  if (newest?.confirmed && final(newest.blockHeight)) return true
  const saved = new Set(copy.txs.map(({ txid }) => txid))
  const possible = new Map<string, 'sent' | 'open' | 'never'>()
  for (const { txid, hex } of copy.txs) {
    const seen = await look(bitcoin, txid)
    if (seen) {
      if (!seen.confirmed || !final(seen.blockHeight)) return false
      possible.set(txid, 'sent')
      continue
    }
    const tx = read(hex)
    let state: 'open' | 'never' = 'open'
    for (const [index, parent] of parents(tx).entries()) {
      const before = saved.has(parent) ? possible.get(parent) : 'sent'
      // The transaction itself is not there, so a spent output went to a different one.
      if (before === 'never') state = 'never'
      if (before !== 'sent') continue
      // The explorers show the block of the spend. The SDK type does not name it. Without a block, it is not final.
      const spend = (await bitcoin.getTxOutspends(parent))[tx.getInput(index).index!] as { spent: boolean; status?: { block_height?: number } } | undefined
      if (spend?.spent && final(spend.status?.block_height)) state = 'never'
    }
    possible.set(txid, state)
  }
  return ![...possible.values()].includes('open')
}

/** The BIP 68 and BIP 113 rules for the fallback transaction. */
async function fallbackIsOpen(fallback: NonNullable<ExitPlan['fallback']>, contract: { blockHeight: number; blockTime: number }, bitcoin: Bitcoin) {
  const tip = await bitcoin.getChainTip()
  if (tip.time <= fallback.deadline) return false
  if (fallback.exitDelay < SECONDS_FROM) return tip.height + 1 >= contract.blockHeight + fallback.exitDelay
  const start = (await bitcoin.getMedianTimePast?.(contract.blockHeight - 1)) ?? contract.blockTime
  return tip.time >= start + fallback.exitDelay
}

/**
 * Complete the deadline without the operator: publish the contract output, wait, then publish the fallback.
 *
 * To publish the contract output cannot be undone, and it ends every settlement inside Arkade. Before the deadline this
 * does nothing, unless the user confirmed that the operator is gone (`operatorGone`).
 */
export async function exitToFallback(
  plan: ExitPlan,
  bitcoin: Bitcoin,
  fees: FeeWallet,
  options: FeeOptions & { operatorGone?: boolean } = {},
): Promise<ExitStep> {
  const { fallback, copy } = plan
  if (!fallback) throw new Error('This trade has no open contract output')
  const contract = await look(bitcoin, copy.tip.txid)
  if (!contract && !options.operatorGone && (await bitcoin.getChainTip()).time <= fallback.deadline) return { kind: 'locked' }
  const limits = { ...options, maxFee: options.maxFee ?? plan.value * FALLBACK_FEE_SHARE }
  if (!contract?.confirmed) return advance(copy.txs, [fallback.hex], bitcoin, fees, limits)
  const saved = { txid: read(fallback.hex).id, hex: fallback.hex }
  const seen = await look(bitcoin, saved.txid)
  if (seen?.confirmed) return { kind: 'done', txid: saved.txid }
  if (seen) return options.replace ? publish(saved, [saved.hex], bitcoin, fees, limits) : { kind: 'waiting', txid: saved.txid }
  const [spend] = await bitcoin.getTxOutspends(copy.tip.txid)
  if (spend?.spent && spend.txid !== saved.txid) return lost(spend)
  if (!(await fallbackIsOpen(fallback, contract, bitcoin))) return { kind: 'locked' }
  return publish(saved, [saved.hex], bitcoin, fees, limits)
}
