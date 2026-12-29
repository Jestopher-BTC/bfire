import {
  RestIndexerProvider,
  Transaction,
  getAllNormalizedVtxos,
  isVtxoSpent,
  type OperatorInfo,
} from '@arkade-os/sdk'
import { bytesToHex } from '../lib/bytes'
import { operatorUrlFor, type ArkadeNetworkName } from '../protocol/constants'
import { agreedTradeTimeoutAt } from '../protocol/tradeRuntime'
import type { EscrowCheck, StoredTrade } from '../types'
import { buildLiveEscrowContext, type LiveEscrowContext } from './liveTrade'
import { readLiveOperator } from './madVtxo'
import { decodePsbt } from './offchain'
import { expectedSettlementOutputs, type SettlementWrapPayload } from './settlement'

export type LiveCheckResult = { status: 'verified' } | { status: 'pending' | 'rejected'; reason: string }

type Indexer = Pick<RestIndexerProvider, 'getVtxos' | 'getVirtualTxs'>

interface LiveCheckInput {
  stored: StoredTrade
  network: ArkadeNetworkName
  operator?: OperatorInfo
  indexer?: Indexer
}

const TXID = /^[0-9a-f]{64}$/i

const rejected = (reason: string): LiveCheckResult => ({ status: 'rejected', reason })
const pending = (reason: string): LiveCheckResult => ({ status: 'pending', reason })

function fundFinalizeBody(stored: StoredTrade): Record<string, unknown> | undefined {
  return [...(stored.events ?? [])].reverse().find((event) => event.envelope.type === 'trade.fund_finalize')?.envelope.body
}

/** Rebuild the escrow from this device's own copy of the terms, never from the address the peer sent. */
async function deriveEscrow(input: LiveCheckInput, timeoutAt: number): Promise<LiveEscrowContext> {
  const operator = input.operator ?? (await readLiveOperator(input.network))
  return buildLiveEscrowContext({ stored: input.stored, timeoutAt, network: input.network, operator })
}

async function findEscrowCoin(context: LiveEscrowContext, fundingTxid: string, indexer: Indexer) {
  const coins = await getAllNormalizedVtxos(indexer, [context.escrow.pkScriptHex])
  return coins.find(
    (coin) =>
      coin.txid === fundingTxid && coin.vout === 0 && coin.value === context.priceSats + 2 * context.bondSats,
  )
}

/**
 * `trade.fund_finalize` is only a message from the other person. Confirm with the operator
 * that the escrow holds the full amount before anyone ships an item or sends fiat.
 */
export async function verifyLiveFunding(input: LiveCheckInput): Promise<LiveCheckResult> {
  const body = fundFinalizeBody(input.stored)
  const fundingTxid = body?.fundingTxid
  if (typeof fundingTxid !== 'string' || !TXID.test(fundingTxid)) {
    return rejected('No escrow funding transaction was provided')
  }
  const timeoutAt = agreedTradeTimeoutAt(input.stored)
  if (!timeoutAt || input.stored.trade.timeoutAt !== timeoutAt) {
    return rejected('The escrow deadline differs from the agreed deadline')
  }
  try {
    const context = await deriveEscrow(input, timeoutAt)
    const indexer = input.indexer ?? new RestIndexerProvider(operatorUrlFor(input.network))
    const coin = await findEscrowCoin(context, fundingTxid, indexer)
    if (!coin) return pending('The operator does not show this escrow yet')
    if (coin.isSwept || isVtxoSpent(coin)) return rejected('The escrow was already spent')
    return { status: 'verified' }
  } catch (error) {
    return pending(error instanceof Error ? error.message : 'Could not reach the operator')
  }
}

/** Confirm a peer's "settled" message: the escrow coin is spent, and the transaction pays the agreed outputs. */
export async function verifyLiveSettlement(
  input: LiveCheckInput & { complete: SettlementWrapPayload },
): Promise<LiveCheckResult> {
  const { stored, complete } = input
  const { arkTxid } = complete
  const fundingTxid = fundFinalizeBody(stored)?.fundingTxid
  const timeoutAt = agreedTradeTimeoutAt(stored)
  if (!arkTxid || !TXID.test(arkTxid)) return rejected('The settlement txid is not valid')
  if (typeof fundingTxid !== 'string' || !timeoutAt) return rejected('This trade has no funded escrow')
  const split =
    stored.trade.splitRequest && !stored.trade.splitRequest.amendRelease
      ? stored.trade.splitRequest
      : stored.trade.agreedReleaseSplit
  if (complete.action === 'partial' && !split) return rejected('No split was agreed on this device')
  if (complete.action === 'close' && stored.trade.agreedReleaseSplit) {
    return rejected('Release must pay the agreed shipping amendment')
  }
  try {
    const context = await deriveEscrow(input, timeoutAt)
    const indexer = input.indexer ?? new RestIndexerProvider(operatorUrlFor(input.network))
    const coin = await findEscrowCoin(context, fundingTxid, indexer)
    if (!coin || !isVtxoSpent(coin)) return pending('The operator still shows the escrow as locked')
    if (coin.arkTxId && coin.arkTxId !== arkTxid) return rejected('A different transaction spent the escrow')
    const { txs } = await indexer.getVirtualTxs([arkTxid])
    const tx: Transaction | undefined = txs.map(decodePsbt).find((item) => item.id === arkTxid)
    if (!tx) return pending('The operator does not show the settlement transaction yet')
    const expected = expectedSettlementOutputs({
      action: complete.action,
      priceSats: context.priceSats,
      bondSats: context.bondSats,
      bondRatio: stored.trade.listing.bondRatio,
      buyerAddress: context.buyer.address,
      sellerAddress: context.seller.address,
      forfeitAddress: context.escrow.forfeitDestination,
      network: input.network,
      buyerSats: split?.buyerSats,
      sellerSats: split?.sellerSats,
    })
    const paid = expected.every((output, index) => {
      const actual = tx.getOutput(index)
      return actual?.script && bytesToHex(actual.script) === output.scriptHex && actual.amount === BigInt(output.sats)
    })
    return paid ? { status: 'verified' } : rejected('The settlement does not pay the agreed amounts')
  } catch (error) {
    return pending(error instanceof Error ? error.message : 'Could not reach the operator')
  }
}

export function escrowCheckFor(stored: StoredTrade, result: LiveCheckResult): EscrowCheck {
  const fundingTxid = fundFinalizeBody(stored)?.fundingTxid
  return {
    fundingTxid: typeof fundingTxid === 'string' ? fundingTxid : '',
    status: result.status,
    ...(result.status === 'verified' ? {} : { reason: result.reason }),
  }
}

/** True when a live trade looks locked but this device has not confirmed the escrow with the operator. */
export function escrowNeedsCheck(stored: StoredTrade): boolean {
  if (stored.demo || stored.trade.sandbox || stored.trade.settleArkTxid) return false
  const { stage } = stored.trade
  if (stage !== 'locked' && stage !== 'handoff' && stage !== 'rolled') return false
  const fundingTxid = fundFinalizeBody(stored)?.fundingTxid
  return stored.escrowCheck?.status !== 'verified' || stored.escrowCheck.fundingTxid !== fundingTxid
}
