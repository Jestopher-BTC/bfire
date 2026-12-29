import {
  RestIndexerProvider,
  Transaction,
  getAllNormalizedVtxos,
  isVtxoSpent,
  type Identity,
  type OperatorInfo,
  type OperatorProvider,
} from '@arkade-os/sdk'
import { bytesToHex } from '../lib/bytes'
import { computePayoff, isValidPartialDelta, isValidSplitPayout } from '../protocol/payoff'
import { operatorUrlFor, type ArkadeNetworkName } from '../protocol/constants'
import type { StoredTrade } from '../types'
import { decodeArkPayout, madEscrowPayoff } from './madEscrow'
import {
  buildTimeoutForfeitTx,
  submitTimeoutForfeit,
  type BuiltForfeitTx,
} from './forfeit'
import { liveFundingCommitted } from './liveEscrow'
import { buildLiveEscrowContext, type LiveEscrowContext } from './liveTrade'
import { readLiveOperator } from './madVtxo'
import {
  combineSignedOffchainTx,
  encodePsbt,
  signedOffchainFromPsbts,
  type SignedOffchainTx,
} from './offchain'
import {
  buildCooperativeSettleTx,
  signSettleTx,
  submitSettleTx,
  type BuiltSettleTx,
  type CooperativeSettleAction,
  type EscrowSpendCoin,
} from './settle'
import type { MadEscrowVtxo } from './madVtxo'

export type SettlementAction = 'close' | 'partial' | 'cancel' | 'forfeit'

export interface SettlementOutput {
  role: string
  sats: number
  scriptHex: string
}

export interface SettlementWrapPayload {
  bf: '0.2'
  kind: 'ark.settle'
  type: 'propose' | 'complete'
  tradeId: string
  action: SettlementAction
  initiatorRole: 'buyer' | 'seller'
  outputs: SettlementOutput[]
  arkTxPsbt: string
  checkpointPsbts: string[]
  partialDelta?: number
  buyerSats?: number
  sellerSats?: number
  arkTxid?: string
  counterpartyArkTxPsbt?: string
  counterpartyCheckpointPsbts?: string[]
}

export interface SettlementContext {
  tradeId: string
  network: ArkadeNetworkName
  operatorUrl?: string
  operator?: OperatorInfo
  escrow: MadEscrowVtxo
  coin: EscrowSpendCoin
  priceSats: number
  bondSats: number
  buyerAddress: string
  sellerAddress: string
  partialDelta?: number
  buyerSats?: number
  sellerSats?: number
  now?: number
}

export interface SettlementSubmitProvider {
  submitTx: OperatorProvider['submitTx']
  finalizeTx: OperatorProvider['finalizeTx']
}

function operatorUrl(ctx: SettlementContext): string {
  return ctx.operatorUrl ?? operatorUrlFor(ctx.network)
}

async function operatorInfo(ctx: SettlementContext): Promise<OperatorInfo> {
  return ctx.operator ?? readLiveOperator(ctx.network)
}

export function isSettlementWrapPayload(value: unknown): value is SettlementWrapPayload {
  if (!value || typeof value !== 'object') return false
  const payload = value as Partial<SettlementWrapPayload>
  return (
    payload.bf === '0.2' &&
    payload.kind === 'ark.settle' &&
    (payload.type === 'propose' || payload.type === 'complete') &&
    typeof payload.tradeId === 'string' &&
    (payload.action === 'close' ||
      payload.action === 'partial' ||
      payload.action === 'cancel' ||
      payload.action === 'forfeit') &&
    (payload.initiatorRole === 'buyer' || payload.initiatorRole === 'seller') &&
    Array.isArray(payload.outputs) &&
    typeof payload.arkTxPsbt === 'string' &&
    Array.isArray(payload.checkpointPsbts)
  )
}

export function expectedSettlementOutputs(input: {
  action: SettlementAction
  priceSats: number
  bondSats: number
  bondRatio: number
  buyerAddress: string
  sellerAddress: string
  forfeitAddress: string
  network: ArkadeNetworkName
  partialDelta?: number
  buyerSats?: number
  sellerSats?: number
}): SettlementOutput[] {
  const payoff = madEscrowPayoff(input.priceSats, input.bondSats)
  if (input.action === 'close') {
    return [
      payoutMeta(input.sellerAddress, input.network, payoff.close.sellerSats, 'seller'),
      payoutMeta(input.buyerAddress, input.network, payoff.close.buyerSats, 'buyer'),
    ]
  }
  if (input.action === 'cancel') {
    return [
      payoutMeta(input.buyerAddress, input.network, payoff.cancel.buyerSats, 'buyer'),
      payoutMeta(input.sellerAddress, input.network, payoff.cancel.sellerSats, 'seller'),
    ]
  }
  if (input.action === 'partial') {
    const split = partialSplit(input)
    return [
      ...(split.sellerSats > 0 ? [payoutMeta(input.sellerAddress, input.network, split.sellerSats, 'seller')] : []),
      ...(split.buyerSats > 0 ? [payoutMeta(input.buyerAddress, input.network, split.buyerSats, 'buyer')] : []),
    ]
  }
  return [payoutMeta(input.forfeitAddress, input.network, payoff.forfeit.destinationSats, 'forfeit')]
}

function payoutMeta(
  address: string,
  network: ArkadeNetworkName,
  sats: number,
  role: string,
): SettlementOutput {
  const decoded = decodeArkPayout(address, network, `${role}Address`)
  return { role, sats, scriptHex: bytesToHex(decoded.pkScript) }
}

function partialSplit(input: {
  priceSats: number
  bondSats: number
  bondRatio: number
  partialDelta?: number
  buyerSats?: number
  sellerSats?: number
}): { buyerSats: number; sellerSats: number; delta: number } {
  const total = madEscrowPayoff(input.priceSats, input.bondSats).totalSats
  if (input.buyerSats !== undefined && input.sellerSats !== undefined) {
    if (input.buyerSats + input.sellerSats !== total) {
      throw new Error('Partial refund outputs must sum to the locked escrow total')
    }
    if (!isValidSplitPayout(input.priceSats, input.bondRatio, input.buyerSats, input.sellerSats, { live: true })) {
      throw new Error('Split amounts must stay inside the locked pot.')
    }
    return {
      buyerSats: input.buyerSats,
      sellerSats: input.sellerSats,
      delta: input.partialDelta ?? input.buyerSats - input.bondSats,
    }
  }
  const delta = input.partialDelta ?? 0
  if (!isValidPartialDelta(input.priceSats, delta)) {
    throw new Error('A partial refund must be at least 1 sat and less than the item price.')
  }
  const split = computePayoff(input.priceSats, input.bondRatio, delta)
  if (!split.partial) throw new Error('Partial payoff missing')
  return { buyerSats: split.partial.buyer, sellerSats: split.partial.seller, delta }
}

export function assertOutputsMatch(actual: SettlementOutput[], expected: SettlementOutput[]): void {
  if (actual.length !== expected.length) {
    throw new Error('Settlement outputs do not match the agreed breakdown')
  }
  for (let index = 0; index < expected.length; index++) {
    const left = actual[index]
    const right = expected[index]
    if (left.role !== right.role || left.sats !== right.sats || left.scriptHex !== right.scriptHex) {
      throw new Error('Settlement outputs do not match the agreed trade, refund, or forfeit amounts')
    }
  }
}

async function buildActionTx(
  ctx: SettlementContext,
  action: SettlementAction,
  operator: OperatorInfo,
): Promise<{
  unsigned: BuiltSettleTx['unsigned']
  outputs: SettlementOutput[]
  builtSettle?: BuiltSettleTx
  builtForfeit?: BuiltForfeitTx
}> {
  if (action === 'forfeit') {
    const built = await buildTimeoutForfeitTx({
      escrow: ctx.escrow,
      coin: ctx.coin,
      priceSats: ctx.priceSats,
      bondSats: ctx.bondSats,
      operator,
      now: ctx.now,
      indexer: ctx.coin.sourceTx ? undefined : new RestIndexerProvider(operatorUrl(ctx)),
    })
    const pinned = decodeArkPayout(ctx.escrow.forfeitDestination, ctx.network, 'forfeitAddress')
    return {
      unsigned: built.unsigned,
      outputs: [{ role: 'forfeit', sats: built.destinationSats, scriptHex: bytesToHex(pinned.pkScript) }],
      builtForfeit: built,
    }
  }
  const settleAction: CooperativeSettleAction = action === 'partial' ? 'partial' : action
  const built = await buildCooperativeSettleTx({
    action: settleAction,
    escrow: ctx.escrow,
    coin: ctx.coin,
    priceSats: ctx.priceSats,
    bondSats: ctx.bondSats,
    buyerAddress: ctx.buyerAddress,
    sellerAddress: ctx.sellerAddress,
    operator,
    partialDelta: ctx.partialDelta,
    buyerSats: ctx.buyerSats,
    sellerSats: ctx.sellerSats,
    exitDelay: ctx.escrow.exitDelay,
  })
  return { unsigned: built.unsigned, outputs: built.outputs, builtSettle: built }
}

export async function proposeSettlement(input: {
  ctx: SettlementContext
  action: SettlementAction
  initiatorRole: 'buyer' | 'seller'
  identity: Identity
}): Promise<SettlementWrapPayload> {
  const operator = await operatorInfo(input.ctx)
  const built = await buildActionTx(input.ctx, input.action, operator)
  const signed =
    input.action === 'forfeit'
      ? {
          arkTx: built.unsigned.arkTx,
          checkpoints: built.unsigned.checkpoints,
          arkTxPsbt: encodePsbt(built.unsigned.arkTx),
          checkpointPsbts: built.unsigned.checkpoints.map(encodePsbt),
        }
      : await signSettleTx(
          {
            action: input.action === 'partial' ? 'partial' : input.action,
            unsigned: built.unsigned,
            outputs: built.outputs,
          },
          input.identity,
        )
  return {
    bf: '0.2',
    kind: 'ark.settle',
    type: 'propose',
    tradeId: input.ctx.tradeId,
    action: input.action,
    initiatorRole: input.initiatorRole,
    outputs: built.outputs,
    arkTxPsbt: signed.arkTxPsbt,
    checkpointPsbts: signed.checkpointPsbts,
    partialDelta: input.ctx.partialDelta,
  }
}

export async function acceptSettlement(input: {
  ctx: SettlementContext
  proposal: SettlementWrapPayload
  identity: Identity
  bondRatio: number
  provider?: SettlementSubmitProvider
  existingTxid?: string
}): Promise<{ arkTxid: string; complete: SettlementWrapPayload; signed: SignedOffchainTx }> {
  if (input.existingTxid) {
    return {
      arkTxid: input.existingTxid,
      signed: signedOffchainFromPsbts({
        unsigned: (await buildActionTx(input.ctx, input.proposal.action, await operatorInfo(input.ctx))).unsigned,
        arkTxPsbt: input.proposal.arkTxPsbt,
        checkpointPsbts: input.proposal.checkpointPsbts,
      }),
      complete: {
        ...input.proposal,
        type: 'complete',
        arkTxid: input.existingTxid,
      },
    }
  }
  if (input.proposal.tradeId !== input.ctx.tradeId) {
    throw new Error('Settlement proposal tradeId mismatch')
  }
  const expected = expectedSettlementOutputs({
    action: input.proposal.action,
    priceSats: input.ctx.priceSats,
    bondSats: input.ctx.bondSats,
    bondRatio: input.bondRatio,
    buyerAddress: input.ctx.buyerAddress,
    sellerAddress: input.ctx.sellerAddress,
    forfeitAddress: input.ctx.escrow.forfeitDestination,
    network: input.ctx.network,
    partialDelta: input.proposal.partialDelta ?? input.ctx.partialDelta,
    buyerSats: input.proposal.buyerSats,
    sellerSats: input.proposal.sellerSats,
  })
  assertOutputsMatch(input.proposal.outputs, expected)

  const operator = await operatorInfo(input.ctx)
  const built = await buildActionTx(
    { ...input.ctx, partialDelta: input.proposal.partialDelta ?? input.ctx.partialDelta },
    input.proposal.action,
    operator,
  )
  assertOutputsMatch(built.outputs, expected)

  let signed: SignedOffchainTx
  if (input.proposal.action === 'forfeit') {
    signed = {
      arkTx: built.unsigned.arkTx,
      checkpoints: built.unsigned.checkpoints,
      arkTxPsbt: encodePsbt(built.unsigned.arkTx),
      checkpointPsbts: built.unsigned.checkpoints.map(encodePsbt),
    }
  } else {
    const local = await signSettleTx(
      {
        action: input.proposal.action === 'partial' ? 'partial' : input.proposal.action,
        unsigned: built.unsigned,
        outputs: built.outputs,
      },
      input.identity,
    )
    const remote = signedOffchainFromPsbts({
      unsigned: built.unsigned,
      arkTxPsbt: input.proposal.arkTxPsbt,
      checkpointPsbts: input.proposal.checkpointPsbts,
    })
    signed = combineSignedOffchainTx(built.unsigned, [remote, local])
  }

  const arkTxid =
    input.proposal.action === 'forfeit'
      ? await submitTimeoutForfeit({
          built: built.builtForfeit!,
          operatorUrl: operatorUrl(input.ctx),
          provider: input.provider,
        })
      : await submitSettleTx({
          signed,
          operatorUrl: operatorUrl(input.ctx),
          provider: input.provider,
        })
  if (!arkTxid) throw new Error('Operator did not return an Ark txid')

  return {
    arkTxid,
    signed,
    complete: {
      ...input.proposal,
      type: 'complete',
      arkTxid,
      counterpartyArkTxPsbt: signed.arkTxPsbt,
      counterpartyCheckpointPsbts: signed.checkpointPsbts,
    },
  }
}

export async function lookupEscrowCoin(input: {
  escrowPkScriptHex: string
  expectedValue: number
  operatorUrl: string
  indexer?: Pick<RestIndexerProvider, 'getVtxos'>
}): Promise<EscrowSpendCoin> {
  const indexer = input.indexer ?? new RestIndexerProvider(input.operatorUrl)
  const vtxos = await getAllNormalizedVtxos(indexer, [input.escrowPkScriptHex])
  const unspent = vtxos.filter((vtxo) => !isVtxoSpent(vtxo) && !vtxo.isSwept && vtxo.value === input.expectedValue)
  const coin = unspent[0]
  if (!coin) throw new Error('No unspent escrow VTXO found for this trade')
  return { txid: coin.txid, vout: coin.vout, value: coin.value }
}

async function attachEscrowPrevArkTx(input: {
  coin: EscrowSpendCoin
  operatorUrl: string
  indexer?: Pick<RestIndexerProvider, 'getVirtualTxs'>
}): Promise<EscrowSpendCoin> {
  if (input.coin.sourceTx && input.coin.sourceTx.length > 0) return input.coin
  const indexer = input.indexer ?? new RestIndexerProvider(input.operatorUrl)
  try {
    const { txs } = await indexer.getVirtualTxs([input.coin.txid])
    const encoded = txs[0]
    if (!encoded) return input.coin
    const binary = atob(encoded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    const tx = bytes[0] === 0x70 ? Transaction.fromPSBT(bytes) : Transaction.fromRaw(bytes)
    return { ...input.coin, sourceTx: tx.toBytes(true) }
  } catch {
    return input.coin
  }
}

export function fundingTxidFromTrade(stored: StoredTrade): string | null {
  const fundingTxid = [...(stored.events ?? [])]
    .reverse()
    .find((event) => event.envelope.type === 'trade.fund_finalize')?.envelope.body.fundingTxid
  return typeof fundingTxid === 'string' ? fundingTxid : null
}

export async function settlementContextFromTrade(input: {
  stored: StoredTrade
  network: ArkadeNetworkName
  operator?: OperatorInfo
  partialDelta?: number
  now?: number
  coin?: EscrowSpendCoin
}): Promise<SettlementContext> {
  if (!liveFundingCommitted(input.stored) && !input.coin) {
    throw new Error('Live settlement needs a committed escrow funding transaction')
  }
  const timeoutAt = input.stored.trade.timeoutAt ?? 0
  const operator = input.operator ?? (await readLiveOperator(input.network))
  const live: LiveEscrowContext = await buildLiveEscrowContext({
    stored: input.stored,
    timeoutAt,
    network: input.network,
    operator,
  })
  const fundingTxid = fundingTxidFromTrade(input.stored)
  const coin = await attachEscrowPrevArkTx({
    coin:
      input.coin ??
      (fundingTxid
        ? { txid: fundingTxid, vout: 0, value: live.priceSats + 2 * live.bondSats }
        : await lookupEscrowCoin({
            escrowPkScriptHex: live.escrow.pkScriptHex,
            expectedValue: live.priceSats + 2 * live.bondSats,
            operatorUrl: operatorUrlFor(input.network),
          })),
    operatorUrl: operatorUrlFor(input.network),
  })
  return {
    tradeId: input.stored.id,
    network: input.network,
    operator,
    escrow: live.escrow,
    coin,
    priceSats: live.priceSats,
    bondSats: live.bondSats,
    buyerAddress: live.buyer.address,
    sellerAddress: live.seller.address,
    partialDelta: input.partialDelta,
    buyerSats:
      input.stored.trade.splitRequest && !input.stored.trade.splitRequest.amendRelease
        ? input.stored.trade.splitRequest.buyerSats
        : input.stored.trade.agreedReleaseSplit?.buyerSats,
    sellerSats:
      input.stored.trade.splitRequest && !input.stored.trade.splitRequest.amendRelease
        ? input.stored.trade.splitRequest.sellerSats
        : input.stored.trade.agreedReleaseSplit?.sellerSats,
    now: input.now,
  }
}
