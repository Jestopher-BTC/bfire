import { ArkAddress, type OperatorInfo } from '@arkade-os/sdk'
import { computePayoff } from '../protocol/payoff'
import type { ArkadeNetworkName } from '../protocol/constants'
import type { Role, StoredTrade } from '../types'
import {
  buildAtomicFundingTx,
  fundingCoinFromVtxo,
  selectCoveringCoins,
  signFundingAsBuyer,
  signFundingAsSeller,
  type BuiltFundingTx,
  type FundingParty,
} from './funding'
import { identityFromSecret } from './keys'
import {
  assertAtomicFundingReady,
  assertLiveForfeitDestination,
  deserializeFundingCoin,
  latestFundingShare,
  serializeFundingCoin,
  type LiveFundingShare,
} from './liveEscrow'
import { buildMadEscrowVtxo, exitDelayFromOperator, operatorXOnlyHex, type MadEscrowVtxo } from './madVtxo'
import { decodePsbt, encodePsbt, mergeSignedTransactions, type SignedOffchainTx } from './offchain'
import { buildCooperativeSettleTx, coSignSettleTx, type CooperativeSettleAction } from './settle'
import { buildTimeoutForfeitTx } from './forfeit'
import type { ManagedArkWallet } from './wallet'

export interface LiveEscrowContext {
  escrow: MadEscrowVtxo
  operator: OperatorInfo
  buyer: FundingParty
  seller: FundingParty
  priceSats: number
  bondSats: number
  timeoutAt: number
}

function partyFromShare(share: LiveFundingShare, role: Role): FundingParty {
  return {
    role,
    pubkey: share.pubkey,
    address: share.address,
    pkScript: ArkAddress.decode(share.address).pkScript,
    amountSats: share.amountSats,
    coins: share.coins.map(deserializeFundingCoin),
  }
}

export async function collectLiveFundingShare(input: {
  wallet: ManagedArkWallet
  role: Role
  amountSats: number
  pubkey: string
}): Promise<LiveFundingShare> {
  const [address, vtxos] = await Promise.all([input.wallet.getAddress(), input.wallet.wallet.getVtxos()])
  const coins = selectCoveringCoins(vtxos.map(fundingCoinFromVtxo), input.amountSats)
  return {
    role: input.role,
    pubkey: input.pubkey,
    address,
    amountSats: input.amountSats,
    coins: coins.map(serializeFundingCoin),
  }
}

export async function buildLiveEscrowContext(input: {
  stored: StoredTrade
  timeoutAt: number
  network: ArkadeNetworkName
  operator: OperatorInfo
}): Promise<LiveEscrowContext> {
  const buyerShare = latestFundingShare(input.stored, 'buyer')
  const sellerShare = latestFundingShare(input.stored, 'seller')
  assertAtomicFundingReady(buyerShare, sellerShare)
  const forfeitAddress = assertLiveForfeitDestination(input.stored.trade.listing, input.network)
  const serverPubkey = operatorXOnlyHex(input.operator.signerPubkey)
  const exitDelay = exitDelayFromOperator(input.operator)
  const payoff = computePayoff(input.stored.trade.listing.priceSats, input.stored.trade.listing.bondRatio)
  const escrow = await buildMadEscrowVtxo({
    buyerPubkey: buyerShare!.pubkey,
    sellerPubkey: sellerShare!.pubkey,
    serverPubkey,
    timeoutAt: input.timeoutAt,
    exitDelay,
    forfeitDestination: forfeitAddress,
    network: input.network,
    batchExpiry: input.timeoutAt + 48 * 60 * 60 + 10,
  })
  return {
    escrow,
    operator: input.operator,
    buyer: partyFromShare(buyerShare!, 'buyer'),
    seller: partyFromShare(sellerShare!, 'seller'),
    priceSats: payoff.priceSats,
    bondSats: payoff.sellerBond,
    timeoutAt: input.timeoutAt,
  }
}

export function buildLiveFundingTx(context: LiveEscrowContext): BuiltFundingTx {
  return buildAtomicFundingTx({
    escrow: context.escrow,
    seller: context.seller,
    buyer: context.buyer,
    priceSats: context.priceSats,
    bondSats: context.bondSats,
    exitDelay: context.escrow.exitDelay,
    operator: context.operator,
  })
}

export async function signLiveFundingShare(input: {
  built: BuiltFundingTx
  role: Role
  secretHex: string
  sellerInputCount: number
  buyerInputCount: number
}): Promise<SignedOffchainTx> {
  const identity = identityFromSecret(input.secretHex)
  if (input.role === 'seller') {
    return signFundingAsSeller(input.built, identity, input.sellerInputCount)
  }
  return signFundingAsBuyer(input.built, identity, input.sellerInputCount, input.buyerInputCount)
}

export function mergeLiveFundingSignatures(input: {
  built: BuiltFundingTx
  seller: SignedOffchainTx
  buyer: SignedOffchainTx
}): SignedOffchainTx {
  const arkTx = mergeSignedTransactions(input.built.unsigned.arkTx, [input.seller.arkTx, input.buyer.arkTx])
  const checkpoints = input.built.unsigned.checkpoints.map((checkpoint, index) => {
    const extras = [input.seller.checkpoints[index], input.buyer.checkpoints[index]].filter(
      (item): item is NonNullable<typeof item> => Boolean(item),
    )
    return extras.length ? mergeSignedTransactions(checkpoint, extras) : checkpoint
  })
  return {
    arkTx,
    checkpoints,
    arkTxPsbt: encodePsbt(arkTx),
    checkpointPsbts: checkpoints.map(encodePsbt),
  }
}

export function signedFromShare(share: LiveFundingShare): SignedOffchainTx | null {
  if (!share.signedArkTxPsbt) return null
  const arkTx = decodePsbt(share.signedArkTxPsbt)
  const checkpoints = (share.signedCheckpointPsbts ?? []).map(decodePsbt)
  return {
    arkTx,
    checkpoints,
    arkTxPsbt: share.signedArkTxPsbt,
    checkpointPsbts: share.signedCheckpointPsbts ?? [],
  }
}

export async function buildLiveSettlePayload(input: {
  context: LiveEscrowContext
  action: CooperativeSettleAction
  coinTxid: string
  buyerSecretHex: string
  sellerSecretHex: string
  partialDelta?: number
}): Promise<Record<string, unknown>> {
  const built = await buildCooperativeSettleTx({
    action: input.action,
    escrow: input.context.escrow,
    coin: { txid: input.coinTxid, vout: 0, value: input.context.priceSats + 2 * input.context.bondSats },
    priceSats: input.context.priceSats,
    bondSats: input.context.bondSats,
    buyerAddress: input.context.buyer.address,
    sellerAddress: input.context.seller.address,
    operator: input.context.operator,
    partialDelta: input.partialDelta,
    exitDelay: input.context.escrow.exitDelay,
  })
  const signed = await coSignSettleTx(
    built,
    identityFromSecret(input.buyerSecretHex),
    identityFromSecret(input.sellerSecretHex),
  )
  return {
    action: input.action,
    escrowAddress: input.context.escrow.address,
    settleArkTxPsbt: signed.arkTxPsbt,
    settleCheckpointPsbts: signed.checkpointPsbts,
    outputs: built.outputs,
  }
}

export function buildLiveForfeitPayload(input: {
  context: LiveEscrowContext
  coinTxid: string
  now?: number
}): Record<string, unknown> {
  const built = buildTimeoutForfeitTx({
    escrow: input.context.escrow,
    coin: { txid: input.coinTxid, vout: 0, value: input.context.priceSats + 2 * input.context.bondSats },
    priceSats: input.context.priceSats,
    bondSats: input.context.bondSats,
    operator: input.context.operator,
    now: input.now ?? input.context.timeoutAt,
  })
  return {
    timeoutAt: built.timeoutAt,
    destinationSats: built.destinationSats,
    forfeitAddress: input.context.escrow.forfeitDestination,
    forfeitArkTxPsbt: encodePsbt(built.unsigned.arkTx),
    forfeitCheckpointPsbts: built.unsigned.checkpoints.map(encodePsbt),
  }
}

export function liveFundingFinalizeBody(input: {
  context: LiveEscrowContext
  fundingTxid: string
}): Record<string, unknown> {
  return {
    timeoutAt: input.context.timeoutAt,
    fundingTxid: input.fundingTxid,
    escrowAddress: input.context.escrow.address,
    escrowPkScript: input.context.escrow.pkScriptHex,
    forfeitAddress: input.context.escrow.forfeitDestination,
  }
}
