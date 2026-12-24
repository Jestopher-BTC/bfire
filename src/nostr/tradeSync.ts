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
import { Nip44UnavailableError, unwrapTradePayload, wrapTradePayload } from './messages'
import type { Listing, Session, StoredTrade } from '../types'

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
  return { wraps, results, ...described }
}

export async function readTradeWrap(
  session: Session,
  wrap: NostrEvent,
): Promise<IncomingTradeWrap | { skipped: true; reason: string; nip44?: boolean }> {
  try {
    const unwrapped = await unwrapTradePayload(session, wrap)
    return { wrap, payload: unwrapped.payload, rumorPubkey: unwrapped.rumor.pubkey }
  } catch (error) {
    if (error instanceof Nip44UnavailableError) {
      return { skipped: true, reason: error.message, nip44: true }
    }
    return { skipped: true, reason: error instanceof Error ? error.message : 'Could not read this trade message.' }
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
  return subscribeEvents(tradeWrapFilter(session.pubkey), onWrap, activeRelays(relays))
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
