import {
  EmulatorPacket,
  Extension,
  PrevArkTxField,
  RestIndexerProvider,
  Transaction,
  attachPrevArkTxs,
  setArkPsbtField,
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

const EMPTY_EMULATOR_WITNESS = new Uint8Array([0])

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

export interface TimeoutForfeitArtifact {
  timeoutAt: number
  forfeitAddress: string
  destinationSats: number
  arkTxPsbt: string
  checkpointPsbts: string[]
}

function emulatorExtensionOutput(escrow: MadEscrowVtxo) {
  return Extension.create([
    EmulatorPacket.create([
      {
        vin: 0,
        script: escrow.forfeitArkadeScript,
        witness: EMPTY_EMULATOR_WITNESS,
      },
    ]),
  ]).txOut()
}

async function attachForfeitPrevArkTx(input: {
  arkTx: Transaction
  coin: EscrowSpendCoin
  indexer?: Pick<RestIndexerProvider, 'getVirtualTxs'>
}): Promise<void> {
  if (input.coin.sourceTx && input.coin.sourceTx.length > 0) {
    setArkPsbtField(input.arkTx, 0, PrevArkTxField, input.coin.sourceTx)
    return
  }
  if (!input.indexer) {
    throw new Error('Timeout forfeit needs the previous Ark transaction for the escrow coin')
  }
  await attachPrevArkTxs(input.arkTx, [input.coin.txid], input.indexer)
}

export async function buildTimeoutForfeitTx(input: {
  escrow: MadEscrowVtxo
  coin: EscrowSpendCoin
  priceSats: number
  bondSats: number
  operator: Pick<OperatorInfo, 'checkpointTapscript' | 'forfeitPubkey' | 'network'>
  now?: number
  destinationAddress?: string
  indexer?: Pick<RestIndexerProvider, 'getVirtualTxs'>
}): Promise<BuiltForfeitTx> {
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
    [
      { script: pinned.pkScript, amount: BigInt(payoff.forfeit.destinationSats) },
      emulatorExtensionOutput(input.escrow),
    ],
    serverUnrollFromInfo(input.operator, input.escrow.network),
  )
  await attachForfeitPrevArkTx({
    arkTx: unsigned.arkTx,
    coin: input.coin,
    indexer: input.indexer,
  })
  if (unsigned.arkTx.outputsLength !== 3) {
    throw new Error('forfeit transaction must pay the destination plus emulator extension and anchor')
  }
  const output = unsigned.arkTx.getOutput(0)
  if (!output?.script || bytesToHex(output.script) !== bytesToHex(pinned.pkScript)) {
    throw new Error('forfeit output 0 must pay the pinned forfeit script')
  }
  const packet = Extension.fromTx(unsigned.arkTx).getEmulatorPacket()
  if (!packet?.entries.some((entry) => entry.vin === 0 && bytesToHex(entry.script) === bytesToHex(input.escrow.forfeitArkadeScript))) {
    throw new Error('forfeit transaction is missing the timeout Arkade Script emulator packet')
  }
  return {
    unsigned,
    destinationSats: payoff.forfeit.destinationSats,
    timeoutAt: input.escrow.timeoutAt,
  }
}

export function forfeitArtifactFromBuilt(built: BuiltForfeitTx, forfeitAddress: string): TimeoutForfeitArtifact {
  return {
    timeoutAt: built.timeoutAt,
    forfeitAddress,
    destinationSats: built.destinationSats,
    arkTxPsbt: encodePsbt(built.unsigned.arkTx),
    checkpointPsbts: built.unsigned.checkpoints.map(encodePsbt),
  }
}

export function restoreTimeoutForfeitArtifact(value: unknown): TimeoutForfeitArtifact | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Partial<TimeoutForfeitArtifact>
  if (
    typeof record.timeoutAt !== 'number' ||
    typeof record.forfeitAddress !== 'string' ||
    typeof record.destinationSats !== 'number' ||
    typeof record.arkTxPsbt !== 'string' ||
    !Array.isArray(record.checkpointPsbts)
  ) {
    return null
  }
  return {
    timeoutAt: record.timeoutAt,
    forfeitAddress: record.forfeitAddress,
    destinationSats: record.destinationSats,
    arkTxPsbt: record.arkTxPsbt,
    checkpointPsbts: record.checkpointPsbts.filter((item): item is string => typeof item === 'string'),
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
