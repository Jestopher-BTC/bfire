import type { SettlementWrapPayload } from '../ark/settlement'
import type { Listing, Role, Session, StoredTrade } from '../types'
import { sellerTopUpError } from './payoutAdjust'
import { peerTradeKey } from './tradeRuntime'

/**
 * Consent rules for settlement messages from the other device.
 *
 * The settle leaf needs both signatures, so the co-signature IS the user's consent.
 * This device may add it without a new tap only when the payout is one this user
 * already chose: their own cancel or split request, or a release that pays them in full.
 */
export function countersignRefusal(
  stored: StoredTrade,
  localRole: Role,
  proposal: SettlementWrapPayload,
): string | null {
  const { cancelRequest, splitRequest, agreedReleaseSplit } = stored.trade
  switch (proposal.action) {
    case 'close':
      if (agreedReleaseSplit) return 'Release must pay the agreed shipping amendment'
      return localRole === 'seller' ? null : 'Only the buyer can release payment'
    case 'cancel':
      return cancelRequest?.from === localRole ? null : 'This device never asked to cancel the trade'
    case 'partial': {
      const sats = (role: Role) => proposal.outputs.find((output) => output.role === role)?.sats ?? 0
      if (splitRequest?.amendRelease) {
        return 'Approving extra shipping does not settle the escrow'
      }
      if (splitRequest) {
        if (splitRequest.from !== localRole) return 'This device never proposed a split'
        const topUpError = sellerTopUpError(stored.trade, splitRequest.sellerSats)
        if (topUpError) return topUpError
        return sats('buyer') === splitRequest.buyerSats && sats('seller') === splitRequest.sellerSats
          ? null
          : 'The split amounts differ from the ones this device proposed'
      }
      if (agreedReleaseSplit) {
        const topUpError = sellerTopUpError(stored.trade, agreedReleaseSplit.sellerSats)
        if (topUpError) return topUpError
        return sats('buyer') === agreedReleaseSplit.buyerSats && sats('seller') === agreedReleaseSplit.sellerSats
          ? null
          : 'The release amounts differ from the agreed shipping amendment'
      }
      return 'This device never proposed a split'
    }
    case 'forfeit':
      // The builder checks the timeout, and the covenant pins the destination. No user signature is added.
      return null
  }
}

export type SettlementWrapDecision =
  | { kind: 'echo' | 'countersign' | 'complete' }
  | { kind: 'reject'; reason: string }

/** Decide what a decrypted settlement wrap may do, based on who signed it and what this user agreed to. */
export function assessSettlementWrap(input: {
  stored: StoredTrade
  localRole: Role
  selfTradePubkey: string
  authorTradePubkey: string
  payload: SettlementWrapPayload
}): SettlementWrapDecision {
  const { stored, localRole, payload } = input
  const self = input.authorTradePubkey === input.selfTradePubkey
  if (!self && input.authorTradePubkey !== peerTradeKey(stored, localRole)) {
    return { kind: 'reject', reason: 'Settlement sender is not a party to this trade' }
  }
  if (payload.type === 'complete') return { kind: 'complete' }
  if (self !== (payload.initiatorRole === localRole)) {
    return { kind: 'reject', reason: 'Settlement sender does not match its stated role' }
  }
  if (self) return { kind: 'echo' }
  const refusal = countersignRefusal(stored, localRole, payload)
  return refusal ? { kind: 'reject', reason: refusal } : { kind: 'countersign' }
}

/**
 * A first offer names both trade keys. Accept it only when it points at this user's own listing
 * and trade key, so a stranger cannot open a trade here and then play both sides of it.
 */
export function offerTargetsSession(
  body: Record<string, unknown>,
  listing: Pick<Listing, 'pubkey'> | undefined,
  session: Pick<Session, 'pubkey' | 'tradePubkey'>,
): boolean {
  const named = typeof body.sellerTradePubkey === 'string' ? body.sellerTradePubkey.toLowerCase() : ''
  return listing?.pubkey === session.pubkey && (!named || named === session.tradePubkey)
}
