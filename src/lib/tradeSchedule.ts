import { isBtcListing } from './btcOffers'
import { listingFulfillment } from './listingLocation'
import { agreedHandoffMode, isTradeFinished } from './tradeGuide'
import { liveNow, wallNow } from './timers'
import type { Listing, Role, TradeState } from '../types'

const HOUR = 60 * 60
const DAY = 24 * HOUR

type HandoffKind = 'ship' | 'meetup' | 'digital'

/** Target time for each step. These guide people. Only the escrow deadline moves sats. */
export const STEP_TARGET_SEC: Record<HandoffKind, { deliver: number; arrive: number; check: number }> = {
  ship: { deliver: 2 * DAY, arrive: 5 * DAY, check: 2 * DAY },
  meetup: { deliver: 3 * DAY, arrive: 0, check: DAY },
  digital: { deliver: DAY, arrive: 0, check: 2 * DAY },
}
/** Older listings give less time than the steps need, so those trades keep the single countdown. */
export const MIN_SCHEDULE_WINDOW_SEC = 10 * DAY
/** Every step ends before the final deadline, which leaves time to agree on a refund. */
export const FINAL_BUFFER_SEC = 2 * DAY
export const STEP_SOON_SEC = 12 * HOUR

export interface TradeSchedule {
  step: 'deliver' | 'arrive' | 'check'
  kind: HandoffKind
  /** The person this step waits on. */
  owner: Role
  title: string
  dueAt: number
  remaining: number
  status: 'on-track' | 'soon' | 'late'
  finalDeadline: number
}

function handoffKind(trade: TradeState): HandoffKind {
  return listingFulfillment(trade.listing) === 'digital' ? 'digital' : agreedHandoffMode(trade)
}

/** The first event counts. A repeated shipping note does not restart the clock. */
function firstEventAt(trade: TradeState, type: string): number | null {
  return (trade.handshake ?? []).find((item) => item.type === type)?.createdAt ?? null
}

export function usesStepSchedule(listing: Pick<Listing, 'timeoutSec' | 'market' | 'category' | 'event'>): boolean {
  return !isBtcListing(listing) && listing.timeoutSec >= MIN_SCHEDULE_WINDOW_SEC
}

export function readTradeSchedule(trade: TradeState, now = wallNow()): TradeSchedule | null {
  if (isTradeFinished(trade) || !trade.timeoutAt || !usesStepSchedule(trade.listing)) return null
  if (trade.stage !== 'locked' && trade.stage !== 'handoff' && trade.stage !== 'rolled') return null
  const lockedAt = firstEventAt(trade, 'trade.fund_finalize')
  if (!lockedAt) return null
  const kind = handoffKind(trade)
  const target = STEP_TARGET_SEC[kind]
  const shippedAt = trade.shipped ? firstEventAt(trade, 'trade.fulfill') : null
  const receivedAt = shippedAt ? trade.receivedAt ?? null : null
  const step = !shippedAt ? 'deliver' : kind === 'ship' && !receivedAt ? 'arrive' : 'check'
  const goal = !shippedAt
    ? lockedAt + target.deliver
    : step === 'arrive'
      ? shippedAt + target.arrive
      : (receivedAt ?? shippedAt) + target.check
  const dueAt = Math.min(goal, trade.timeoutAt - FINAL_BUFFER_SEC)
  const remaining = dueAt - liveNow(trade, now)
  const title = {
    deliver: { ship: 'Seller ships the item', meetup: 'Meet and hand over the item', digital: 'Seller delivers the item' }[kind],
    arrive: 'The item is on its way',
    check: 'Buyer checks the item and pays',
  }[step]
  return {
    step,
    kind,
    owner: step === 'deliver' ? 'seller' : 'buyer',
    title,
    dueAt,
    remaining,
    status: remaining <= 0 ? 'late' : remaining <= STEP_SOON_SEC ? 'soon' : 'on-track',
    finalDeadline: trade.timeoutAt,
  }
}

export function formatStepTime(seconds: number): string {
  const total = Math.max(0, Math.floor(Math.abs(seconds)))
  const days = Math.floor(total / DAY)
  const hours = Math.floor((total % DAY) / HOUR)
  if (days) return `${days}d ${hours}h`
  if (hours) return `${hours}h`
  return `${Math.max(1, Math.floor(total / 60))} min`
}

/** Always show the date. "Sat 9:57 PM" is not clear when the deadline is two weeks away. */
export function formatDeadlineDate(unixSec: number): string {
  return new Date(unixSec * 1000).toLocaleString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

export function scheduleLabel(schedule: TradeSchedule): string {
  return schedule.status === 'late'
    ? `${formatStepTime(schedule.remaining)} late`
    : `${formatStepTime(schedule.remaining)} left`
}

export function scheduleAdvice(schedule: TradeSchedule, role: Role): string {
  const mine = schedule.owner === role
  if (schedule.status === 'late') {
    return mine
      ? 'This step is late. Finish it now, or tell the other person in chat when you will.'
      : 'This step is late. Ask for an update in chat. If you both agree to stop, open Something is wrong to ask for a full refund.'
  }
  if (schedule.step === 'deliver') {
    if (schedule.kind === 'meetup') return 'Agree on a public place and a time in chat.'
    return mine ? 'Mark it as sent when it is on its way. That starts the time for the next step.' : 'The seller ships it by this date.'
  }
  if (schedule.step === 'arrive') {
    return mine ? 'Tap It arrived when you have it. You then get 2 days to check it.' : 'The buyer gets 2 days to check the item after it arrives.'
  }
  return mine
    ? 'Check the item, then pay the seller.'
    : 'The buyer pays you after they check the item.'
}

export type StepAlert = 'step-soon' | 'step-late'

/** Remind the person who must act. Tell both people when a step is late. */
export function dueStepAlert(schedule: TradeSchedule, role: Role): StepAlert | null {
  if (schedule.status === 'late') return 'step-late'
  return schedule.status === 'soon' && schedule.owner === role ? 'step-soon' : null
}
