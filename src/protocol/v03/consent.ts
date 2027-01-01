import type { Proposal, Trade } from './trade'
import type { LiveLimits } from './profile'
import type { Role } from './types'
import { agreementHash } from './agreement'
import { canonicalize } from './canonical'

/**
 * May this device sign without a new tap? The co-signature is the user's consent,
 * so the answer is yes only for the cases that the protocol lists.
 */
export function maySignWithoutAsking(input: {
  trade: Trade
  proposal: Proposal
  role: Role
  /** Latest deadline that the user approved in advance. */
  deadlineLimit?: number
  /** Required, so that no amendment is signed without the clock and the expiry of the funds. */
  live: LiveLimits
}): boolean {
  const { trade, proposal, role } = input
  if (trade.state !== 'locked' || trade.unknownTerms || trade.conflict || !trade.agreement) return false
  if (!trade.proposals.includes(proposal) || proposal.rejected) return false
  if (
    proposal.action.kind === 'amend' &&
    trade.profile.liveAmendError(trade.agreement, proposal.action.next, input.live) !== null
  ) {
    return false
  }
  // A top-up moves new coins. Both traders must tap. Deadline consent never covers it.
  if (proposal.action.kind === 'amend' && proposal.action.topUp) return false
  // The user's own proposal needs the other person's answer before this device completes it.
  if (proposal.from === role) return proposal.approved

  if (proposal.action.kind === 'settle') {
    const { allocation } = proposal.action
    return role === 'seller'
      ? allocation.seller >= trade.profile.release(trade.agreement).seller
      : allocation.buyer >= trade.profile.refund(trade.agreement).buyer
  }

  if (input.deadlineLimit === undefined) return false
  const { next } = proposal.action
  const deadline = trade.profile.deadline(next)
  if (deadline > input.deadlineLimit) return false
  const deadlineOnly = {
    ...trade.agreement,
    params: { ...trade.agreement.params, deadline },
    prior: agreementHash(trade.agreement),
  }
  return canonicalize(next) === canonicalize(deadlineOnly)
}

/** The user must see these facts before the first lock signature. */
export function lockBlocker(trade: Trade, now: number): string | null {
  if (trade.conflict) return 'The seller sent two different agreements. Start a new trade.'
  if (trade.state !== 'accepted' || !trade.agreement) return 'This trade is not ready to lock.'
  if (now >= trade.profile.lastLockTime(trade.agreement)) return 'It is too late to lock this trade safely.'
  return null
}
