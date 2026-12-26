import {
  Transaction,
  timelockToSequence,
  type Identity,
  type OperatorInfo,
} from '@arkade-os/sdk'
import { bytesToHex } from '../lib/bytes'
import { decodeArkPayout, madEscrowPayoff } from './madEscrow'
import type { MadEscrowVtxo } from './madVtxo'
import {
  buildUnsignedOffchainTx,
  encodePsbt,
  operatorProviderFor,
  serverUnrollFromInfo,
  submitSignedOffchainTx,
  type SignedOffchainTx,
  type UnsignedOffchainTx,
} from './offchain'
import type { EscrowSpendCoin } from './settle'

export interface BuiltForfeitTx {
  unsigned: UnsignedOffchainTx
  destinationSats: number
  timeoutAt: number
}

export interface BuiltUnilateralExit {
  tx: Transaction
  sequence: number
  destinationSats: number
}

export function buildTimeoutForfeitTx(input: {
  escrow: MadEscrowVtxo
  coin: EscrowSpendCoin
  priceSats: number
  bondSats: number
  operator: Pick<OperatorInfo, 'checkpointTapscript' | 'forfeitPubkey' | 'network'>
  now?: number
  destinationAddress?: string
}): BuiltForfeitTx {
  const now = input.now ?? Math.floor(Date.now() / 1000)
  if (now < input.escrow.timeoutAt) {
    throw new Error('forfeit rejected before timeoutAt')
  }
  const destination = input.destinationAddress ?? input.escrow.forfeitDestination
  if (destination !== input.escrow.forfeitDestination) {
    throw new Error('forfeit destination must match the pinned address')
  }
  const payoff = madEscrowPayoff(input.priceSats, input.bondSats)
  if (input.coin.value !== payoff.totalSats) {
    throw new Error('escrow coin value must equal price + 2 * bond')
  }
  const pinned = decodeArkPayout(input.escrow.forfeitDestination, input.escrow.network, 'forfeitAddress')
  const unsigned = buildUnsignedOffchainTx(
    [
      {
        txid: input.coin.txid,
        vout: input.coin.vout,
        value: input.coin.value,
        tapLeafScript: input.escrow.leaves.forfeit.tapLeaf,
        tapTree: input.escrow.script.encode(),
      },
    ],
    [{ script: pinned.pkScript, amount: BigInt(payoff.forfeit.destinationSats) }],
    serverUnrollFromInfo(input.operator, input.escrow.network),
  )
  if (unsigned.arkTx.lockTime < input.escrow.timeoutAt) {
    throw new Error('forfeit transaction lockTime must be at least timeoutAt')
  }
  const output = unsigned.arkTx.getOutput(0)
  if (!output?.script || bytesToHex(output.script) !== bytesToHex(pinned.pkScript)) {
    throw new Error('forfeit output 0 must pay the pinned forfeit script')
  }
  return {
    unsigned,
    destinationSats: payoff.forfeit.destinationSats,
    timeoutAt: input.escrow.timeoutAt,
  }
}

export async function submitTimeoutForfeit(input: {
  built: BuiltForfeitTx
  operatorUrl: string
  provider?: Pick<import('@arkade-os/sdk').OperatorProvider, 'submitTx' | 'finalizeTx'>
}): Promise<string> {
  const signed: SignedOffchainTx = {
    arkTx: input.built.unsigned.arkTx,
    checkpoints: input.built.unsigned.checkpoints,
    arkTxPsbt: encodePsbt(input.built.unsigned.arkTx),
    checkpointPsbts: input.built.unsigned.checkpoints.map(encodePsbt),
  }
  return submitSignedOffchainTx({
    provider: input.provider ?? operatorProviderFor(input.operatorUrl),
    signed,
  })
}

/** Alias matching the live settlement coordinator wording. */
export const buildTimeoutForfeit = buildTimeoutForfeitTx

export function buildUnilateralExitSpend(input: {
  escrow: MadEscrowVtxo
  coin: EscrowSpendCoin
  destinationAddress: string
  priceSats: number
  bondSats: number
}): BuiltUnilateralExit {
  const payoff = madEscrowPayoff(input.priceSats, input.bondSats)
  if (input.coin.value !== payoff.totalSats) {
    throw new Error('escrow coin value must equal price + 2 * bond')
  }
  const destination = decodeArkPayout(input.destinationAddress, input.escrow.network, 'destinationAddress')
  const sequence = timelockToSequence(input.escrow.exitDelay)
  const tx = new Transaction({ version: 2 })
  tx.addInput({
    txid: input.coin.txid,
    index: input.coin.vout,
    sequence,
    witnessUtxo: {
      script: input.escrow.pkScript,
      amount: BigInt(input.coin.value),
    },
    tapLeafScript: [input.escrow.leaves.unilateral.tapLeaf],
  })
  tx.addOutput({
    script: destination.pkScript,
    amount: BigInt(payoff.totalSats),
  })
  return {
    tx,
    sequence,
    destinationSats: payoff.totalSats,
  }
}

export async function signUnilateralExit(
  built: BuiltUnilateralExit,
  buyer: Identity,
  seller: Identity,
): Promise<Transaction> {
  const buyerSigned = await buyer.sign(built.tx.clone(), [0])
  return seller.sign(buyerSigned, [0])
}
