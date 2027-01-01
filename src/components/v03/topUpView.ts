import { topUpExpiresAt } from '../../ark/bondEscrow1/transactions'
import type { Proposal } from '../../protocol/v03/trade'
import { messageOf } from '../../state/v03/outbox'
import type { TradeSummary } from '../../state/v03/desk'

type Seen = Pick<TradeSummary, 'record'>

function messages({ record }: Seen) {
  return [...record.received, ...record.sent.map(messageOf)]
}

function sellerTopUpSign(summary: Seen, proposal: Pick<Proposal, 'id'>) {
  return messages(summary).find((message) => {
    const contract = message.body?.contract as { tx?: unknown; step?: unknown; proposal?: unknown } | undefined
    if (!contract || typeof contract.tx !== 'string') return false
    if (message.type === 'approve' && message.re === proposal.id) return true
    return message.type === 'lock' && contract.step === 'topup-sign' && contract.proposal === proposal.id
  })
}

/** The seller signed, so the buyer's next tap moves the money. */
export function sellerSignedTopUp(summary: Seen, proposal: Pick<Proposal, 'id'>): boolean {
  return Boolean(sellerTopUpSign(summary, proposal))
}

/** When the outstanding seller approval dies. Missing `expires` still uses the local 24-hour window. */
export function topUpApprovalUntil(summary: Seen, proposal: Pick<Proposal, 'id'>, oldDeadline: number): number | null {
  const signed = sellerTopUpSign(summary, proposal)
  if (!signed) return null
  return topUpExpiresAt(signed.createdAt, oldDeadline)
}

/** The buyer named coins for this top-up, so a cancel must spend one of them. */
export function topUpCoinsListed(summary: Seen, proposal: Pick<Proposal, 'id' | 'message'>): boolean {
  const bodies = [proposal.message.body.contract, ...messages(summary).filter((message) => message.re === proposal.id).map((message) => message.body?.contract)]
  return bodies.some((data) => data && typeof data === 'object' && Array.isArray((data as { coins?: unknown }).coins))
}

export function topUpOf(proposal: Pick<Proposal, 'action'>): number {
  return proposal.action.kind === 'amend' ? proposal.action.topUp ?? 0 : 0
}
