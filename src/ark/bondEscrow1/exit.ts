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
  /** Bitcoin does not accept the fallback before the deadline and the exit delay. */
  | { kind: 'locked' }
  | { kind: 'done'; txid: string }
  /** The contract output was spent in a different way. Tell the user. Some explorers do not name the transaction. */
  | { kind: 'lost'; txid?: string }

type Indexer = Pick<RestIndexerProvider, 'getVtxoChain' | 'getVirtualTxs'>
export type Bitcoin = Pick<OnchainProvider, 'getTxStatus' | 'getTxOutspends' | 'getChainTip' | 'getMedianTimePast' | 'getFeeRate' | 'broadcastTransaction'>
/** Pays the miner fee through the anchor output. The SDK's `OnchainWallet` does this. It needs confirmed coins on Bitcoin. */
export interface FeeWallet {
  bumpAnchor(parentHex: string, feeRate: number): Promise<[parent: string, child: string]>
}

export interface FeeOptions {
  /** In sats for each vB. Without it, the explorer's estimate applies. */
  rate?: number
  /** Send a new fee transaction for the step that waits. The rate must be higher, and the fee wallet needs a coin that is not in use. */
  replace?: boolean
}

const MAX_PAGES = 100
const MAX_FEE_RATE = 1_000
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
type SpentOutput = { script: Uint8Array; amount: bigint } | null

/** Check every signature, then put the witness in its place. `null` means that the batch transaction is not available. */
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
    const output = spent[index]
    if (tx.inputsLength !== 1 || !signature) throw new Error('A signature is missing')
    if (output && !schnorr.verify(signature, tx.preimageWitnessV1(0, [output.script], 0, [output.amount]), output.script.subarray(2))) {
      throw new Error('A signature is not correct')
    }
    tx.updateInput(0, { finalScriptWitness: [signature] })
  }
  return tx
}

/**
 * Get and check the full path from a confirmed batch to `tip`.
 * It throws if one transaction, link or signature is missing, so a saved copy is always complete.
 * `bitcoin` gives the batch transaction. Without it, the first signature in the path is present but not checked.
 */
export async function saveExit(indexer: Indexer, tip: Outpoint, bitcoin?: Pick<OnchainProvider, 'getRawTransaction'>): Promise<ExitCopy> {
  const { commitments, wanted } = await chainOf(indexer, tip)
  const psbts = new Map<string, Transaction>()
  for (let start = 0; start < wanted.length; start += 50) {
    const { txs } = await indexer.getVirtualTxs(wanted.slice(start, start + 50))
    for (const tx of txs.map(decodePsbt)) psbts.set(tx.id, tx)
  }
  const batches = new Map<string, Transaction>()
  const batch = async (txid: string) => {
    if (!bitcoin) return null
    const tx = batches.get(txid) ?? Transaction.fromRaw(await bitcoin.getRawTransaction(txid), { allowUnknownOutputs: true })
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
      const { script, amount } = source?.getOutput(vout!) ?? {}
      const output = script && amount !== undefined ? { script, amount } : null
      if (source && !output) throw new Error('A transaction spends an output that does not exist')
      if (output && witnessUtxo && (witnessUtxo.amount !== output.amount || bytesToHex(witnessUtxo.script) !== bytesToHex(output.script))) {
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
export function exitVbytes(plan: ExitPlan): number {
  const all = [...plan.copy.txs.map(({ hex }) => hex), ...(plan.fallback ? [plan.fallback.hex] : [])]
  return all.reduce((total, hex) => total + read(hex).vsize + FEE_CHILD_VBYTES, 0)
}

// ---------------------------------------------------------------------------
// Publish
// ---------------------------------------------------------------------------

const read = (hex: string) => Transaction.fromRaw(Uint8Array.from(hex.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16)), { allowUnknownOutputs: true })

type Seen = Awaited<ReturnType<Bitcoin['getTxStatus']>> | null

/** `null` only if the explorer says that it does not know the transaction. A network fault throws, and never looks like "not there". */
async function look(bitcoin: Bitcoin, txid: string): Promise<Seen> {
  try {
    return await bitcoin.getTxStatus(txid)
  } catch (error) {
    if (error instanceof HttpResponseError && error.status === 404) return null
    throw error
  }
}

const lost = ({ txid }: { txid?: string }): ExitStep => (txid ? { kind: 'lost', txid } : { kind: 'lost' })

async function publish(tx: { txid: string; hex: string }, bitcoin: Bitcoin, fees: FeeWallet, options: FeeOptions = {}): Promise<ExitStep> {
  const rate = Math.min(Math.max(options.rate ?? (await bitcoin.getFeeRate()) ?? 1, 1), MAX_FEE_RATE)
  await bitcoin.broadcastTransaction(...(await fees.bumpAnchor(tx.hex, rate)))
  return { kind: 'published', txid: tx.txid }
}

/** Send the next transaction of the path. Call it again after each block. It continues from any point after a restart. */
export async function publishExit(copy: ExitCopy, bitcoin: Bitcoin, fees: FeeWallet, options: FeeOptions = {}): Promise<ExitStep> {
  if ((await look(bitcoin, copy.tip.txid))?.confirmed) return { kind: 'done', txid: copy.tip.txid }
  for (const tx of copy.txs) {
    const seen = await look(bitcoin, tx.txid)
    if (!seen || (!seen.confirmed && options.replace)) return publish(tx, bitcoin, fees, options)
    if (!seen.confirmed) return { kind: 'waiting', txid: tx.txid }
  }
  throw new Error('The saved exit is not complete')
}

/**
 * Protect a trade from an older contract output.
 *
 * An amendment or a settlement does not cancel the on-chain fallback of the output that it spends. A trader who
 * publishes the older output can still use that fallback after the older deadline and the exit delay. The next
 * transaction in the path has no delay, so it always wins if this device publishes it in time.
 *
 * Call this more often than the exit delay, until the coins of the trade expire. It does nothing while the older
 * outputs are not on Bitcoin.
 */
export async function defendExit(plan: ExitPlan, bitcoin: Bitcoin, fees: FeeWallet, options: FeeOptions = {}): Promise<ExitStep> {
  let found: string | undefined
  for (const txid of plan.replaced) if (await look(bitcoin, txid)) found = txid
  if (!found) return { kind: 'quiet' }
  try {
    return await publishExit(plan.copy, bitcoin, fees, options)
  } catch (error) {
    // The contract output is always output 0. If our own next transaction is not there, a different one spent it.
    const next = plan.copy.txs.find(({ hex }) => {
      const tx = read(hex)
      return parents(tx).some((parent, index) => parent === found && tx.getInput(index).index === 0)
    })
    const [spend] = await bitcoin.getTxOutspends(found).catch(() => [])
    if (next && spend?.spent && !(await look(bitcoin, next.txid))) return lost(spend)
    throw error
  }
}

/** The BIP 68 and BIP 113 rules for the fallback transaction. */
async function fallbackIsOpen(fallback: NonNullable<ExitPlan['fallback']>, contract: { blockHeight: number; blockTime: number }, bitcoin: Bitcoin) {
  const tip = await bitcoin.getChainTip()
  if (tip.time <= fallback.deadline) return false
  if (fallback.exitDelay < SECONDS_FROM) return tip.height + 1 >= contract.blockHeight + fallback.exitDelay
  const start = (await bitcoin.getMedianTimePast?.(contract.blockHeight - 1)) ?? contract.blockTime
  return tip.time >= start + fallback.exitDelay
}

/** Complete the deadline without the operator: publish the contract output, wait, then publish the fallback. */
export async function exitToFallback(plan: ExitPlan, bitcoin: Bitcoin, fees: FeeWallet, options: FeeOptions = {}): Promise<ExitStep> {
  const { fallback, copy } = plan
  if (!fallback) throw new Error('This trade has no open contract output')
  const step = await publishExit(copy, bitcoin, fees, options)
  if (step.kind !== 'done') return step
  const txid = read(fallback.hex).id
  const seen = await look(bitcoin, txid)
  if (seen?.confirmed) return { kind: 'done', txid }
  if (seen) return options.replace ? publish({ txid, hex: fallback.hex }, bitcoin, fees, options) : { kind: 'waiting', txid }
  const [spend] = await bitcoin.getTxOutspends(copy.tip.txid)
  if (spend?.spent && spend.txid !== txid) return lost(spend)
  const contract = await look(bitcoin, copy.tip.txid)
  if (!contract?.confirmed || !(await fallbackIsOpen(fallback, contract, bitcoin))) return { kind: 'locked' }
  return publish({ txid, hex: fallback.hex }, bitcoin, fees, options)
}
