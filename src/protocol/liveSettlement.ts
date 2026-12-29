import { identityFromSecret } from '../ark/keys'
import { liveFundingCommitted, liveTradeUsesRealEscrow } from '../ark/liveEscrow'
import {
  acceptSettlement,
  proposeSettlement,
  settlementContextFromTrade,
  type SettlementAction,
  type SettlementSubmitProvider,
  type SettlementWrapPayload,
} from '../ark/settlement'
import { ARKADE_NETWORK, type ArkadeNetworkName } from './constants'
import type { Role, Session, StoredTrade } from '../types'
import { agreedSettlementSplit, sellerTopUpError } from './payoutAdjust'
import { countersignRefusal } from './settlementPolicy'

export type { SettlementAction }

export function liveSettlementRequired(stored: StoredTrade): boolean {
  return liveTradeUsesRealEscrow(stored) && liveFundingCommitted(stored)
}

function localArkSecret(stored: StoredTrade, session: Session | null, role: Role): string {
  if (session?.arkSecretHex) return session.arkSecretHex
  return role === 'buyer' ? stored.actors.buyerArkSecret : stored.actors.sellerArkSecret
}

function settledStage(action: SettlementAction): StoredTrade['trade']['stage'] {
  if (action === 'partial') return 'partial'
  if (action === 'cancel') return 'canceled'
  if (action === 'forfeit') return 'forfeit'
  return 'closed'
}

export function markTradeSettled(stored: StoredTrade, action: SettlementAction, arkTxid: string): StoredTrade {
  if (!arkTxid) throw new Error('Cannot close a trade without an operator-accepted Ark txid')
  if (stored.trade.settleArkTxid === arkTxid && stored.trade.stage === settledStage(action)) {
    return stored
  }
  return {
    ...stored,
    settlement: {
      action,
      status: 'submitted',
      arkTxid,
      proposal: stored.settlement?.proposal,
      complete: stored.settlement?.complete,
    },
    trade: {
      ...stored.trade,
      stage: settledStage(action),
      settleArkTxid: arkTxid,
      settlementAction: action,
      settledAt: stored.trade.settledAt ?? Math.floor(Date.now() / 1000),
      splitRequest: action === 'partial' ? null : stored.trade.splitRequest,
      cancelRequest: action === 'cancel' ? null : stored.trade.cancelRequest,
      payoff:
        action === 'partial' && agreedSettlementSplit(stored.trade)
          ? {
              ...stored.trade.payoff,
              partial: {
                delta: Math.max(0, stored.trade.payoff.happy.buyer - agreedSettlementSplit(stored.trade)!.buyerSats),
                buyer: agreedSettlementSplit(stored.trade)!.buyerSats,
                seller: agreedSettlementSplit(stored.trade)!.sellerSats,
              },
            }
          : stored.trade.payoff,
      log: [...stored.trade.log, `Arkade settlement broadcast ${arkTxid}.`],
    },
  }
}

function partialDeltaFor(stored: StoredTrade, action: SettlementAction, partialDelta?: number): number | undefined {
  if (action !== 'partial') return undefined
  if (partialDelta !== undefined) return partialDelta
  const split = agreedSettlementSplit(stored.trade)
  if (split) {
    return split.buyerSats - stored.trade.payoff.happy.buyer
  }
  return stored.trade.partialDelta
}

export async function executeLiveTimeoutForfeit(input: {
  stored: StoredTrade
  session: Session | null
  role: Role
  network?: ArkadeNetworkName
  now?: number
  provider?: SettlementSubmitProvider
}): Promise<{ stored: StoredTrade; complete: SettlementWrapPayload }> {
  if (input.stored.trade.settleArkTxid) {
    const complete = (input.stored.settlement?.complete ?? {
      bf: '0.2',
      kind: 'ark.settle',
      type: 'complete',
      tradeId: input.stored.id,
      action: 'forfeit',
      initiatorRole: input.role,
      outputs: [],
      arkTxPsbt: '',
      checkpointPsbts: [],
      arkTxid: input.stored.trade.settleArkTxid,
    }) as SettlementWrapPayload
    return {
      stored: markTradeSettled(input.stored, 'forfeit', input.stored.trade.settleArkTxid),
      complete,
    }
  }
  const started = await beginLiveSettlement({
    stored: input.stored,
    session: input.session,
    role: input.role,
    action: 'forfeit',
    network: input.network,
    now: input.now,
  })
  return finishLiveSettlement({
    stored: started.stored,
    session: input.session,
    role: input.role,
    proposal: started.proposal,
    network: input.network,
    provider: input.provider,
    now: input.now,
  })
}

export async function beginLiveSettlement(input: {
  stored: StoredTrade
  session: Session | null
  role: Role
  action: SettlementAction
  network?: ArkadeNetworkName
  partialDelta?: number
  now?: number
}): Promise<{ stored: StoredTrade; proposal: SettlementWrapPayload }> {
  if (input.stored.trade.settleArkTxid) {
    return {
      stored: input.stored,
      proposal: (input.stored.settlement?.proposal ?? {
        bf: '0.2',
        kind: 'ark.settle',
        type: 'complete',
        tradeId: input.stored.id,
        action: input.action,
        initiatorRole: input.role,
        outputs: [],
        arkTxPsbt: '',
        checkpointPsbts: [],
        arkTxid: input.stored.trade.settleArkTxid,
      }) as SettlementWrapPayload,
    }
  }
  if (input.action === 'partial' && input.stored.trade.splitRequest?.amendRelease) {
    throw new Error('Approving extra shipping does not settle the escrow')
  }
  const settlingSplit = agreedSettlementSplit(input.stored.trade)
  if (input.action === 'partial' && settlingSplit) {
    const topUpError = sellerTopUpError(input.stored.trade, settlingSplit.sellerSats)
    if (topUpError) throw new Error(topUpError)
  }
  if (input.action === 'close' && input.stored.trade.agreedReleaseSplit) {
    throw new Error('Release must pay the agreed shipping amendment')
  }
  const network = input.network ?? ARKADE_NETWORK
  const ctx = await settlementContextFromTrade({
    stored: input.stored,
    network,
    partialDelta: partialDeltaFor(input.stored, input.action, input.partialDelta),
    now: input.now,
  })
  const identity = identityFromSecret(localArkSecret(input.stored, input.session, input.role))
  const proposal = await proposeSettlement({
    ctx,
    action: input.action,
    initiatorRole: input.role,
    identity,
  })
  if (input.action === 'partial' && settlingSplit) {
    proposal.buyerSats = settlingSplit.buyerSats
    proposal.sellerSats = settlingSplit.sellerSats
    proposal.partialDelta = ctx.partialDelta
  }
  return {
    stored: {
      ...input.stored,
      settlement: { action: input.action, status: 'proposed', proposal },
      forfeitArtifact:
        input.action === 'forfeit'
          ? {
              timeoutAt: input.stored.trade.timeoutAt ?? 0,
              forfeitAddress: input.stored.trade.listing.forfeitAddress || input.stored.trade.listing.forfeit,
              destinationSats: proposal.outputs[0]?.sats ?? 0,
              arkTxPsbt: proposal.arkTxPsbt,
              checkpointPsbts: proposal.checkpointPsbts,
            }
          : input.stored.forfeitArtifact,
      trade: {
        ...input.stored.trade,
        log: [...input.stored.trade.log, 'Waiting for the other device to countersign the Arkade settlement.'],
      },
    },
    proposal,
  }
}

export async function finishLiveSettlement(input: {
  stored: StoredTrade
  session: Session | null
  role: Role
  proposal: SettlementWrapPayload
  network?: ArkadeNetworkName
  provider?: SettlementSubmitProvider
  now?: number
}): Promise<{ stored: StoredTrade; complete: SettlementWrapPayload }> {
  if (input.stored.trade.settleArkTxid) {
    const complete = (input.stored.settlement?.complete ?? {
      ...input.proposal,
      type: 'complete',
      arkTxid: input.stored.trade.settleArkTxid,
    }) as SettlementWrapPayload
    return {
      stored: markTradeSettled(input.stored, input.proposal.action, input.stored.trade.settleArkTxid),
      complete,
    }
  }
  const refusal = countersignRefusal(input.stored, input.role, input.proposal)
  if (refusal) throw new Error(refusal)
  const network = input.network ?? ARKADE_NETWORK
  const ctx = await settlementContextFromTrade({
    stored: input.stored,
    network,
    partialDelta: input.proposal.partialDelta,
    now: input.proposal.action === 'forfeit' ? (input.now ?? Math.floor(Date.now() / 1000)) : undefined,
  })
  const identity = identityFromSecret(localArkSecret(input.stored, input.session, input.role))
  const accepted = await acceptSettlement({
    ctx,
    proposal: input.proposal,
    identity,
    bondRatio: input.stored.trade.listing.bondRatio,
    provider: input.provider,
    existingTxid: input.stored.settlement?.arkTxid,
  })
  let next = markTradeSettled(input.stored, input.proposal.action, accepted.arkTxid)
  next = {
    ...next,
    settlement: {
      action: input.proposal.action,
      status: 'submitted',
      arkTxid: accepted.arkTxid,
      proposal: input.proposal,
      complete: accepted.complete,
    },
  }
  return { stored: next, complete: accepted.complete }
}

export function applyRemoteSettlementComplete(stored: StoredTrade, complete: SettlementWrapPayload): StoredTrade {
  if (complete.type !== 'complete' || !complete.arkTxid) {
    throw new Error('Settlement complete wrap is missing an Ark txid')
  }
  return markTradeSettled(stored, complete.action, complete.arkTxid)
}
