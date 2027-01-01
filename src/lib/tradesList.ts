import { lastTradeActivityAt } from './tradeLedger'
import { loadJson, saveJson } from './storage'
import type { TradeSummary } from '../state/v03/desk'
import type { StoredTrade } from '../types'

/** Known v0.3 terminal states. Anything else stays active. */
const V03_FINISHED_STATES = new Set(['settled', 'expired', 'ended'])

export const V03_COMPLETED_OPEN_KEY = 'v03CompletedTradesOpen'
export const V02_COMPLETED_OPEN_KEY = 'v02CompletedTradesOpen'

function finiteTime(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

function latestTime(values: Array<number | null | undefined>): number {
  const times = values.map(finiteTime).filter((value): value is number => value !== null)
  return times.length ? Math.max(...times) : 0
}

/**
 * A v0.3 trade is completed only when the derived protocol state is a known
 * finished state. `record.closed` is not enough: settled trades may still have
 * `closed: false`, and `closed: true` with a live state is ambiguous.
 */
export function isV03TradeCompleted(summary: Pick<TradeSummary, 'trade' | 'record'>): boolean {
  const state = summary.trade?.state
  return typeof state === 'string' && V03_FINISHED_STATES.has(state)
}

/** Latest sent or received message time, falling back to offer/creation time. */
export function v03TradeActivityAt(summary: Pick<TradeSummary, 'trade' | 'record'>): number {
  const sent = summary.record?.sent ?? []
  const received = summary.record?.received ?? []
  return latestTime([
    ...sent.map((item) => item.sentAt),
    ...sent.map((item) => item.rumor?.created_at),
    ...received.map((item) => item.createdAt),
    summary.record?.offeredAt,
    summary.record?.offerRumor?.created_at,
  ])
}

/** Latest v0.2 message or handshake time, falling back to stored update time. */
export function v02TradeActivityAt(item: StoredTrade): number {
  return latestTime([
    lastTradeActivityAt(item.trade),
    item.updatedAt,
    ...(item.events ?? []).map((event) => event.createdAt),
    ...(item.trade.handshake ?? []).map((event) => event.createdAt),
    ...(item.trade.chat ?? []).map((message) => message.createdAt),
  ])
}

export function newestFirst<T>(items: T[], timeOf: (item: T) => number): T[] {
  return [...items].sort((a, b) => timeOf(b) - timeOf(a))
}

export function readCompletedTradesOpen(key: string): boolean {
  return loadJson<boolean>(key, false) === true
}

export function saveCompletedTradesOpen(key: string, open: boolean): void {
  saveJson(key, open === true)
}
