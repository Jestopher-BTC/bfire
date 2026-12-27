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

export function tradeWrapFilter(tradePubkey: string): Filter {
  // Gift-wrap timestamps are randomized, so catch-up always re-reads recent history
  // for this trade key rather than filtering by trade start time.
  return { kinds: [GIFT_WRAP_KIND], '#p': [tradePubkey], limit: TRADE_WRAP_HISTORY_LIMIT }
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
  options?: { created?: boolean; client?: RelayClient; envelope?: TradeEnvelope },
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
  for (const envelope of envelopes) {
    const createdAt = (stored.events ?? []).find(
      (event) =>
        event.envelope.type === envelope.type &&
        event.envelope.seq === envelope.seq &&
        event.envelope.lamport === envelope.lamport,
    )?.createdAt
    last = await publishTradeEnvelope(session, envelope, recipients, relays, options?.client, createdAt)
  }
  return last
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

export async function fetchTradeWraps(
  session: Session,
  relays: string[],
  timeoutMs = TRADE_WRAP_CATCH_UP_MS,
  client?: RelayClient,
): Promise<NostrEvent[]> {
  const filter = tradeWrapFilter(sessionTradePubkey(session))
  const targets = activeRelays(relays)
  if (client) return queryEvents(filter, timeoutMs, targets, client)
  return queryEvents(filter, timeoutMs, targets)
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
