import type { Event as NostrEvent, Filter } from 'nostr-tools'
import { GIFT_WRAP_KIND } from '../protocol/constants'
import { listingTradePubkey, type TradeEnvelope } from '../protocol/tradeEnvelope'
import { fetchBfireIdentity } from './identity'
import { activeRelays } from './relayList'
import {
  describeWrapPublish,
  publishWraps,
  queryEvents,
  subscribeEvents,
  type PublishResult,
  type RelayClient,
} from './relays'
import { unwrapSettlementPayload, unwrapTradePayload, wrapSettlementPayload, wrapTradePayload } from './messages'
import { isSettlementWrapPayload, type SettlementWrapPayload } from '../ark/settlement'
import { peerTradeKey, pendingResend } from '../protocol/tradeRuntime'
import { isTradeControlType } from '../protocol/tradeSyncPolicy'
import { publishedWrapsFor, rememberPublishedWraps } from '../protocol/tradeOutbox'
import { noteWrapRelayOk, relaysMissingWrapOk, wrapRelayOkCount } from './wrapRelayAcks'
import type { PublishRelayObserver } from '../lib/relayAction'
import type { Listing, Session, StoredTrade } from '../types'
import { diagLog } from '../lib/diagLog'

export interface TradeSyncPublishResult {
  wraps: NostrEvent[]
  results: PublishResult[]
  live: boolean
  message: string
}

export interface IncomingTradeWrap {
  wrap: NostrEvent
  payload: TradeEnvelope
  rumorPubkey: string
  rumorId: string
  createdAt: number
}

export interface SkippedTradeWrap {
  skipped: true
  reason: string
  nip44?: boolean
  retryable?: boolean
}

export type TradeWrapReadResult = IncomingTradeWrap | SkippedTradeWrap

export function shouldRememberTradeWrap(read: TradeWrapReadResult): boolean {
  if (!('skipped' in read)) return true
  return read.retryable !== true
}

export const TRADE_WRAP_HISTORY_LIMIT = 500
export const TRADE_WRAP_CATCH_UP_MS = 8_000
/** Per-page catch-up timeout so one slow relay cannot stall the rest of the walk. */
export const TRADE_WRAP_PAGE_TIMEOUT_MS = 4_000
/** NIP-17 backdates gift wraps by up to 2 days; keep a day of safety margin. */
export const TRADE_WRAP_CATCH_UP_WINDOW_SEC = 3 * 24 * 60 * 60
/** Cold boot with no local trades walks further back, still bounded by the page cap. */
export const TRADE_WRAP_COLD_BOOT_WINDOW_SEC = 14 * 24 * 60 * 60
export const TRADE_WRAP_MAX_PAGES = 10
/** Persist enough wrap IDs to cover a full catch-up window without re-decrypting on every pageshow. */
export const SEEN_TRADE_WRAP_LIMIT = 8_000
/** Coalesce seen-wrap localStorage writes so catch-up does not rewrite ~8,000 IDs per wrap. */
export const SEEN_TRADE_WRAP_FLUSH_MS = 500
/** Cap held trade events that arrive before their offer. */
export const EARLY_TRADE_EVENT_LIMIT = 200

export interface CatchUpWrapOrder {
  wrap: NostrEvent
  tradeId: string
  seq: number
}

export function sortCatchUpWraps<T extends CatchUpWrapOrder>(items: T[]): T[] {
  return [...items].sort(
    (left, right) =>
      left.tradeId.localeCompare(right.tradeId) ||
      left.seq - right.seq ||
      left.wrap.created_at - right.wrap.created_at ||
      left.wrap.id.localeCompare(right.wrap.id),
  )
}

export function tradeWrapFilter(tradePubkey: string, until?: number): Filter {
  // Gift-wrap timestamps are randomized, so catch-up always re-reads recent history
  // for this trade key rather than filtering by trade start time.
  const filter: Filter = { kinds: [GIFT_WRAP_KIND], '#p': [tradePubkey], limit: TRADE_WRAP_HISTORY_LIMIT }
  if (until != null) filter.until = until
  return filter
}

export function trimSeenTradeWrapIds(ids: Iterable<string>, limit = SEEN_TRADE_WRAP_LIMIT): string[] {
  const unique: string[] = []
  const seen = new Set<string>()
  for (const id of ids) {
    if (!id || seen.has(id)) continue
    seen.add(id)
    unique.push(id)
  }
  return unique.length > limit ? unique.slice(-limit) : unique
}

export function rememberSeenTradeWrapId(
  ids: Iterable<string>,
  id: string,
  limit = SEEN_TRADE_WRAP_LIMIT,
): string[] {
  const next: string[] = []
  const seen = new Set<string>()
  for (const item of ids) {
    if (!item || item === id || seen.has(item)) continue
    seen.add(item)
    next.push(item)
  }
  if (id) next.push(id)
  return next.length > limit ? next.slice(-limit) : next
}

export function oldestCreatedAt(events: Array<{ created_at: number }>): number | null {
  if (!events.length) return null
  let oldest = events[0]!.created_at
  for (const event of events) {
    if (event.created_at < oldest) oldest = event.created_at
  }
  return oldest
}

/** Step `until` backward without looping when a relay repeats the same timestamps. */
export function nextTradeWrapUntil(
  page: Array<{ created_at: number }>,
  previousUntil?: number,
): number | null {
  const oldest = oldestCreatedAt(page)
  if (oldest == null) return null
  const nextUntil = oldest - 1
  if (previousUntil != null && nextUntil >= previousUntil) return null
  return nextUntil
}

export function tradeWrapCatchUpWindowSec(deep = false): number {
  return deep ? TRADE_WRAP_COLD_BOOT_WINDOW_SEC : TRADE_WRAP_CATCH_UP_WINDOW_SEC
}

export function sessionTradePubkey(session: Session): string {
  if (!session.tradePubkey) throw new Error('Unlock the BFire vault before syncing trades.')
  return session.tradePubkey
}

export async function resolveCounterpartyTradePubkey(options: {
  listing: Listing
  counterpartyMainPubkey: string
  knownTradePubkey?: string
  relays: string[]
  client?: RelayClient
}): Promise<string> {
  if (options.knownTradePubkey && /^[0-9a-f]{64}$/i.test(options.knownTradePubkey)) {
    return options.knownTradePubkey.toLowerCase()
  }
  const fromListing = listingTradePubkey(options.listing)
  if (fromListing) return fromListing
  const identity = await fetchBfireIdentity(options.counterpartyMainPubkey, options.relays, options.client)
  if (identity?.tradePubkey) return identity.tradePubkey
  throw new Error('Could not find the other person’s BFire trade key.')
}

export async function publishTradeEnvelope(
  session: Session,
  envelope: TradeEnvelope,
  recipients: string[],
  relays: string[],
  client?: RelayClient,
  createdAt?: number,
): Promise<TradeSyncPublishResult> {
  const unique = [...new Set(recipients.filter(Boolean))]
  const wraps: NostrEvent[] = []
  for (const recipient of unique) {
    wraps.push(await wrapTradePayload(session, recipient, envelope, createdAt))
  }
  const targets = activeRelays(relays)
  const results = client ? await publishWraps(wraps, targets, client) : await publishWraps(wraps, targets)
  const described = describeWrapPublish(results, targets.length)
  diagLog('trade', 'publish', {
    tradeId: envelope.tradeId,
    type: envelope.type,
    recipients: unique.length,
    ok: new Set(results.flatMap((result) => result.ok)).size,
  })
  return { wraps, results, ...described }
}

export async function publishLiveTrade(
  stored: StoredTrade,
  session: Session,
  relays: string[],
  options?: {
    created?: boolean
    client?: RelayClient
    envelope?: TradeEnvelope
    wraps?: NostrEvent[]
    observer?: PublishRelayObserver
  },
): Promise<TradeSyncPublishResult> {
  if (stored.demo || stored.trade.sandbox) {
    return { wraps: [], results: [], live: true, message: '' }
  }
  const selfTrade = sessionTradePubkey(session)
  const envelopes = options?.envelope
    ? [options.envelope]
    : pendingResend(stored, selfTrade)
        .filter((event) => !isTradeControlType(event.envelope.type))
        .map((event) => event.envelope)
  if (!envelopes.length) return { wraps: [], results: [], live: true, message: '' }
  // Resolve the peer trade key without ever aliasing it to this device's own key, so a seller
  // resync sent before the buyer's offer is applied still reaches the buyer.
  const counterparty = peerTradeKey(stored, stored.userRole === 'buyer' ? 'buyer' : 'seller')
  const recipients = [...new Set([counterparty, selfTrade].filter((value): value is string => Boolean(value)))]
  let last: TradeSyncPublishResult = { wraps: [], results: [], live: true, message: '' }
  const published: NostrEvent[] = []
  for (const envelope of envelopes) {
    const matched = (stored.events ?? []).find(
      (event) =>
        event.envelope.type === envelope.type &&
        event.envelope.seq === envelope.seq &&
        event.envelope.lamport === envelope.lamport,
    )
    const existing = options?.wraps?.length
      ? options.wraps
      : matched?.rumorId
        ? publishedWrapsFor(matched.rumorId)
        : []
    const wraps = existing.length
      ? existing
      : await createTradeWraps(session, envelope, recipients, matched?.createdAt)
    if (!existing.length && matched?.rumorId) rememberPublishedWraps(matched.rumorId, wraps)
    last = await publishPreparedWraps(wraps, relays, options?.client, options?.observer)
    published.push(...wraps)
  }
  return { ...last, wraps: published }
}

async function createTradeWraps(
  session: Session,
  envelope: TradeEnvelope,
  recipients: string[],
  createdAt?: number,
): Promise<NostrEvent[]> {
  const wraps: NostrEvent[] = []
  for (const recipient of recipients) {
    wraps.push(await wrapTradePayload(session, recipient, envelope, createdAt))
  }
  return wraps
}

/** Publish already-signed wraps, skipping relays that OK'd that event id this session. */
export async function publishPreparedWraps(
  wraps: NostrEvent[],
  relays: string[],
  client?: RelayClient,
  observer?: PublishRelayObserver,
): Promise<TradeSyncPublishResult> {
  const targets = activeRelays(relays)
  const results: PublishResult[] = []
  for (const wrap of wraps) {
    const missing = relaysMissingWrapOk(wrap.id, targets)
    if (!missing.length) continue
    const [result] = client
      ? await publishWraps([wrap], missing, client, observer)
      : await publishWraps([wrap], missing, undefined, observer)
    if (result) {
      noteWrapRelayOk(wrap.id, result.ok)
      results.push(result)
    }
  }
  const okCount = wraps.reduce((sum, wrap) => sum + wrapRelayOkCount(wrap.id), 0)
  const described = describeWrapPublish(results, targets.length)
  if (!results.length) {
    return {
      wraps,
      results,
      live: okCount > 0,
      message: '',
    }
  }
  return { wraps, results, ...described }
}

export async function publishSettlementWrap(
  session: Session,
  stored: StoredTrade,
  payload: SettlementWrapPayload,
  relays: string[],
  client?: RelayClient,
): Promise<TradeSyncPublishResult> {
  const selfTrade = sessionTradePubkey(session)
  // Resolve the peer trade key without ever aliasing it to this device's own key, so a seller
  // resync sent before the buyer's offer is applied still reaches the buyer.
  const counterparty = peerTradeKey(stored, stored.userRole === 'buyer' ? 'buyer' : 'seller')
  const recipients = [...new Set([counterparty, selfTrade].filter((value): value is string => Boolean(value)))]
  const wraps: NostrEvent[] = []
  for (const recipient of recipients) {
    wraps.push(await wrapSettlementPayload(session, recipient, payload))
  }
  const targets = activeRelays(relays)
  const results = client ? await publishWraps(wraps, targets, client) : await publishWraps(wraps, targets)
  return { wraps, results, ...describeWrapPublish(results, targets.length) }
}

export async function readSettlementWrap(
  session: Session,
  wrap: NostrEvent,
): Promise<{ wrap: NostrEvent; payload: SettlementWrapPayload; rumorPubkey: string; rumorId: string } | null> {
  try {
    const unwrapped = await unwrapSettlementPayload(session, wrap)
    if (!isSettlementWrapPayload(unwrapped.payload)) return null
    return {
      wrap,
      payload: unwrapped.payload,
      rumorPubkey: unwrapped.rumor.pubkey,
      rumorId: unwrapped.rumor.id,
    }
  } catch {
    return null
  }
}

export async function orderCatchUpWraps(
  session: Session,
  wraps: NostrEvent[],
  reads?: Map<string, TradeWrapReadResult>,
): Promise<NostrEvent[]> {
  const decoded: CatchUpWrapOrder[] = []
  for (const wrap of wraps) {
    const settlement = await readSettlementWrap(session, wrap)
    if (settlement) {
      decoded.push({ wrap, tradeId: settlement.payload.tradeId, seq: Number.MAX_SAFE_INTEGER })
      continue
    }
    const read = await readTradeWrap(session, wrap)
    reads?.set(wrap.id, read)
    if ('skipped' in read) {
      decoded.push({ wrap, tradeId: '', seq: 0 })
      continue
    }
    decoded.push({ wrap, tradeId: read.payload.tradeId, seq: read.payload.seq })
  }
  return sortCatchUpWraps(decoded).map((item) => item.wrap)
}

export async function readTradeWrap(session: Session, wrap: NostrEvent): Promise<TradeWrapReadResult> {
  try {
    const unwrapped = await unwrapTradePayload(session, wrap)
    diagLog('trade', 'unwrap', {
      tradeId: unwrapped.payload.tradeId,
      type: unwrapped.payload.type,
      rumorPubkey: unwrapped.rumor.pubkey.slice(0, 8),
    })
    return {
      wrap,
      payload: unwrapped.payload,
      rumorPubkey: unwrapped.rumor.pubkey,
      rumorId: unwrapped.rumor.id,
      createdAt: unwrapped.rumor.created_at,
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Could not read this trade message.'
    diagLog('trade', 'unwrap-rejected', { error: reason, wrapId: wrap.id.slice(0, 8) }, 'warn')
    return { skipped: true, reason, retryable: false }
  }
}

async function queryTradeWrapPage(
  filter: Filter,
  timeoutMs: number,
  relay: string,
  client?: RelayClient,
): Promise<NostrEvent[]> {
  if (client) return queryEvents(filter, timeoutMs, [relay], client)
  return queryEvents(filter, timeoutMs, [relay])
}

export async function fetchTradeWrapsFromRelay(
  tradePubkey: string,
  relay: string,
  options: {
    timeoutMs?: number
    client?: RelayClient
    deep?: boolean
    nowSec?: number
    maxPages?: number
    pageSize?: number
  } = {},
): Promise<NostrEvent[]> {
  const timeoutMs = options.timeoutMs ?? TRADE_WRAP_PAGE_TIMEOUT_MS
  const pageSize = options.pageSize ?? TRADE_WRAP_HISTORY_LIMIT
  const maxPages = options.maxPages ?? TRADE_WRAP_MAX_PAGES
  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000)
  const cutoff = nowSec - tradeWrapCatchUpWindowSec(options.deep)
  const collected = new Map<string, NostrEvent>()
  let until: number | undefined

  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    const filter = tradeWrapFilter(tradePubkey, until)
    filter.limit = pageSize
    const page = await queryTradeWrapPage(filter, timeoutMs, relay, options.client)
    if (!page.length) break

    let added = 0
    for (const event of page) {
      if (!event?.id || collected.has(event.id)) continue
      collected.set(event.id, event)
      added += 1
    }
    // A repeated page means `until` stopped advancing, even if the relay ignored the filter.
    if (added === 0) break

    const oldest = oldestCreatedAt(page)
    if (oldest == null) break
    // Walk the full backdate window even when this page was only already-seen wraps.
    if (oldest < cutoff) break
    if (page.length < pageSize) break

    const stepped = nextTradeWrapUntil(page, until)
    if (stepped == null) break
    until = stepped
  }

  return [...collected.values()]
}

export async function fetchTradeWraps(
  session: Session,
  relays: string[],
  timeoutMs = TRADE_WRAP_PAGE_TIMEOUT_MS,
  client?: RelayClient,
  options: { deep?: boolean; nowSec?: number; maxPages?: number } = {},
): Promise<NostrEvent[]> {
  const tradePubkey = sessionTradePubkey(session)
  const targets = activeRelays(relays)
  const pages = await Promise.all(
    targets.map((relay) =>
      fetchTradeWrapsFromRelay(tradePubkey, relay, {
        timeoutMs,
        client,
        deep: options.deep,
        nowSec: options.nowSec,
        maxPages: options.maxPages,
      }),
    ),
  )
  const byId = new Map<string, NostrEvent>()
  for (const page of pages) {
    for (const event of page) {
      if (!event?.id || byId.has(event.id)) continue
      byId.set(event.id, event)
    }
  }
  diagLog('trade', 'catch-up', {
    relays: targets.length,
    wraps: byId.size,
    deep: Boolean(options.deep),
  })
  return [...byId.values()]
}

export function subscribeTradeWraps(
  session: Session,
  relays: string[],
  onWrap: (wrap: NostrEvent) => void,
): { close: () => void } {
  const targets = activeRelays(relays)
  diagLog('trade', 'subscribe', { kind: GIFT_WRAP_KIND, relays: targets.length })
  return subscribeEvents(tradeWrapFilter(sessionTradePubkey(session)), onWrap, targets)
}
