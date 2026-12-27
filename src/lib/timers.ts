import { MAX_TRADE_TIMEOUT_SEC } from '../protocol/constants'
import { currentUserStep, isTradeFinished } from './tradeGuide'
import type { TradeState } from '../types'

export const BOARDING_WARN_SEC = 2 * 60
export const LOCKED_AMBER_SEC = 48 * 60 * 60
export const LOCKED_RED_SEC = 24 * 60 * 60
export const LOCKED_SOON_SEC = 6 * 60 * 60

export type TimerKind = 'offer' | 'boarding' | 'locked'
export type TimerUrgency = 'ok' | 'warn' | 'urgent' | 'expired'
export type AlertThreshold = 'step-soon' | 'step-late' | 'boarding-2m' | 'locked-48h' | 'locked-24h' | 'locked-6h'

export interface TradeTimer {
  kind: TimerKind
  deadline: number
  remaining: number
  label: string
  urgency: TimerUrgency
  runningLow: boolean
}

export function wallNow(): number {
  return Math.floor(Date.now() / 1000)
}

export function liveNow(trade: Pick<TradeState, 'clock' | 'clockAt'>, now = wallNow()): number {
  const anchor = trade.clockAt ?? trade.clock
  return trade.clock + Math.max(0, now - anchor)
}

export function tradeDeadline(trade: TradeState): { kind: TimerKind; deadline: number } | null {
  if (isTradeFinished(trade)) return null
  const step = currentUserStep(trade)
  if (step === 1 && trade.offerExpiresAt) return { kind: 'offer', deadline: trade.offerExpiresAt }
  if (step === 2 && (trade.lockDeadline || trade.flakeDeadline)) {
    return { kind: 'boarding', deadline: trade.lockDeadline ?? trade.flakeDeadline! }
  }
  if (step >= 3 && trade.timeoutAt) return { kind: 'locked', deadline: trade.timeoutAt }
  return null
}

export function remainingSeconds(trade: TradeState, now = wallNow()): number | null {
  const info = tradeDeadline(trade)
  if (!info) return null
  return info.deadline - liveNow(trade, now)
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

export function formatMmSs(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds))
  const minutes = Math.floor(safe / 60)
  const rest = safe % 60
  return `${pad2(minutes)}:${pad2(rest)}`
}

function formatRemainingClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds))
  if (safe < 3600) return formatMmSs(safe)
  if (safe < 86400) {
    const hours = Math.floor(safe / 3600)
    const minutes = Math.floor((safe % 3600) / 60)
    return `${hours}h ${minutes}m`
  }
  const days = Math.floor(safe / 86400)
  const hours = Math.floor((safe % 86400) / 3600)
  return `${days}d ${hours}h`
}

export function formatCountdownLabel(remaining: number, kind: TimerKind): string {
  const safe = Math.max(0, Math.floor(remaining))
  if (kind === 'offer') return `${formatCountdownLabel(safe, 'locked').replace(/ left$/, '')} left on this offer`
  if (kind === 'boarding') return `${formatRemainingClock(safe)} left to lock deposits`
  return `${formatRemainingClock(safe)} left`
}

export function timerUrgency(kind: TimerKind, remaining: number): TimerUrgency {
  if (remaining <= 0) return 'expired'
  if (kind === 'offer') return remaining < 60 * 60 ? 'warn' : 'ok'
  if (kind === 'boarding') return remaining < BOARDING_WARN_SEC ? 'warn' : 'ok'
  if (remaining < LOCKED_RED_SEC) return 'urgent'
  if (remaining < LOCKED_AMBER_SEC) return 'warn'
  return 'ok'
}

export function lockedWindowSec(trade: Pick<TradeState, 'listing'>): number {
  return Math.min(trade.listing.timeoutSec || LOCKED_AMBER_SEC, MAX_TRADE_TIMEOUT_SEC)
}

export function lockedBannerThreshold(windowSec: number): number {
  if (windowSec > LOCKED_AMBER_SEC) return LOCKED_AMBER_SEC
  if (windowSec > LOCKED_RED_SEC) return LOCKED_RED_SEC
  return LOCKED_SOON_SEC
}

export function isRunningLow(kind: TimerKind, remaining: number, windowSec = LOCKED_AMBER_SEC): boolean {
  if (remaining <= 0) return true
  if (kind === 'offer') return remaining < 60 * 60
  if (kind === 'boarding') return remaining < BOARDING_WARN_SEC
  return remaining < lockedBannerThreshold(windowSec)
}

export function readTradeTimer(trade: TradeState, now = wallNow()): TradeTimer | null {
  const info = tradeDeadline(trade)
  if (!info) return null
  const remaining = info.deadline - liveNow(trade, now)
  return {
    kind: info.kind,
    deadline: info.deadline,
    remaining,
    label: formatCountdownLabel(remaining, info.kind),
    urgency: timerUrgency(info.kind, remaining),
    runningLow: isRunningLow(info.kind, remaining, lockedWindowSec(trade)),
  }
}

export function dueAlertThresholds(timer: TradeTimer, windowSec = LOCKED_AMBER_SEC): AlertThreshold[] {
  if (timer.remaining <= 0) return []
  if (timer.kind === 'offer') return []
  if (timer.kind === 'boarding') {
    return timer.remaining < BOARDING_WARN_SEC ? ['boarding-2m'] : []
  }
  const due: AlertThreshold[] = []
  if (windowSec > LOCKED_AMBER_SEC && timer.remaining < LOCKED_AMBER_SEC) due.push('locked-48h')
  if (windowSec > LOCKED_RED_SEC && timer.remaining < LOCKED_RED_SEC) due.push('locked-24h')
  if (timer.remaining < LOCKED_SOON_SEC) due.push('locked-6h')
  return due
}

export function alertStorageKey(tradeId: string, threshold: AlertThreshold, deadline: number): string {
  return `${tradeId}:${threshold}:${deadline}`
}

export function jumpClockToRemaining(trade: TradeState, remaining: number): TradeState {
  const info = tradeDeadline(trade)
  if (!info) return trade
  const nextClock = info.deadline - Math.max(0, remaining)
  return { ...trade, clock: nextClock, clockAt: wallNow() }
}

export function boardingExpired(trade: TradeState, now = wallNow()): boolean {
  if (isTradeFinished(trade) || currentUserStep(trade) !== 2) return false
  if (trade.buyerBoarded && trade.sellerBoarded) return false
  const deadline = trade.lockDeadline ?? trade.flakeDeadline
  if (!deadline) return false
  return liveNow(trade, now) >= deadline
}

export function offerExpired(trade: TradeState, now = wallNow()): boolean {
  if (isTradeFinished(trade) || currentUserStep(trade) !== 1) return false
  if (trade.stage !== 'offered' && trade.stage !== 'idle') return false
  if (!trade.offerExpiresAt) return false
  return liveNow(trade, now) >= trade.offerExpiresAt
}
