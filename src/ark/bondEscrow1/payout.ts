/**
 * Agreed payout on Bitcoin through the `exit` leaf (bond-escrow-arkade/1, section 7.1).
 *
 * The four choices below are the safer ones. Change one constant to change the transaction.
 * Both apps must use the same values, or they build different transactions.
 */
import { P2A, Transaction, timelockToSequence, verifyTapscriptSignatures, type Identity } from '@arkade-os/sdk'
import { tapLeafHash } from '@scure/btc-signer/payment.js'
import { bytesToHex, hexToBytes } from '../../lib/bytes'
import type { Allocation, Role } from '../../protocol/v03/types'
import { decodePsbt, encodePsbt } from '../offchain'
import type { BondContract } from './contract'
import { DEFENSE_FEE_SHARE, type Bitcoin } from './exit'
import { DUST_SATS, addressScript, bondEscrow1, bondParams, partyData } from './terms'
import type { Outpoint } from './transactions'

/** Output 0 pays the seller, then the buyer. Same order as a settlement inside Arkade. */
export const PAYOUT_ORDER: readonly Role[] = ['seller', 'buyer']
/** Omit an output of 0, so the transaction stays small and both devices agree. */
export const OMIT_ZERO_OUTPUTS = true
/** Pay only the `payout` scripts of the two traders. */
export const PAYOUT_SCRIPTS = 'payout' as const
/** This device signs at most one allocation for one contract output. */
export const ONE_ALLOCATION_PER_OUTPUT = true
/** Same share as the defense: the payout saves the funds for the traders. */
export const PAYOUT_FEE_SHARE = DEFENSE_FEE_SHARE

const refuse = (error: string | null) => {
  if (error) throw new Error(error)
}

/** The Bitcoin outputs of a payout, without the anchor. */
export function payoutOutputs(contract: BondContract, allocation: Allocation): { script: Uint8Array; amount: bigint }[] {
  refuse(bondEscrow1.allocationError(contract.agreement, allocation))
  if (PAYOUT_SCRIPTS !== 'payout') throw new Error('This payout pays only the payout addresses')
  const outputs = PAYOUT_ORDER.map((role) => ({
    script: addressScript(partyData(contract.agreement[role]).payout),
    amount: BigInt(allocation[role]),
  }))
  for (const { amount } of outputs) {
    if (amount > 0n && amount < BigInt(DUST_SATS)) throw new Error(`Each amount must be 0 or at least ${DUST_SATS} sats`)
  }
  return OMIT_ZERO_OUTPUTS ? outputs.filter(({ amount }) => amount > 0n) : outputs
}

/** The unsigned payout. Version 3, `nLockTime` 0, the sequence of `exitDelay`, then the anchor. */
export function buildPayoutTx(contract: BondContract, coin: Outpoint, allocation: Allocation): Transaction {
  const tx = new Transaction({ version: 3, lockTime: 0 })
  tx.addInput({
    txid: coin.txid,
    index: coin.vout,
    sequence: timelockToSequence(contract.exitDelay),
    witnessUtxo: { script: contract.pkScript, amount: BigInt(contract.total) },
    tapLeafScript: [contract.leaves.exit],
  })
  for (const output of payoutOutputs(contract, allocation)) tx.addOutput(output)
  tx.addOutput(P2A)
  return tx
}

export async function signPayout(tx: Transaction, identity: Identity): Promise<string> {
  return encodePsbt(await identity.sign(tx.clone(), [0]))
}

const leafHashOf = (tx: Transaction) => {
  const leaves = tx.getInput(0).tapLeafScript ?? []
  if (leaves.length !== 1) throw new Error('An input must use exactly one spend path')
  const script = leaves[0]![1]
  return tapLeafHash(script.subarray(0, script.length - 1), script[script.length - 1])
}

const readSignature = (tx: Transaction, key: string) =>
  tx.getInput(0).tapScriptSig?.find(([data]) => bytesToHex(data.pubKey) === key)?.[1]

function copySignature(from: Transaction, to: Transaction, key: string) {
  const leafHash = leafHashOf(to)
  const wanted = bytesToHex(leafHash)
  const match = from.getInput(0).tapScriptSig?.find(
    ([data]) => bytesToHex(data.pubKey) === key && bytesToHex(data.leafHash) === wanted,
  )
  if (!match) throw new Error('A signature is missing or is for a different spend path')
  to.updateInput(0, { tapScriptSig: [[{ pubKey: hexToBytes(key), leafHash }, match[1]]] })
  verifyTapscriptSignatures(to, 0, [key], [], undefined, leafHash)
}

/** Check the other device's PSBT against the transaction that this device built. */
export function assertPeerPayout(expected: Transaction, received: unknown, peerKey: string): string {
  const data = received as { tx?: unknown } | null
  if (!data || typeof data !== 'object' || typeof data.tx !== 'string') throw new Error('The payout signature is missing')
  const theirs = decodePsbt(data.tx)
  if (theirs.id !== expected.id) throw new Error('The other device signed a different payout')
  const tx = expected.clone()
  copySignature(theirs, tx, peerKey)
  return encodePsbt(tx)
}

/** Both signatures, ready for Bitcoin. */
export function finalizePayout(expected: Transaction, contract: BondContract, parts: string[]): Transaction {
  const tx = expected.clone()
  const { buyer, seller } = contract.signers
  for (const [index, key] of [buyer, seller].entries()) {
    const source = parts.map(decodePsbt).find((part) => readSignature(part, key))
    if (!source || source.id !== tx.id) throw new Error(`The ${index === 0 ? 'buyer' : 'seller'} signature is missing`)
    copySignature(source, tx, key)
  }
  const [controlBlock, leaf] = contract.leaves.exit
  const { version, internalKey, merklePath } = controlBlock
  const control = Uint8Array.from([version, ...internalKey, ...merklePath.flatMap((node) => [...node])])
  tx.updateInput(0, {
    finalScriptWitness: [readSignature(tx, seller)!, readSignature(tx, buyer)!, leaf.subarray(0, leaf.length - 1), control],
  })
  return tx
}

const SECONDS_FROM = 512

/** True when the `exit` leaf can spend the confirmed contract output. */
export async function payoutIsOpen(
  contract: { blockHeight: number; blockTime: number },
  exitDelay: number,
  bitcoin: Bitcoin,
): Promise<boolean> {
  const tip = await bitcoin.getChainTip()
  if (exitDelay < SECONDS_FROM) return tip.height + 1 >= contract.blockHeight + exitDelay
  const start = (await bitcoin.getMedianTimePast?.(contract.blockHeight - 1)) ?? contract.blockTime
  return tip.time >= start + exitDelay
}

/**
 * The time when the `onchain` fallback becomes valid. Before it, an agreed payout is the only way to pay the traders.
 * `at` is Unix seconds when the delay is in seconds. For a delay in blocks, `at` is null and the height decides.
 */
export async function lastSafeTime(
  fallback: { deadline: number; exitDelay: number },
  contract: { blockHeight: number; blockTime: number },
  bitcoin: Bitcoin,
): Promise<{ at: number | null; fallbackOpen: boolean }> {
  const tip = await bitcoin.getChainTip()
  if (fallback.exitDelay < SECONDS_FROM) {
    const open = tip.time > fallback.deadline && tip.height + 1 >= contract.blockHeight + fallback.exitDelay
    return { at: null, fallbackOpen: open }
  }
  const start = (await bitcoin.getMedianTimePast?.(contract.blockHeight - 1)) ?? contract.blockTime
  const at = Math.max(fallback.deadline + 1, start + fallback.exitDelay)
  return { at, fallbackOpen: tip.time >= at }
}

/** True when this device already signed a different allocation for this output. */
export function signedOtherAllocation(
  signed: { output: string; buyer: number; seller: number } | undefined,
  output: string,
  allocation: Allocation,
): boolean {
  if (!ONE_ALLOCATION_PER_OUTPUT || !signed || signed.output !== output) return false
  return signed.buyer !== allocation.buyer || signed.seller !== allocation.seller
}

export const payoutFeeLimit = (value: number) => value * PAYOUT_FEE_SHARE

/** The allocation that the `payout` scripts of a spend show, or null. */
export function allocationOf(contract: BondContract, outputs: { scriptHex: string; sats: number }[]): Allocation | null {
  const seller = bytesToHex(addressScript(partyData(contract.agreement.seller).payout))
  const buyer = bytesToHex(addressScript(partyData(contract.agreement.buyer).payout))
  const paid = outputs.filter(({ sats }) => sats > 0)
  if (paid.reduce((total, { sats }) => total + sats, 0) !== contract.total) return null
  if (paid.length === 0 || !paid.every((output) => output.scriptHex === seller || output.scriptHex === buyer)) return null
  const sum = (script: string) => paid.filter((output) => output.scriptHex === script).reduce((total, { sats }) => total + sats, 0)
  return { buyer: sum(buyer), seller: sum(seller) }
}

export const fallbackAddress = (contract: BondContract) => bondParams(contract.agreement).fallback
