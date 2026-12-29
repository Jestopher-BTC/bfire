import type { ArkTxInput, Identity, OperatorInfo, RelativeTimelock } from '@arkade-os/sdk'
import { bytesToHex } from '../lib/bytes'
import { computePayoff, isValidPartialDelta, isValidSplitPayout } from '../protocol/payoff'
import type { ArkadeNetworkName } from '../protocol/constants'
import { decodeArkPayout, madEscrowPayoff } from './madEscrow'
import { assertEscrowTimeout, buildMadEscrowVtxo, type MadEscrowVtxo } from './madVtxo'
import {
  buildUnsignedOffchainTx,
  operatorProviderFor,
  serverUnrollFromInfo,
  signWithIdentities,
  submitSignedOffchainTx,
  type SignedOffchainTx,
  type UnsignedOffchainTx,
} from './offchain'

export type CooperativeSettleAction = 'close' | 'cancel' | 'partial' | 'rollover'

export interface EscrowSpendCoin {
  txid: string
  vout: number
  value: number
  /** Serialized previous Ark tx (`PrevArkTxField`). Required for covenant forfeit spends. */
  sourceTx?: Uint8Array
}

export interface BuiltSettleTx {
  action: CooperativeSettleAction
  unsigned: UnsignedOffchainTx
  outputs: Array<{ role: string; sats: number; scriptHex: string }>
  nextEscrow?: MadEscrowVtxo
}

function escrowInput(escrow: MadEscrowVtxo, coin: EscrowSpendCoin): ArkTxInput {
  return {
    txid: coin.txid,
    vout: coin.vout,
    value: coin.value,
    tapLeafScript: escrow.leaves.settle.tapLeaf,
    tapTree: escrow.script.encode(),
    operatorKeyTweaks: [escrow.forfeitScriptHash],
  }
}

function payout(
  address: string,
  network: ArkadeNetworkName,
  sats: number,
  role: string,
): { output: { script: Uint8Array; amount: bigint }; meta: { role: string; sats: number; scriptHex: string } } {
  const decoded = decodeArkPayout(address, network, `${role}Address`)
  return {
    output: { script: decoded.pkScript, amount: BigInt(sats) },
    meta: { role, sats, scriptHex: bytesToHex(decoded.pkScript) },
  }
}

export async function buildCooperativeSettleTx(input: {
  action: CooperativeSettleAction
  escrow: MadEscrowVtxo
  coin: EscrowSpendCoin
  priceSats: number
  bondSats: number
  buyerAddress: string
  sellerAddress: string
  operator: Pick<OperatorInfo, 'checkpointTapscript' | 'forfeitPubkey' | 'network'>
  partialDelta?: number
  buyerSats?: number
  sellerSats?: number
  nextTimeoutAt?: number
  batchExpiry?: number
  exitDelay?: RelativeTimelock
}): Promise<BuiltSettleTx> {
  const payoff = madEscrowPayoff(input.priceSats, input.bondSats)
  if (input.coin.value !== payoff.totalSats) {
    throw new Error('escrow coin value must equal price + 2 * bond')
  }
  const network = input.escrow.network
  const outputs: Array<{ script: Uint8Array; amount: bigint }> = []
  const meta: Array<{ role: string; sats: number; scriptHex: string }> = []
  let nextEscrow: MadEscrowVtxo | undefined

  if (input.action === 'close') {
    const seller = payout(input.sellerAddress, network, payoff.close.sellerSats, 'seller')
    const buyer = payout(input.buyerAddress, network, payoff.close.buyerSats, 'buyer')
    outputs.push(seller.output, buyer.output)
    meta.push(seller.meta, buyer.meta)
  } else if (input.action === 'cancel') {
    const buyer = payout(input.buyerAddress, network, payoff.cancel.buyerSats, 'buyer')
    const seller = payout(input.sellerAddress, network, payoff.cancel.sellerSats, 'seller')
    outputs.push(buyer.output, seller.output)
    meta.push(buyer.meta, seller.meta)
  } else if (input.action === 'partial') {
    const bondRatio = input.bondSats / input.priceSats
    let buyerSats: number
    let sellerSats: number
    if (input.buyerSats !== undefined && input.sellerSats !== undefined) {
      buyerSats = input.buyerSats
      sellerSats = input.sellerSats
      if (!isValidSplitPayout(input.priceSats, bondRatio, buyerSats, sellerSats, { live: true })) {
        throw new Error('Split amounts must stay inside the locked pot.')
      }
    } else {
      const delta = input.partialDelta ?? 0
      if (!isValidPartialDelta(input.priceSats, delta)) {
        throw new Error('A partial refund must be at least 1 sat and less than the item price.')
      }
      const split = computePayoff(input.priceSats, bondRatio, delta)
      if (!split.partial) throw new Error('Partial payoff missing')
      buyerSats = split.partial.buyer
      sellerSats = split.partial.seller
    }
    if (sellerSats > 0) {
      const seller = payout(input.sellerAddress, network, sellerSats, 'seller')
      outputs.push(seller.output)
      meta.push(seller.meta)
    }
    if (buyerSats > 0) {
      const buyer = payout(input.buyerAddress, network, buyerSats, 'buyer')
      outputs.push(buyer.output)
      meta.push(buyer.meta)
    }
  } else {
    const nextTimeoutAt = input.nextTimeoutAt
    if (!nextTimeoutAt) throw new Error('rollover requires nextTimeoutAt')
    if (nextTimeoutAt <= input.escrow.timeoutAt) {
      throw new Error('rollover timeoutAt must be later than the current timeout')
    }
    assertEscrowTimeout(nextTimeoutAt, input.batchExpiry)
    nextEscrow = await buildMadEscrowVtxo({
      buyerPubkey: input.escrow.buyerPubkey,
      sellerPubkey: input.escrow.sellerPubkey,
      serverPubkey: input.escrow.serverPubkey,
      timeoutAt: nextTimeoutAt,
      exitDelay: input.exitDelay ?? input.escrow.exitDelay,
      forfeitDestination: input.escrow.forfeitDestination,
      priceSats: input.escrow.priceSats,
      bondSats: input.escrow.bondSats,
      buyerAddress: input.escrow.buyerAddress,
      sellerAddress: input.escrow.sellerAddress,
      network,
      batchExpiry: input.batchExpiry,
    })
    outputs.push({ script: nextEscrow.pkScript, amount: BigInt(payoff.totalSats) })
    meta.push({ role: 'escrow', sats: payoff.totalSats, scriptHex: nextEscrow.pkScriptHex })
  }

  const unsigned = buildUnsignedOffchainTx(
    [escrowInput(input.escrow, input.coin)],
    outputs,
    serverUnrollFromInfo(input.operator, network),
  )
  return { action: input.action, unsigned, outputs: meta, nextEscrow }
}

export async function coSignSettleTx(
  built: BuiltSettleTx,
  buyer: Identity,
  seller: Identity,
): Promise<SignedOffchainTx> {
  return signWithIdentities(built.unsigned, [
    { identity: buyer, inputIndexes: [0] },
    { identity: seller, inputIndexes: [0] },
  ])
}

export async function signSettleTx(
  built: BuiltSettleTx,
  identity: Identity,
): Promise<SignedOffchainTx> {
  return signWithIdentities(built.unsigned, [{ identity, inputIndexes: [0] }])
}

export async function submitSettleTx(input: {
  signed: SignedOffchainTx
  operatorUrl: string
  provider?: Pick<import('@arkade-os/sdk').OperatorProvider, 'submitTx' | 'finalizeTx'>
}): Promise<string> {
  return submitSignedOffchainTx({
    provider: input.provider ?? operatorProviderFor(input.operatorUrl),
    signed: input.signed,
  })
}

/** Alias matching the live settlement coordinator wording. */
export const buildSettleTx = buildCooperativeSettleTx
