import { ArkAddress, RestIndexerProvider, getAllNormalizedVtxos, isVtxoSpent, type OperatorInfo } from '@arkade-os/sdk'
import { computePayoff } from '../protocol/payoff'
import { dustAmountFromOperator, operatorUrlFor, type ArkadeNetworkName } from '../protocol/constants'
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
  fundingAttemptIdOf,
  committedFundingShare,
  latestFundingShare,
  liveFundingCommitted,
  serializeFundingCoin,
  type LiveFundingShare,
} from './liveEscrow'
import { coinOutlivesDeadline, coinsNeededUntil } from './coinLife'
import { reservedV03Coins } from './v03Reserved'
import { buildMadEscrowVtxo, exitDelayFromOperator, operatorXOnlyHex, type MadEscrowVtxo } from './madVtxo'
import { decodePsbt, encodePsbt, mergeSignedTransactions, type SignedOffchainTx } from './offchain'
import { buildCooperativeSettleTx, coSignSettleTx, type CooperativeSettleAction } from './settle'
import { buildTimeoutForfeitTx, forfeitArtifactFromBuilt } from './forfeit'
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

/** Empty until a v0.3 desk is running, so v0.2 funding stays the same. */
function coinsFreeForV02<T extends { txid: string; vout: number }>(vtxos: T[]): T[] {
  const reserved = reservedV03Coins()
  if (reserved.size === 0) return vtxos
  return vtxos.filter((vtxo) => !reserved.has(`${vtxo.txid}:${vtxo.vout}`))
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

const REFRESH_WAIT_MS = 2_000
const REFRESH_TRIES = 10

/** Pick coins that outlive the deadline. Refresh the wallet once when too few of them do. */
async function selectLongLivedCoins(input: {
  wallet: ManagedArkWallet
  vtxos: Awaited<ReturnType<ManagedArkWallet['wallet']['getVtxos']>>
  amountSats: number
  timeoutAt: number
  dust: number
}) {
  const pick = (vtxos: typeof input.vtxos) =>
    selectCoveringCoins(
      coinsFreeForV02(vtxos).filter((vtxo) => coinOutlivesDeadline(vtxo, input.timeoutAt)).map(fundingCoinFromVtxo),
      input.amountSats,
      input.dust,
    )
  try {
    return pick(input.vtxos)
  } catch {
    try {
      await input.wallet.renewCoinsExpiringBefore(coinsNeededUntil(input.timeoutAt))
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown error'
      throw new Error(`Your coins expire before this trade ends, and the refresh failed (${reason}). No sats moved. Try again in a few minutes.`, { cause: error })
    }
  }
  for (let attempt = 1; ; attempt++) {
    try {
      return pick(await input.wallet.wallet.getVtxos())
    } catch {
      if (attempt >= REFRESH_TRIES) {
        throw new Error('Your coins expire before this trade ends, and the refresh did not finish. No sats moved. Try again in a few minutes.')
      }
      await new Promise((resolve) => setTimeout(resolve, REFRESH_WAIT_MS))
    }
  }
}

export async function collectLiveFundingShare(input: {
  wallet: ManagedArkWallet
  role: Role
  amountSats: number
  pubkey: string
  operator?: Pick<OperatorInfo, 'dust'>
  fundingAttemptId?: number
  /** Agreed escrow deadline. The coins must outlive it. */
  timeoutAt: number
}): Promise<LiveFundingShare> {
  const [address, vtxos, operator] = await Promise.all([
    input.wallet.getAddress(),
    input.wallet.wallet.getVtxos(),
    input.operator ? Promise.resolve(input.operator) : input.wallet.wallet.getOperatorInfo(),
  ])
  const dust = dustAmountFromOperator(operator)
  const available = coinsFreeForV02(vtxos)
  // Report a balance that is too small first. A refresh cannot fix that.
  selectCoveringCoins(available.map(fundingCoinFromVtxo), input.amountSats, dust)
  const coins = await selectLongLivedCoins({ ...input, vtxos: available, dust })
  return {
    role: input.role,
    pubkey: input.pubkey,
    address,
    amountSats: input.amountSats,
    coins: coins.map(serializeFundingCoin),
    fundingAttemptId: input.fundingAttemptId ?? 0,
  }
}

export async function buildLiveEscrowContext(input: {
  stored: StoredTrade
  timeoutAt: number
  network: ArkadeNetworkName
  operator: OperatorInfo
}): Promise<LiveEscrowContext> {
  const committed = liveFundingCommitted(input.stored)
  const buyerShare = committed ? committedFundingShare(input.stored, 'buyer') : latestFundingShare(input.stored, 'buyer')
  const sellerShare = committed ? committedFundingShare(input.stored, 'seller') : latestFundingShare(input.stored, 'seller')
  assertAtomicFundingReady(buyerShare, sellerShare)
  if (!committed && fundingAttemptIdOf(buyerShare) !== fundingAttemptIdOf(sellerShare)) {
    throw new Error('Atomic escrow funding needs matching buyer and seller funding attempts.')
  }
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
    priceSats: payoff.priceSats,
    bondSats: payoff.sellerBond,
    buyerAddress: buyerShare!.address,
    sellerAddress: sellerShare!.address,
    network: input.network,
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

export async function buildLiveForfeitPayload(input: {
  context: LiveEscrowContext
  coinTxid: string
  now?: number
  sourceTx?: Uint8Array
  indexer?: Pick<RestIndexerProvider, 'getVirtualTxs'>
}): Promise<Record<string, unknown>> {
  const built = await buildTimeoutForfeitTx({
    escrow: input.context.escrow,
    coin: {
      txid: input.coinTxid,
      vout: 0,
      value: input.context.priceSats + 2 * input.context.bondSats,
      sourceTx: input.sourceTx,
    },
    priceSats: input.context.priceSats,
    bondSats: input.context.bondSats,
    operator: input.context.operator,
    now: input.now ?? input.context.timeoutAt,
    indexer: input.indexer ?? new RestIndexerProvider(operatorUrlFor(input.context.escrow.network)),
  })
  const artifact = forfeitArtifactFromBuilt(built, input.context.escrow.forfeitDestination)
  return {
    timeoutAt: artifact.timeoutAt,
    destinationSats: artifact.destinationSats,
    forfeitAddress: artifact.forfeitAddress,
    forfeitArkTxPsbt: artifact.arkTxPsbt,
    forfeitCheckpointPsbts: artifact.checkpointPsbts,
    forfeitArtifact: artifact,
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

export async function recoverLiveFundingFromIndexer(input: {
  context: LiveEscrowContext
  indexer?: Pick<RestIndexerProvider, 'getVtxos'>
}): Promise<string | null> {
  try {
    const indexer = input.indexer ?? new RestIndexerProvider(operatorUrlFor(input.context.escrow.network))
    const expectedValue = input.context.priceSats + 2 * input.context.bondSats
    const vtxos = await getAllNormalizedVtxos(indexer, [input.context.escrow.pkScriptHex])
    const coin = vtxos.find((vtxo) => !isVtxoSpent(vtxo) && !vtxo.isSwept && vtxo.value === expectedValue)
    return coin?.txid ?? null
  } catch {
    return null
  }
}
