import { isTradeControlType } from '../protocol/tradeSyncPolicy'
import type { StoredTrade } from '../types'

const FUNDING_RETRY_TYPES = new Set(['trade.fund_psbt', 'trade.fund_input', 'trade.fund_finalize'])

/** Exact `/trades/<tradeId>` match, ignoring a trailing slash. */
export function tradeIdFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/trades\/([^/]+)\/?$/)
  if (!match?.[1]) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

/**
 * True when this tab is visible and the user is already on that trade's page,
 * so live UI updates make a "Trade update" alert redundant.
 */
export function isViewingTradeInForeground(tradeId: string): boolean {
  if (!tradeId) return false
  if (typeof document === 'undefined' || typeof window === 'undefined') return false
  if (document.visibilityState !== 'visible') return false
  return tradeIdFromPath(window.location.pathname) === tradeId
}

export function isSilentTradeSyncEvent(type: string | undefined): boolean {
  if (!type) return false
  return isTradeControlType(type)
}

function fundingStateUnchanged(previous: StoredTrade, next: StoredTrade): boolean {
  return (
    previous.trade.stage === next.trade.stage &&
    previous.trade.buyerBoarded === next.trade.buyerBoarded &&
    previous.trade.sellerBoarded === next.trade.sellerBoarded &&
    previous.trade.timeoutAt === next.trade.timeoutAt
  )
}

export function isRedundantFundingRetry(
  eventType: string | undefined,
  previous: StoredTrade | null | undefined,
  next: StoredTrade,
): boolean {
  if (!eventType || !FUNDING_RETRY_TYPES.has(eventType) || !previous) return false
  return fundingStateUnchanged(previous, next)
}

export interface TradeUpdateNoticeInput {
  tradeId: string
  created?: boolean
  eventType?: string
  applied?: boolean
  previous?: StoredTrade | null
  next: StoredTrade
}

/**
 * Whether an incoming trade event should raise a user-facing update
 * (OS notification, in-app toast, unread badge).
 */
export function shouldSurfaceTradeUpdate(input: TradeUpdateNoticeInput): boolean {
  const proposalNotice =
    input.eventType === 'trade.split_propose' ||
    input.eventType === 'trade.split_decline' ||
    input.eventType === 'trade.cancel_request'
  if (input.applied === false && !proposalNotice) return false
  if (isSilentTradeSyncEvent(input.eventType)) return false
  if (isRedundantFundingRetry(input.eventType, input.previous, input.next)) return false
  if (isViewingTradeInForeground(input.tradeId)) return false
  return true
}

/** Actionable app alerts (errors, reload/setup) are never gated by trade-page viewing. */
export function shouldSurfaceActionableAlert(): boolean {
  return true
}
