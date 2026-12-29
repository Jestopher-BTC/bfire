import type { Event as NostrEvent } from 'nostr-tools'
import { loadJson, saveJson, STORAGE_KEYS } from '../lib/storage'

export type TradeDeliveryStatus = 'sending' | 'delivered' | 'failed'

export interface TradeDeliveryRecord {
  rumorId: string
  tradeId: string
  type: string
  seq: number
  status: TradeDeliveryStatus
  okCount: number
  relayCount: number
  updatedAt: number
  /** Signed gift wraps for this rumor. Republish reuses these exact events. */
  wraps?: NostrEvent[]
}

type OutboxMap = Record<string, TradeDeliveryRecord>

function readOutbox(): OutboxMap {
  const stored = loadJson<OutboxMap>(STORAGE_KEYS.tradeOutbox, {})
  return stored && typeof stored === 'object' ? stored : {}
}

function writeOutbox(next: OutboxMap): void {
  saveJson(STORAGE_KEYS.tradeOutbox, next)
}

export function deliveryLabel(record: TradeDeliveryRecord | null | undefined): string {
  if (!record || record.status === 'sending') return 'Sending…'
  if (record.status === 'delivered') {
    const n = record.okCount
    return `Delivered to ${n} relay${n === 1 ? '' : 's'}`
  }
  return 'Not delivered, retry'
}

export function markTradeDeliverySending(input: {
  rumorId: string
  tradeId: string
  type: string
  seq: number
}): TradeDeliveryRecord {
  const next = readOutbox()
  const previous = next[input.rumorId]
  const record: TradeDeliveryRecord = {
    rumorId: input.rumorId,
    tradeId: input.tradeId,
    type: input.type,
    seq: input.seq,
    status: 'sending',
    okCount: previous?.okCount ?? 0,
    relayCount: previous?.relayCount ?? 0,
    updatedAt: Date.now(),
    wraps: previous?.wraps,
  }
  next[input.rumorId] = record
  writeOutbox(next)
  return record
}

export function rememberPublishedWraps(rumorId: string, wraps: NostrEvent[]): NostrEvent[] {
  const next = readOutbox()
  const current = next[rumorId]
  if (!current) return wraps
  if (current.wraps?.length) return current.wraps
  const record: TradeDeliveryRecord = { ...current, wraps, updatedAt: Date.now() }
  next[rumorId] = record
  writeOutbox(next)
  return wraps
}

export function publishedWrapsFor(rumorId: string): NostrEvent[] {
  return readOutbox()[rumorId]?.wraps ?? []
}

export function markTradeDeliveryResult(
  rumorId: string,
  result: { okCount: number; relayCount: number },
): TradeDeliveryRecord | null {
  const next = readOutbox()
  const current = next[rumorId]
  if (!current) return null
  const record: TradeDeliveryRecord = {
    ...current,
    status: result.okCount > 0 ? 'delivered' : 'failed',
    okCount: result.okCount,
    relayCount: result.relayCount,
    updatedAt: Date.now(),
  }
  next[rumorId] = record
  writeOutbox(next)
  return record
}

export function tradeDeliveryFor(rumorId: string): TradeDeliveryRecord | null {
  return readOutbox()[rumorId] ?? null
}

export function latestTradeDelivery(tradeId: string): TradeDeliveryRecord | null {
  const records = Object.values(readOutbox()).filter((item) => item.tradeId === tradeId)
  records.sort((a, b) => b.updatedAt - a.updatedAt || b.seq - a.seq)
  return records[0] ?? null
}

export function tradeDeliveriesFor(tradeId: string): TradeDeliveryRecord[] {
  return Object.values(readOutbox())
    .filter((item) => item.tradeId === tradeId)
    .sort((a, b) => a.seq - b.seq || a.updatedAt - b.updatedAt)
}

export function undeliveredTradeIds(): string[] {
  return [
    ...new Set(
      Object.values(readOutbox())
        .filter((item) => item.status !== 'delivered')
        .map((item) => item.tradeId),
    ),
  ]
}

export function tradeNeedsDeliveryRetry(tradeId: string): boolean {
  return Object.values(readOutbox()).some((item) => item.tradeId === tradeId && item.status !== 'delivered')
}
