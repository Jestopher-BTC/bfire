import {
  EmulatorPacket,
  Extension,
  MultisigTapscript,
  verifyTapscriptSignatures,
  type ArkTxInput,
  type Identity,
  type OperatorInfo,
} from '@arkade-os/sdk'
import { bytesToHex } from '../../lib/bytes'
import { agreementHash } from '../../protocol/v1/agreement'
import type { Agreement, Allocation, Role } from '../../protocol/v1/types'
import type { FundingCoin } from '../funding'
import {
  buildUnsignedOffchainTx,
  combineSignedOffchainTx,
  decodePsbt,
  serverUnrollFromInfo,
  signOffchainTx,
  signedOffchainFromPsbts,
  type SignedOffchainTx,
  type UnsignedOffchainTx,
} from '../offchain'
import type { BondContract } from './contract'
import { DUST_SATS, addressScript, bondEscrow1, bondParams, partyData } from './terms'

export type OperatorTxInfo = Pick<OperatorInfo, 'checkpointTapscript' | 'forfeitPubkey' | 'network'>
export interface Outpoint {
  txid: string
  vout: number
}
export interface LockShare {
  coins: FundingCoin[]
  change: string
}
export interface SignatureData {
  tx: string
  checkpoints: string[]
}

const network = (contract: BondContract) => bondParams(contract.agreement).network
const pay = (address: string, sats: number) => ({ script: addressScript(address), amount: BigInt(sats) })
const sum = (coins: FundingCoin[]) => coins.reduce((total, coin) => total + coin.value, 0)

export function lockAmounts(agreement: Agreement): Record<Role, number> {
  const { buyerDeposit, sellerDeposit } = bondParams(agreement)
  return { buyer: agreement.price + buyerDeposit, seller: sellerDeposit }
}

/** Every listed coin is spent, so both devices build the same transaction with no coin selection. */
export function buildLockTx(
  contract: BondContract,
  shares: Record<Role, LockShare>,
  operator: OperatorTxInfo,
): UnsignedOffchainTx {
  if (bondParams(contract.agreement).advance !== 0 || contract.agreement.prior) {
    throw new Error('Only the first agreement can lock funds')
  }
  const coins = [...shares.seller.coins, ...shares.buyer.coins]
  if (new Set(coins.map(({ txid, vout }) => `${txid}:${vout}`)).size !== coins.length) throw new Error('A coin is listed two times')
  if (!coins.every(({ value }) => Number.isSafeInteger(value) && value > 0)) throw new Error('A coin value is not valid')
  const amounts = lockAmounts(contract.agreement)
  const outputs = [{ script: contract.pkScript, amount: BigInt(contract.total) }]
  for (const role of ['seller', 'buyer'] as const) {
    if (shares[role].coins.length === 0) throw new Error(`The ${role} listed no coins`)
    const change = sum(shares[role].coins) - amounts[role]
    if (change < 0) throw new Error(`The ${role} coins do not cover the deposit`)
    if (change > 0 && change < DUST_SATS) throw new Error(`The ${role} change is too small`)
    if (change > 0) outputs.push(pay(shares[role].change, change))
  }
  return buildUnsignedOffchainTx(
    coins.map(({ txid, vout, value, tapLeafScript, tapTree }) => ({ txid, vout, value, tapLeafScript, tapTree })),
    outputs,
    serverUnrollFromInfo(operator, network(contract)),
  )
}

export function lockInputIndexes(shares: Record<Role, LockShare>, role: Role): number[] {
  const offset = role === 'seller' ? 0 : shares.seller.coins.length
  return shares[role].coins.map((_, index) => offset + index)
}

function contractInput(contract: BondContract, coin: Outpoint, leaf: 'settle' | 'expire'): ArkTxInput {
  return { ...coin, value: contract.total, tapLeafScript: contract.leaves[leaf], tapTree: contract.script.encode() }
}

export function buildSettleTx(
  contract: BondContract,
  coin: Outpoint,
  allocation: Allocation,
  operator: OperatorTxInfo,
): UnsignedOffchainTx {
  const error = bondEscrow1.allocationError(contract.agreement, allocation)
  if (error) throw new Error(error)
  const { buyer, seller } = contract.agreement
  const outputs = [pay(partyData(seller).payout, allocation.seller), pay(partyData(buyer).payout, allocation.buyer)]
  return buildUnsignedOffchainTx(
    [contractInput(contract, coin, 'settle')],
    outputs.filter(({ amount }) => amount > 0n),
    serverUnrollFromInfo(operator, network(contract)),
  )
}

/** Move the funds to the amended terms. The seller is paid now only if `advance` goes up. */
export function buildAmendTx(
  current: BondContract,
  next: BondContract,
  coin: Outpoint,
  operator: OperatorTxInfo,
): UnsignedOffchainTx {
  if (next.agreement.prior !== agreementHash(current.agreement)) throw new Error('The amendment does not follow the current terms')
  const error = bondEscrow1.amendError(current.agreement, next.agreement)
  if (error) throw new Error(error)
  const paidNow = bondParams(next.agreement).advance - bondParams(current.agreement).advance
  if (next.total + paidNow !== current.total) throw new Error('The amendment does not keep the total')
  const outputs = [{ script: next.pkScript, amount: BigInt(next.total) }]
  if (paidNow > 0) outputs.push(pay(partyData(current.agreement.seller).payout, paidNow))
  return buildUnsignedOffchainTx([contractInput(current, coin, 'settle')], outputs, serverUnrollFromInfo(operator, network(current)))
}

export function buildExpireTx(
  contract: BondContract,
  coin: Outpoint,
  operator: OperatorTxInfo,
  now: number,
): UnsignedOffchainTx {
  const { deadline, fallback } = bondParams(contract.agreement)
  if (now < deadline) throw new Error('The deadline is not reached')
  const packet = EmulatorPacket.create([{ vin: 0, script: contract.expireArkadeScript, witness: new Uint8Array([0]) }])
  return buildUnsignedOffchainTx(
    [contractInput(contract, coin, 'expire')],
    [pay(fallback, contract.total), Extension.create([packet]).txOut()],
    serverUnrollFromInfo(operator, network(contract)),
  )
}

export async function signFor(unsigned: UnsignedOffchainTx, identity: Identity, inputs: number[]): Promise<SignatureData> {
  const signed = await signOffchainTx(unsigned, identity, inputs)
  return { tx: signed.arkTxPsbt, checkpoints: signed.checkpointPsbts }
}

/** The traders' keys in a coin's spend path. A lock spends wallet coins, so these are not contract keys. */
export function coinSigners(coin: Pick<FundingCoin, 'tapLeafScript'>, operatorKey: string): string[] {
  const leaf = coin.tapLeafScript[1]
  const keys = MultisigTapscript.decode(leaf.subarray(0, leaf.length - 1)).params.pubkeys.map(bytesToHex)
  const owners = keys.filter((key) => key !== operatorKey)
  if (owners.length !== 1 || keys.length !== 2) throw new Error('A coin does not use a standard wallet script')
  return owners
}

/**
 * Check data from the other device against the transaction that this device built.
 * The ids cover every input and output. The signatures also cover the input amounts and scripts.
 */
export function assertPeerSignature(input: {
  expected: UnsignedOffchainTx
  received: unknown
  /** Keys that must sign each input, by input index. */
  signers: ReadonlyMap<number, string[]>
}): SignatureData {
  const { expected, signers } = input
  const received = input.received as SignatureData | null
  if (
    !received || typeof received !== 'object' || typeof received.tx !== 'string' ||
    !Array.isArray(received.checkpoints) || received.checkpoints.length !== expected.checkpoints.length ||
    !received.checkpoints.every((psbt) => typeof psbt === 'string')
  ) {
    throw new Error('The signature data is not valid')
  }
  const tx = decodePsbt(received.tx)
  const checkpoints = received.checkpoints.map(decodePsbt)
  if (tx.id !== expected.arkTx.id || checkpoints.some((item, index) => item.id !== expected.checkpoints[index]!.id)) {
    throw new Error('The other device signed a different transaction')
  }
  // Merge into this device's own copy, so that only signatures come from the other device.
  const merged = signedOffchainFromPsbts({ unsigned: expected, arkTxPsbt: received.tx, checkpointPsbts: received.checkpoints })
  if (signers.size === 0) throw new Error('No signature was expected')
  for (const [index, keys] of signers) {
    verifyTapscriptSignatures(merged.arkTx, index, keys)
    verifyTapscriptSignatures(merged.checkpoints[index]!, 0, keys)
  }
  return { tx: received.tx, checkpoints: received.checkpoints }
}

export function combineSignatures(unsigned: UnsignedOffchainTx, parts: SignatureData[]): SignedOffchainTx {
  return combineSignedOffchainTx(
    unsigned,
    parts.map((part) => signedOffchainFromPsbts({ unsigned, arkTxPsbt: part.tx, checkpointPsbts: part.checkpoints })),
  )
}
