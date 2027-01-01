import {
  MultisigTapscript,
  P2A,
  Transaction,
  timelockToSequence,
  verifyTapscriptSignatures,
  type ArkTxInput,
  type Identity,
  type OperatorInfo,
} from '@arkade-os/sdk'
import { classifySpend } from './status'
import { tapLeafHash } from '@scure/btc-signer/payment.js'
import { bytesToHex, hexToBytes } from '../../lib/bytes'
import { agreementHash } from '../../protocol/v03/agreement'
import type { Agreement, Allocation, Role } from '../../protocol/v03/types'
import type { FundingCoin } from '../funding'
import {
  buildUnsignedOffchainTx,
  decodePsbt,
  encodePsbt,
  serverUnrollFromInfo,
  signOffchainTx,
  type SignedOffchainTx,
  type UnsignedOffchainTx,
} from '../offchain'
import type { BondContract } from './contract'
import {
  DUST_SATS,
  addressScript,
  DAY_SEC,
  bondEscrow1,
  bondParams,
  expiryError,
  liveOperatorError,
  partyData,
  topUpAmount,
  topUpChangeError,
  type BondNetwork,
  type LiveOperator,
} from './terms'

export type OperatorTxInfo = Pick<OperatorInfo, 'checkpointTapscript' | 'forfeitPubkey' | 'network'>
export interface Outpoint {
  txid: string
  vout: number
}
/** `expiresAt` must come from this device's own operator query, not from the other trader. */
export type LiveCoin = FundingCoin & { expiresAt: number }
export type LiveOutpoint = Outpoint & { expiresAt: number }
/** Fresh facts. Every builder that leads to a new lock needs them. */
export interface Live {
  operator: OperatorTxInfo & LiveOperator
  now: number
}
export interface LockShare<C extends FundingCoin = LiveCoin> {
  coins: C[]
  change: string
}
export interface SignatureData {
  tx: string
  checkpoints: string[]
}
/** Signatures for the two ways to pay the fallback after the deadline. */
export interface FallbackSignature {
  /** With the operator, inside Arkade. */
  offchain: SignatureData
  /** Without the operator, on Bitcoin, after the contract output is there. */
  onchain: string
}

/** How long the buyer has to complete a lock after the seller signs. Then the seller withdraws. */
export const LOCK_WINDOW_SEC = 10 * 60
/** How long the buyer has to complete a top-up after the seller signs. The first lock stays on the short window. */
export const TOP_UP_WINDOW_SEC = DAY_SEC

/** The seller's top-up signature dies at this time: 24 hours after approval, or the old deadline if that is sooner. */
export function topUpExpiresAt(signedAt: number, oldDeadline: number): number {
  return Math.min(signedAt + TOP_UP_WINDOW_SEC, oldDeadline)
}

const network = (contract: BondContract) => bondParams(contract.agreement).network
const pay = (address: string, sats: number) => ({ script: addressScript(address), amount: BigInt(sats) })
const sum = (coins: FundingCoin[]) => coins.reduce((total, coin) => total + coin.value, 0)
const refuse = (error: string | null) => {
  if (error) throw new Error(error)
}

export function lockAmounts(agreement: Agreement): Record<Role, number> {
  const { buyerDeposit, sellerDeposit } = bondParams(agreement)
  return { buyer: agreement.price + buyerDeposit, seller: sellerDeposit }
}

function contractInput(contract: BondContract, coin: Outpoint, leaf: 'settle' | 'expire'): ArkTxInput {
  return { txid: coin.txid, vout: coin.vout, value: contract.total, tapLeafScript: contract.leaves[leaf], tapTree: contract.script.encode() }
}

// ---------------------------------------------------------------------------
// Fallback: the deadline payout that both traders sign before any funds move
// ---------------------------------------------------------------------------

export interface FallbackPlan {
  contract: BondContract
  coin: Outpoint
  offchain: UnsignedOffchainTx
  onchain: Transaction
}

export function buildFallback(contract: BondContract, coin: Outpoint, operator: OperatorTxInfo): FallbackPlan {
  const { deadline, fallback } = bondParams(contract.agreement)
  const output = pay(fallback, contract.total)
  const offchain = buildUnsignedOffchainTx(
    [contractInput(contract, coin, 'expire')],
    [output],
    serverUnrollFromInfo(operator, network(contract)),
  )
  // Bitcoin checks both locks: the absolute deadline and the exit delay.
  const onchain = new Transaction({ version: 3, lockTime: deadline })
  onchain.addInput({
    txid: coin.txid,
    index: coin.vout,
    sequence: timelockToSequence(contract.exitDelay),
    witnessUtxo: { script: contract.pkScript, amount: BigInt(contract.total) },
    tapLeafScript: [contract.leaves.exit],
  })
  onchain.addOutput(output)
  onchain.addOutput(P2A)
  return { contract, coin, offchain, onchain }
}

export async function signFallback(plan: FallbackPlan, identity: Identity): Promise<FallbackSignature> {
  const onchain = await identity.sign(plan.onchain.clone(), [0])
  return { offchain: await signFor(plan.offchain, identity, [0]), onchain: encodePsbt(onchain) }
}

const verified = Symbol('verified fallback')
/** Proof that the other trader signed the fallback for one exact contract output. */
export interface VerifiedFallback {
  readonly [verified]: string
  readonly signature: FallbackSignature
}

const outpointId = (plan: FallbackPlan) => `${plan.contract.hash}:${plan.coin.txid}:${plan.coin.vout}`

export function assertPeerFallback(plan: FallbackPlan, received: unknown, peer: Role): VerifiedFallback {
  const data = received as Partial<FallbackSignature> | null
  if (!data || typeof data !== 'object' || typeof data.onchain !== 'string') throw new Error('The fallback signature is missing')
  const key = plan.contract.signers[peer]
  const offchain = assertPeerSignature({ expected: plan.offchain, received: data.offchain, signers: new Map([[0, [key]]]) })
  const theirs = decodePsbt(data.onchain)
  if (theirs.id !== plan.onchain.id) throw new Error('The other device signed a different fallback')
  const onchain = plan.onchain.clone()
  copySignature(theirs, onchain, 0, key)
  return { [verified]: outpointId(plan), signature: { offchain, onchain: encodePsbt(onchain) } }
}

function requireFallback(plan: FallbackPlan, proof: VerifiedFallback) {
  if (proof?.[verified] !== outpointId(plan)) throw new Error('Get the fallback signature of the other trader first')
}

/** The signed on-chain fallback. Bitcoin accepts it only after the deadline and the exit delay. */
export function finalizeOnchainFallback(plan: FallbackPlan, parts: FallbackSignature[]): Transaction {
  const tx = plan.onchain.clone()
  const { buyer, seller } = plan.contract.signers
  for (const [index, key] of [buyer, seller].entries()) {
    const source = parts.map((part) => decodePsbt(part.onchain)).find((part) => readSignature(part, 0, key))
    if (!source || source.id !== tx.id) throw new Error(`The ${index === 0 ? 'buyer' : 'seller'} signature is missing`)
    copySignature(source, tx, 0, key)
  }
  const [controlBlock, leaf] = plan.contract.leaves.exit
  const { version, internalKey, merklePath } = controlBlock
  const control = Uint8Array.from([version, ...internalKey, ...merklePath.flatMap((node) => [...node])])
  // The script checks the buyer key first, so the buyer signature is on top of the stack.
  tx.updateInput(0, {
    finalScriptWitness: [readSignature(tx, 0, seller)!, readSignature(tx, 0, buyer)!, leaf.subarray(0, leaf.length - 1), control],
  })
  return tx
}

// ---------------------------------------------------------------------------
// Lock
// ---------------------------------------------------------------------------

export interface LockPlan {
  contract: BondContract
  tx: UnsignedOffchainTx
  /** The contract output that this transaction creates. */
  coin: Outpoint
  inputs: Record<Role, number[]>
  signers: Record<Role, ReadonlyMap<number, string[]>>
  fallback: FallbackPlan
}

/**
 * The operator alone can take a published checkpoint after this delay. A shorter delay than `exitDelay` gives the
 * traders less time to answer than the contract itself does.
 */
function checkpointError(contract: BondContract, operator: OperatorTxInfo): string | null {
  const { timelock } = serverUnrollFromInfo(operator, network(contract)).params
  const { type, value } = contract.exitDelay
  return timelock.type === type && timelock.value >= value ? null : 'The checkpoint delay of the operator is too short'
}

/** Every listed coin is spent, so both devices build the same transaction with no coin selection. */
export function buildLock(contract: BondContract, shares: Record<Role, LockShare>, live: Live): LockPlan {
  const { agreement } = contract
  const params = bondParams(agreement)
  if (params.advance !== 0 || agreement.prior) throw new Error('Only the first agreement can lock funds')
  refuse(bondEscrow1.offerError(agreement))
  refuse(liveOperatorError(agreement, live.operator))
  refuse(checkpointError(contract, live.operator))
  if (live.now >= bondEscrow1.lastLockTime(agreement)) throw new Error('It is too late to lock this trade safely')
  const coins = [...shares.seller.coins, ...shares.buyer.coins]
  if (new Set(coins.map(({ txid, vout }) => `${txid}:${vout}`)).size !== coins.length) throw new Error('A coin is listed two times')
  if (!coins.every(({ value }) => Number.isSafeInteger(value) && value > 0)) throw new Error('A coin value is not valid')
  for (const coin of coins) refuse(expiryError(params.deadline, coin.expiresAt))

  const amounts = lockAmounts(agreement)
  const outputs = [{ script: contract.pkScript, amount: BigInt(contract.total) }]
  for (const role of ['seller', 'buyer'] as const) {
    if (shares[role].coins.length === 0) throw new Error(`The ${role} listed no coins`)
    const change = sum(shares[role].coins) - amounts[role]
    if (change < 0) throw new Error(`The ${role} coins do not cover the deposit`)
    if (change > 0 && change < DUST_SATS) throw new Error(`The ${role} change is too small`)
    if (change > 0) outputs.push(pay(shares[role].change, change))
  }
  const tx = buildUnsignedOffchainTx(
    coins.map(({ txid, vout, value, tapLeafScript, tapTree }) => ({ txid, vout, value, tapLeafScript, tapTree })),
    outputs,
    serverUnrollFromInfo(live.operator, network(contract)),
  )
  const coin = { txid: tx.arkTx.id, vout: 0 }
  const indexes = (role: Role) => shares[role].coins.map((_, i) => (role === 'seller' ? i : shares.seller.coins.length + i))
  const inputs = { buyer: indexes('buyer'), seller: indexes('seller') }
  const signers = (role: Role) =>
    new Map(inputs[role].map((index, i) => [index, coinSigners(shares[role].coins[i]!, params.operatorKey)]))
  return {
    contract, tx, coin, inputs,
    signers: { buyer: signers('buyer'), seller: signers('seller') },
    fallback: buildFallback(contract, coin, live.operator),
  }
}

/** The seller signs first, and only after the buyer signed the fallback. */
export function signSellerLock(plan: LockPlan, wallet: Identity, buyerFallback: VerifiedFallback): Promise<SignatureData> {
  requireFallback(plan.fallback, buyerFallback)
  return signFor(plan.tx, wallet, plan.inputs.seller)
}

/**
 * The buyer signs last. The result is complete: submit it now and do not send it to the seller.
 * Only the buyer can then hold a complete lock, and only for a short time.
 */
export async function completeBuyerLock(input: {
  plan: LockPlan
  wallet: Identity
  sellerFallback: VerifiedFallback
  sellerSignature: unknown
  sellerSignedAt: number
  now: number
}): Promise<SignedOffchainTx> {
  const { plan, now, sellerSignedAt } = input
  requireFallback(plan.fallback, input.sellerFallback)
  if (now >= sellerSignedAt + LOCK_WINDOW_SEC) throw new Error('The time to lock is over. Start the lock again')
  const theirs = assertPeerSignature({ expected: plan.tx, received: input.sellerSignature, signers: plan.signers.seller })
  return combineSignatures(plan.tx, [theirs, await signFor(plan.tx, input.wallet, plan.inputs.buyer)])
}

/** The seller must now take back a coin, unless the operator shows the lock. */
export const mustWithdrawLock = (signedAt: number, now: number) => now >= signedAt + LOCK_WINDOW_SEC

/** Spend one coin of a signed lock to its owner. The old lock signature is then useless. */
export function buildWithdraw(plan: LockPlan, role: Role, coin: FundingCoin, address: string, live: Live): UnsignedOffchainTx {
  const listed = plan.inputs[role].some((index) => {
    const input = plan.tx.checkpoints[index]!.getInput(0)
    return bytesToHex(input.txid!) === coin.txid && input.index === coin.vout
  })
  if (!listed) throw new Error('This coin is not in the lock')
  return buildSelfSpend([coin], address, live.operator, network(plan.contract))
}

/** Move coins to their owner. Every signature that used one of them is then useless. */
export function buildSelfSpend(coins: FundingCoin[], address: string, operator: OperatorTxInfo, on: BondNetwork): UnsignedOffchainTx {
  return buildUnsignedOffchainTx(
    coins.map(({ txid, vout, value, tapLeafScript, tapTree }) => ({ txid, vout, value, tapLeafScript, tapTree })),
    [pay(address, sum(coins))],
    serverUnrollFromInfo(operator, on),
  )
}

// ---------------------------------------------------------------------------
// Settlement and amendment
// ---------------------------------------------------------------------------

/** A settlement stays possible after an operator change, so that the traders can always finish. */
export function buildSettleTx(contract: BondContract, coin: Outpoint, allocation: Allocation, operator: OperatorTxInfo): UnsignedOffchainTx {
  refuse(bondEscrow1.allocationError(contract.agreement, allocation))
  const { buyer, seller } = contract.agreement
  const outputs = [pay(partyData(seller).payout, allocation.seller), pay(partyData(buyer).payout, allocation.buyer)]
  return buildUnsignedOffchainTx(
    [contractInput(contract, coin, 'settle')],
    outputs.filter(({ amount }) => amount > 0n),
    serverUnrollFromInfo(operator, network(contract)),
  )
}

export interface AmendPlan {
  current: BondContract
  next: BondContract
  tx: UnsignedOffchainTx
  coin: Outpoint
  fallback: FallbackPlan
  /** Present only for a top-up. The buyer signs these inputs last. */
  topUp?: number
  buyerInputs?: number[]
  buyerSigners?: ReadonlyMap<number, string[]>
}

/** Coins and change that the buyer adds in a top-up. */
export type TopUpShare = LockShare

/**
 * Move the funds to the amended terms. The seller is paid now only if `advance` goes up.
 * A top-up also spends the buyer's coins. Then `next.total + paidNow === current.total + topUp`.
 * Without a top-up the transaction is the same as before: one input, and no buyer change.
 */
export function buildAmend(
  current: BondContract,
  next: BondContract,
  coin: LiveOutpoint,
  live: Live,
  topUp?: TopUpShare,
): AmendPlan {
  if (next.agreement.prior !== agreementHash(current.agreement)) throw new Error('The amendment does not follow the current terms')
  const added = topUpAmount(current.agreement, next.agreement)
  refuse(bondEscrow1.amendError(current.agreement, next.agreement, added > 0 ? added : undefined))
  refuse(liveOperatorError(current.agreement, live.operator))
  refuse(checkpointError(current, live.operator))
  refuse(bondEscrow1.liveAmendError(current.agreement, next.agreement, { now: live.now, fundsExpireAt: coin.expiresAt }))
  const paidNow = bondParams(next.agreement).advance - bondParams(current.agreement).advance
  if (added < 0) throw new Error('The amendment does not keep the total')
  if (added === 0) {
    if (topUp) throw new Error('This amendment does not add funds')
    if (next.total + paidNow !== current.total) throw new Error('The amendment does not keep the total')
    const outputs = [{ script: next.pkScript, amount: BigInt(next.total) }]
    if (paidNow > 0) outputs.push(pay(partyData(current.agreement.seller).payout, paidNow))
    const tx = buildUnsignedOffchainTx(
      [contractInput(current, coin, 'settle')], outputs, serverUnrollFromInfo(live.operator, network(current)),
    )
    const created = { txid: tx.arkTx.id, vout: 0 }
    const plan = { current, next, tx, coin: created, fallback: buildFallback(next, created, live.operator) }
    assertAmendExplained(plan)
    return plan
  }
  if (!topUp) throw new Error('A top-up needs the buyer coins')
  if (next.total + paidNow !== current.total + added) throw new Error('The amendment does not keep the total')
  const coins = topUp.coins
  if (coins.length === 0) throw new Error('The buyer listed no coins')
  if (new Set(coins.map(({ txid, vout }) => `${txid}:${vout}`)).size !== coins.length) throw new Error('A coin is listed two times')
  if (coins.some(({ txid, vout }) => txid === coin.txid && vout === coin.vout)) throw new Error('A coin is listed two times')
  if (!coins.every(({ value }) => Number.isSafeInteger(value) && value > 0)) throw new Error('A coin value is not valid')
  const deadline = bondParams(next.agreement).deadline
  for (const item of coins) refuse(expiryError(deadline, item.expiresAt))
  const change = sum(coins) - added
  if (change < 0) throw new Error('The buyer coins do not cover the top-up')
  if (change > 0 && change < DUST_SATS) throw new Error('The buyer change is too small')
  if (change > 0) refuse(topUpChangeError(topUp.change, current, next))
  const outputs = [{ script: next.pkScript, amount: BigInt(next.total) }]
  if (paidNow > 0) outputs.push(pay(partyData(current.agreement.seller).payout, paidNow))
  if (change > 0) outputs.push(pay(topUp.change, change))
  const tx = buildUnsignedOffchainTx(
    [
      contractInput(current, coin, 'settle'),
      ...coins.map(({ txid, vout, value, tapLeafScript, tapTree }) => ({ txid, vout, value, tapLeafScript, tapTree })),
    ],
    outputs,
    serverUnrollFromInfo(live.operator, network(current)),
  )
  const created = { txid: tx.arkTx.id, vout: 0 }
  const buyerInputs = coins.map((_, index) => index + 1)
  const operatorKey = bondParams(current.agreement).operatorKey
  const plan = {
    current, next, tx, coin: created, fallback: buildFallback(next, created, live.operator),
    topUp: added, buyerInputs,
    buyerSigners: new Map(buyerInputs.map((index, i) => [index, coinSigners(coins[i]!, operatorKey)])),
  }
  assertAmendExplained(plan)
  return plan
}

/** Outputs of a planned amendment, in the form that `classifySpend` reads. */
export function plannedAmendSpend(plan: AmendPlan): { txid: string; outputs: { scriptHex: string; sats: number }[] } {
  return {
    txid: plan.tx.arkTx.id,
    outputs: Array.from({ length: plan.tx.arkTx.outputsLength }, (_, index) => {
      const output = plan.tx.arkTx.getOutput(index)
      return { scriptHex: bytesToHex(output.script ?? new Uint8Array()), sats: Number(output.amount ?? 0n) }
    }),
  }
}

/** Refuse to sign unless this device would follow the spend as the expected amendment. */
export function assertAmendExplained(plan: AmendPlan): void {
  const result = classifySpend(plan.current, plannedAmendSpend(plan), [plan.next])
  if (result.kind !== 'amended' || result.next.hash !== plan.next.hash) {
    throw new Error('This payment would leave the funds unexplained')
  }
}

/** Sign an amendment only after the other trader signed the fallback of the new contract. */
export function signAmend(plan: AmendPlan, identity: Identity, peerFallback: VerifiedFallback): Promise<SignatureData> {
  requireFallback(plan.fallback, peerFallback)
  assertAmendExplained(plan)
  return signFor(plan.tx, identity, [0])
}

/** The seller signs a top-up first, and only the contract input. The buyer coins stay unsigned. */
export function signSellerTopUp(plan: AmendPlan, identity: Identity, buyerFallback: VerifiedFallback): Promise<SignatureData> {
  if (!plan.topUp) throw new Error('This amendment is not a top-up')
  requireFallback(plan.fallback, buyerFallback)
  assertAmendExplained(plan)
  return signFor(plan.tx, identity, [0])
}

/**
 * The buyer signs last. The result is complete: submit it now and do not send it to the seller.
 * Only the buyer can then hold a complete top-up, and only until the signature expires.
 */
export async function completeBuyerTopUp(input: {
  plan: AmendPlan
  wallet: Identity
  contract: Identity
  sellerFallback: VerifiedFallback
  sellerSignature: unknown
  sellerSignedAt: number
  now: number
  /** A reject or a cancel already voided this signature. */
  voided?: boolean
}): Promise<SignedOffchainTx> {
  const { plan, now, sellerSignedAt } = input
  if (!plan.topUp || !plan.buyerInputs) throw new Error('This amendment is not a top-up')
  if (input.voided) throw new Error('This top-up was cancelled')
  const deadline = bondParams(plan.current.agreement).deadline
  if (now >= deadline) throw new Error('The deadline has passed')
  if (now >= topUpExpiresAt(sellerSignedAt, deadline)) throw new Error('The time to add money is over. Ask again')
  requireFallback(plan.fallback, input.sellerFallback)
  assertAmendExplained(plan)
  const sellerKey = plan.current.signers.seller
  const theirs = assertPeerSignature({
    expected: plan.tx, received: input.sellerSignature, signers: new Map([[0, [sellerKey]]]),
  })
  const contractSig = await signFor(plan.tx, input.contract, [0])
  const coinSig = await signFor(plan.tx, input.wallet, plan.buyerInputs)
  return combineSignatures(plan.tx, [theirs, contractSig, coinSig])
}

/** Spend one buyer coin of a signed top-up. The old top-up signature is then useless. */
export function buildTopUpWithdraw(plan: AmendPlan, coin: FundingCoin, address: string, live: Live): UnsignedOffchainTx {
  if (!plan.topUp || !plan.buyerInputs) throw new Error('This amendment is not a top-up')
  const listed = plan.buyerInputs.some((index) => {
    const input = plan.tx.checkpoints[index]!.getInput(0)
    return bytesToHex(input.txid!) === coin.txid && input.index === coin.vout
  })
  if (!listed) throw new Error('This coin is not in the top-up')
  return buildSelfSpend([coin], address, live.operator, network(plan.current))
}

// ---------------------------------------------------------------------------
// Signatures
// ---------------------------------------------------------------------------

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

/** The one leaf that this input spends. A signature for another leaf is useless and must be refused. */
function leafHashOf(tx: Transaction, index: number): Uint8Array {
  const leaves = tx.getInput(index).tapLeafScript ?? []
  if (leaves.length !== 1) throw new Error('An input must use exactly one spend path')
  const script = leaves[0]![1]
  return tapLeafHash(script.subarray(0, script.length - 1), script[script.length - 1])
}

function readSignature(tx: Transaction, index: number, key: string): Uint8Array | undefined {
  return tx.getInput(index).tapScriptSig?.find(([data]) => bytesToHex(data.pubKey) === key)?.[1]
}

/** Copy one signature and nothing else, then check it against this device's own transaction. */
function copySignature(from: Transaction, to: Transaction, index: number, key: string) {
  const leafHash = leafHashOf(to, index)
  const wanted = bytesToHex(leafHash)
  const match = from.getInput(index).tapScriptSig?.find(
    ([data]) => bytesToHex(data.pubKey) === key && bytesToHex(data.leafHash) === wanted,
  )
  if (!match) throw new Error('A signature is missing or is for a different spend path')
  to.updateInput(index, { tapScriptSig: [[{ pubKey: hexToBytes(key), leafHash }, match[1]]] })
  verifyTapscriptSignatures(to, index, [key], [], undefined, leafHash)
}

/**
 * Check data from the other device against the transaction that this device built.
 * The result has this device's transaction and only the checked signatures.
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
  if (signers.size === 0) throw new Error('No signature was expected')
  const theirTx = decodePsbt(received.tx)
  const theirCheckpoints = received.checkpoints.map(decodePsbt)
  if (theirTx.id !== expected.arkTx.id || theirCheckpoints.some((item, index) => item.id !== expected.checkpoints[index]!.id)) {
    throw new Error('The other device signed a different transaction')
  }
  const tx = expected.arkTx.clone()
  const checkpoints = expected.checkpoints.map((checkpoint) => checkpoint.clone())
  for (const [index, keys] of signers) {
    for (const key of keys) {
      copySignature(theirTx, tx, index, key)
      copySignature(theirCheckpoints[index]!, checkpoints[index]!, 0, key)
    }
  }
  return { tx: encodePsbt(tx), checkpoints: checkpoints.map(encodePsbt) }
}

/** Put checked parts together. Parts from the other device must come from `assertPeerSignature`. */
export function combineSignatures(unsigned: UnsignedOffchainTx, parts: SignatureData[]): SignedOffchainTx {
  const merge = (base: Transaction, signed: string[]) => {
    const tx = base.clone()
    for (const psbt of signed) tx.combine(decodePsbt(psbt))
    return tx
  }
  const arkTx = merge(unsigned.arkTx, parts.map((part) => part.tx))
  const checkpoints = unsigned.checkpoints.map((checkpoint, index) => merge(checkpoint, parts.map((part) => part.checkpoints[index]!)))
  return { arkTx, checkpoints, arkTxPsbt: encodePsbt(arkTx), checkpointPsbts: checkpoints.map(encodePsbt) }
}
