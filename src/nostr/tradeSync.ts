import type { Event as NostrEvent, Filter } from 'nostr-tools'
import { GIFT_WRAP_KIND } from '../protocol/constants'
import {
  buildTradeSyncPayload,
  mergeTradeSync,
  tradeSyncTypeFor,
  type TradeSyncPayload,
} from '../protocol/tradeSync'
import { activeRelays } from './relayList'
import {
  describeWrapPublish,
  publishWraps,
  queryEvents,
  subscribeEvents,
  type PublishResult,
  type RelayClient,
} from './relays'
import {
  isNip46DecryptTimeout,
  isRetryableNip44DecryptError,
  Nip44UnavailableError,
} from './auth'
import { unwrapTradePayload, wrapTradePayload } from './messages'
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
  payload: TradeSyncPayload
  rumorPubkey: string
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

function tradeWrapFilter(pubkey: string): Filter {
  return { kinds: [GIFT_WRAP_KIND], '#p': [pubkey], limit: 200 }
}

export async function publishLiveTrade(
  stored: StoredTrade,
  session: Session,
  relays: string[],
  options?: { created?: boolean; client?: RelayClient },
): Promise<TradeSyncPublishResult> {
  if (stored.demo || stored.trade.sandbox) {
    return { wraps: [], results: [], live: true, message: '' }
  }
  const type = tradeSyncTypeFor(stored.trade, Boolean(options?.created))
  const payload = buildTradeSyncPayload(stored, type, stored.updatedAt ?? Math.floor(Date.now() / 1000))
  const counterparty = session.pubkey === stored.actors.buyerPubkey ? stored.actors.sellerPubkey : stored.actors.buyerPubkey
  const recipients = [...new Set([counterparty, session.pubkey].filter(Boolean))]
  const wraps: NostrEvent[] = []
  for (const recipient of recipients) {
    wraps.push(await wrapTradePayload(session, recipient, payload))
  }
  const targets = activeRelays(relays)
  const results = options?.client
    ? await publishWraps(wraps, targets, options.client)
    : await publishWraps(wraps, targets)
  const described = describeWrapPublish(results, targets.length)
  const ok = new Set(results.flatMap((result) => result.ok)).size
  const failed = new Set(results.flatMap((result) => result.failed)).size
  diagLog(
    'trade',
    'publish',
    {
      tradeId: stored.id,
      listingD: stored.trade.listing.d,
      counterparty: counterparty.slice(0, 8),
      ok,
      failed,
    },
    described.live ? 'info' : 'warn',
  )
  return { wraps, results, ...described }
}

export async function readTradeWrap(session: Session, wrap: NostrEvent): Promise<TradeWrapReadResult> {
  try {
    const unwrapped = await unwrapTradePayload(session, wrap)
    diagLog('trade', 'unwrap', {
      tradeId: unwrapped.payload.tradeId,
      listingD: unwrapped.payload.listingD,
      rumorPubkey: unwrapped.rumor.pubkey.slice(0, 8),
    })
    return { wrap, payload: unwrapped.payload, rumorPubkey: unwrapped.rumor.pubkey }
  } catch (error) {
    if (error instanceof Nip44UnavailableError) {
      diagLog('trade', 'decrypt-unavailable', { error: error.message }, 'warn')
      return { skipped: true, reason: error.message, nip44: true, retryable: false }
    }
    const reason = error instanceof Error ? error.message : 'Could not read this trade message.'
    const timeout = isNip46DecryptTimeout(error)
    const retryable = timeout || isRetryableNip44DecryptError(error)
    diagLog(
      'trade',
      timeout ? 'decrypt-timeout' : 'unwrap-rejected',
      { error: reason, retryable, wrapId: wrap.id.slice(0, 8) },
      'warn',
    )
    return { skipped: true, reason, retryable }
  }
}

export async function fetchTradeWraps(
  session: Session,
  relays: string[],
  timeoutMs = 4000,
  client?: RelayClient,
): Promise<NostrEvent[]> {
  const filter = tradeWrapFilter(session.pubkey)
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
  return subscribeEvents(tradeWrapFilter(session.pubkey), onWrap, targets)
}

export function applyIncomingTradeWrap(options: {
  existing: StoredTrade | undefined
  incoming: IncomingTradeWrap
  sessionPubkey: string
  cachedListing?: Listing | null
  seenWrapIds?: Set<string>
}) {
  return mergeTradeSync({
    existing: options.existing,
    payload: options.incoming.payload,
    rumorPubkey: options.incoming.rumorPubkey,
    sessionPubkey: options.sessionPubkey,
    cachedListing: options.cachedListing,
    wrapId: options.incoming.wrap.id,
    seenWrapIds: options.seenWrapIds,
  })
}
