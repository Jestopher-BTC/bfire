import { maySignWithoutAsking } from '../protocol/v03/consent'
import type { LiveLimits } from '../protocol/v03/profile'
import type { Proposal, Trade } from '../protocol/v03/trade'
import type { Role, TradeMessage } from '../protocol/v03/types'
import { roleForStoredTrade } from '../protocol/tradeSync'
import { viewerCopy, viewerStateOf } from '../components/v03/words'
import { messageOf } from '../state/v03/outbox'
import type { TradeSummary } from '../state/v03/desk'
import type { Session, StoredTrade } from '../types'
import { loadJson, saveJson } from './storage'
import { isTradeFinished, waitingOnRole } from './tradeGuide'
import { readTradeSchedule } from './tradeSchedule'
import { shouldPersistLiveTrade } from './tradeVisibility'
import { isV03TradeCompleted, v02TradeActivityAt, v03TradeActivityAt } from './tradesList'
import { readTradeTimer, wallNow } from './timers'

export const TRADE_LAST_SEEN_KEY = 'tradeLastSeen'

/** Offer or lock deadline inside this window counts as soon. Matches the trades-list urgent tone. */
export const DEADLINE_SOON_SEC = 86_400

const REOFFER_ASK = 'reoffer/1/ask'
const REOFFER_AGREE = 'reoffer/1/agree'
const REOFFER_DECLINE = 'reoffer/1/decline'

const lastSeenListeners = new Set<() => void>()
let lastSeenTick = 0

type LastSeenMap = Record<string, number>

function finiteTime(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

export function readTradeLastSeen(): LastSeenMap {
  const raw = loadJson<LastSeenMap>(TRADE_LAST_SEEN_KEY, {})
  if (!raw || typeof raw !== 'object') return {}
  const next: LastSeenMap = {}
  for (const [id, at] of Object.entries(raw)) {
    const time = finiteTime(at)
    if (id && time !== null) next[id] = time
  }
  return next
}

export function subscribeTradeLastSeen(listener: () => void): () => void {
  lastSeenListeners.add(listener)
  return () => void lastSeenListeners.delete(listener)
}

function notifyLastSeen(): void {
  lastSeenTick += 1
  for (const listener of lastSeenListeners) listener()
}

export function tradeLastSeenTick(): number {
  return lastSeenTick
}

/** Remember that the user opened this trade. Unseen updates clear; action items stay counted. */
export function markTradeSeen(tradeId: string, activityAt: number, now = wallNow()): void {
  if (!tradeId) return
  const seenAt = Math.max(finiteTime(activityAt) ?? 0, finiteTime(now) ?? 0)
  if (seenAt <= 0) return
  const current = readTradeLastSeen()
  if ((current[tradeId] ?? 0) >= seenAt) return
  saveJson(TRADE_LAST_SEEN_KEY, { ...current, [tradeId]: seenAt })
  notifyLastSeen()
}

export function tradesNeedYouLabel(count: number): string | undefined {
  return count > 0 ? `Trades, ${count} need you` : undefined
}

function proposalTopUp(proposal: Proposal): number | undefined {
  if (proposal.action.kind !== 'amend') return undefined
  const topUp = (proposal.action as { topUp?: unknown }).topUp
  return typeof topUp === 'number' && Number.isFinite(topUp) && topUp > 0 ? topUp : undefined
}

function autoSignedProposal(summary: TradeSummary, proposal: Proposal, now: number, live?: LiveLimits): boolean {
  const { trade, record } = summary
  if (proposal.action.kind === 'settle') {
    return maySignWithoutAsking({
      trade,
      proposal,
      role: record.role,
      live: live ?? { now, fundsExpireAt: Number.MAX_SAFE_INTEGER },
      ...(record.deadlineLimit ? { deadlineLimit: record.deadlineLimit } : {}),
    })
  }
  if (!live) return false
  return maySignWithoutAsking({
    trade,
    proposal,
    role: record.role,
    live,
    ...(record.deadlineLimit ? { deadlineLimit: record.deadlineLimit } : {}),
  })
}

function v03Messages(summary: TradeSummary): TradeMessage[] {
  const sent: TradeMessage[] = []
  for (const item of summary.record.sent ?? []) {
    try {
      const message = messageOf(item)
      if (message) sent.push(message)
    } catch {
      // A rumor this device cannot parse is not a re-offer step.
    }
  }
  return [...sent, ...(summary.record.received ?? [])]
}

function pendingReoffer(summary: TradeSummary): { ask: boolean; agreed: boolean } {
  const messages = v03Messages(summary)
  const asks = messages.filter((item) => item.type === REOFFER_ASK).sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))
  const ask = asks.at(-1)
  if (!ask) return { ask: false, agreed: false }
  const answer = messages.find((item) => item.re === ask.id && (item.type === REOFFER_AGREE || item.type === REOFFER_DECLINE))
  if (!answer) return { ask: true, agreed: false }
  return { ask: false, agreed: answer.type === REOFFER_AGREE }
}

function v03DeadlineSoon(summary: TradeSummary, now: number): boolean {
  const { trade } = summary
  if (trade.state === 'offered') return trade.offer.expires - now <= DEADLINE_SOON_SEC
  if (trade.state === 'locked' && trade.agreement) {
    return trade.profile.deadline(trade.agreement) - now <= DEADLINE_SOON_SEC
  }
  if (trade.state === 'accepted' && trade.agreement) {
    return trade.profile.lastLockTime(trade.agreement) - now <= DEADLINE_SOON_SEC
  }
  return false
}

function v03ProposalNeedsUser(summary: TradeSummary, now: number, live?: LiveLimits): boolean {
  const role = summary.record.role
  for (const proposal of summary.trade.proposals ?? []) {
    if (proposal.rejected) continue
    const topUp = proposalTopUp(proposal)
    if (topUp && role === 'buyer' && (proposal.approved || proposal.from === 'buyer') && summary.trade.state === 'locked') {
      return true
    }
    if (proposal.approved) continue
    if (proposal.from === role) continue
    if (autoSignedProposal(summary, proposal, now, live)) continue
    return true
  }
  return false
}

function v03LockOrStepNeedsUser(summary: TradeSummary): boolean {
  const { trade, record } = summary
  if (trade.state !== 'accepted') return false
  if (trade.conflict || record.restored) return false
  if (record.lockApproved === false) return record.role === 'buyer'
  return true
}

function v03DeliveryNeedsUser(summary: TradeSummary, now: number, live?: LiveLimits): boolean {
  if (summary.trade.state !== 'locked') return false
  const visible = (summary.trade.proposals ?? []).filter((proposal) => !autoSignedProposal(summary, proposal, now, live))
  const trade: Trade = { ...summary.trade, proposals: visible }
  const stage = viewerCopy(summary.record.role, viewerStateOf({ record: summary.record, trade })).stage
  return stage.turn === 'you'
}

/** True when this active v0.3 trade still needs a tap, a step, or a look at a close deadline. */
export function v03TradeNeedsAction(summary: TradeSummary, now = wallNow(), live?: LiveLimits): boolean {
  if (isV03TradeCompleted(summary)) return false
  if (v03DeadlineSoon(summary, now)) return true
  if (v03ProposalNeedsUser(summary, now, live)) return true
  const reoffer = pendingReoffer(summary)
  if (reoffer.ask && summary.record.role === 'buyer') return true
  if (reoffer.agreed && summary.trade.state === 'locked' && summary.record.role === 'buyer') return true
  if (summary.trade.state === 'offered' && summary.record.role === 'seller') return true
  if (summary.trade.state === 'accepted' && summary.record.lockApproved === false && summary.record.role === 'buyer') return true
  if (v03LockOrStepNeedsUser(summary)) return true
  if (v03DeliveryNeedsUser(summary, now, live)) return true
  if (summary.record.place?.kind === 'unknown') return true
  return false
}

function v02DeadlineSoon(item: StoredTrade, now: number): boolean {
  const timer = readTradeTimer(item.trade, now)
  if (timer?.runningLow) return true
  const schedule = readTradeSchedule(item.trade, now)
  return schedule?.status === 'soon' || schedule?.status === 'late'
}

/** True when this active v0.2 trade is waiting on this user or a close deadline. */
export function v02TradeNeedsAction(item: StoredTrade, role: Role, now = wallNow()): boolean {
  if (isTradeFinished(item.trade)) return false
  if (waitingOnRole(item.trade, role) === null) return true
  return v02DeadlineSoon(item, now)
}

function isUnseen(tradeId: string, activityAt: number, lastSeen: LastSeenMap): boolean {
  return activityAt > (lastSeen[tradeId] ?? 0)
}

export function v03TradeNeedsYou(
  summary: TradeSummary,
  lastSeen: LastSeenMap = readTradeLastSeen(),
  now = wallNow(),
  live?: LiveLimits,
): boolean {
  if (isV03TradeCompleted(summary)) return false
  if (v03TradeNeedsAction(summary, now, live)) return true
  return isUnseen(summary.record.id, v03TradeActivityAt(summary), lastSeen)
}

export function v02TradeNeedsYou(
  item: StoredTrade,
  role: Role,
  lastSeen: LastSeenMap = readTradeLastSeen(),
  now = wallNow(),
): boolean {
  if (isTradeFinished(item.trade)) return false
  if (v02TradeNeedsAction(item, role, now)) return true
  return isUnseen(item.id, v02TradeActivityAt(item), lastSeen)
}

export function countTradesNeedYou(input: {
  v02?: StoredTrade[]
  v03?: TradeSummary[]
  session?: Session | null
  lastSeen?: LastSeenMap
  now?: number
}): number {
  const now = input.now ?? wallNow()
  const lastSeen = input.lastSeen ?? readTradeLastSeen()
  let count = 0
  for (const item of input.v02 ?? []) {
    if (!shouldPersistLiveTrade(item)) continue
    const role = roleForStoredTrade(item, input.session ?? null)
    if (v02TradeNeedsYou(item, role, lastSeen, now)) count += 1
  }
  for (const summary of input.v03 ?? []) {
    if (v03TradeNeedsYou(summary, lastSeen, now)) count += 1
  }
  return count
}

type BadgeNavigator = Navigator & {
  setAppBadge?: (count?: number) => Promise<void>
  clearAppBadge?: () => Promise<void>
}

/** Home-screen badge where the browser supports it. Missing APIs are ignored. */
export function syncAppBadge(count: number): void {
  if (typeof navigator === 'undefined') return
  const nav = navigator as BadgeNavigator
  try {
    if (count > 0 && typeof nav.setAppBadge === 'function') {
      void nav.setAppBadge(count).catch(() => {})
      return
    }
    if (count <= 0 && typeof nav.clearAppBadge === 'function') {
      void nav.clearAppBadge().catch(() => {})
    }
  } catch {
    // Some browsers expose the API and still throw.
  }
}
