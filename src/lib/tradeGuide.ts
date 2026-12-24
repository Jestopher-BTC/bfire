import type { Role, TradeState } from '../types'

export const TRADE_STEPS = [
  { n: 1, label: 'Lock Deposit' },
  { n: 2, label: 'Share Details' },
  { n: 3, label: 'Ship / Meet' },
  { n: 4, label: 'Confirm & Release' },
] as const

export type UserStep = 1 | 2 | 3 | 4

const DONE_STAGES = new Set(['closed', 'partial', 'forfeit', 'flake_swept', 'canceled'])

export function isTradeFinished(trade: TradeState): boolean {
  return DONE_STAGES.has(trade.stage)
}

export function currentUserStep(trade: TradeState): UserStep {
  if (trade.stage === 'closed' || trade.stage === 'partial' || trade.stage === 'forfeit') return 4
  if (trade.shipped) return 4
  if (trade.stage === 'handoff' || trade.stage === 'rolled' || trade.detailsReady) return 3
  if (trade.stage === 'locked' || (trade.stage === 'canceled' && trade.escrow)) return 2
  return 1
}

export function tradeStatusLabel(trade: TradeState): string {
  if (trade.stage === 'closed') return 'Completed'
  if (trade.stage === 'partial') return 'Completed — Partial Refund Applied'
  if (trade.stage === 'forfeit') return 'Timed out'
  if (trade.stage === 'flake_swept') return 'Refunded'
  if (trade.stage === 'canceled') {
    return trade.payouts.buyer || trade.payouts.seller ? 'Canceled — Full Refund Sent' : 'Canceled'
  }
  const step = currentUserStep(trade)
  return `Step ${step} of 4 · ${TRADE_STEPS[step - 1].label}`
}

export function otherRole(role: Role): Role {
  return role === 'buyer' ? 'seller' : 'buyer'
}

export function roleLabel(role: Role): string {
  return role === 'buyer' ? 'Buyer' : 'Seller'
}

export function waitingOnRole(trade: TradeState, role: Role): Role | null {
  if (isTradeFinished(trade)) return null
  const step = currentUserStep(trade)
  if (step === 1) {
    if (role === 'buyer' && !trade.buyerBoarded) return null
    if (role === 'seller' && !trade.sellerBoarded) return null
    if (!trade.buyerBoarded) return 'buyer'
    if (!trade.sellerBoarded) return 'seller'
    return null
  }
  if (step === 2) return null
  if (step === 3) return role === 'seller' ? null : 'seller'
  if (step === 4) return role === 'buyer' ? null : 'buyer'
  return null
}
