import { SimplePool } from 'nostr-tools/pool'
import type { Event as NostrEvent, Filter } from 'nostr-tools'
import { DEFAULT_RELAYS, LISTING_KIND } from '../protocol/constants'
import {
  assertListingFitsRelays,
  listingFromEvent,
  parseListingShareId,
  type ListingShareLookup,
} from '../protocol/listing'
import type { Listing } from '../types'

const pool = new SimplePool()
const PUBLISH_WAIT_MS = 10_000
const LISTING_LOOKUP_MS = 8_000

export interface RelayClient {
  publish(
    relays: string[],
    event: NostrEvent,
    params?: { maxWait?: number },
  ): Promise<string>[] | Promise<string[]>
  querySync(relays: string[], filter: Filter, params?: { maxWait?: number }): Promise<NostrEvent[]>
}

export interface PublishResult {
  ok: string[]
  failed: string[]
  reasons: Record<string, string>
}

function relayTargets(relays: string[]): string[] {
  return relays.length ? relays : DEFAULT_RELAYS
}

function reasonOf(error: unknown): string {
  if (typeof error === 'string' && error.trim()) return error.trim()
  if (error instanceof Error && error.message.trim()) return error.message.trim()
  if (error && typeof error === 'object' && 'message' in error) {
    const message = String((error as { message: unknown }).message).trim()
    if (message) return message
  }
  return 'relay rejected the event'
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

async function waitForPublish(
  client: RelayClient,
  relay: string,
  event: NostrEvent,
  timeoutMs: number,
): Promise<void> {
  const published = client.publish([relay], event)
  const pending = Array.isArray(published) ? Promise.all(published) : published
  await withTimeout(pending, timeoutMs, 'publish timed out')
}

function newestListing(events: NostrEvent[], lookup: ListingShareLookup): NostrEvent | null {
  let best: NostrEvent | null = null
  for (const event of events) {
    if (event.kind !== LISTING_KIND) continue
    const d = event.tags.find((tag) => tag[0] === 'd')?.[1]
    if (d !== lookup.identifier) continue
    if (lookup.pubkey && event.pubkey !== lookup.pubkey) continue
    if (!best || event.created_at > best.created_at) best = event
  }
  return best
}

export async function fetchListings(
  timeoutMs = 3500,
  relays: string[] = DEFAULT_RELAYS,
  client: RelayClient = pool,
): Promise<NostrEvent[]> {
  const filter: Filter = { kinds: [LISTING_KIND], '#t': ['bfire'], limit: 80 }
  const targets = relayTargets(relays)
  try {
    const events = await Promise.race([
      client.querySync(targets, filter, { maxWait: timeoutMs }),
      new Promise<NostrEvent[]>((_, reject) => {
        setTimeout(() => reject(new Error('relay timeout')), timeoutMs)
      }),
    ])
    const byAddr = new Map<string, NostrEvent>()
    for (const event of events) {
      const d = event.tags.find((t) => t[0] === 'd')?.[1]
      if (!d) continue
      const key = `${event.pubkey}:${d}`
      const prev = byAddr.get(key)
      if (!prev || event.created_at > prev.created_at) byAddr.set(key, event)
    }
    return [...byAddr.values()]
  } catch {
    return []
  }
}

export async function fetchListing(
  lookup: ListingShareLookup,
  timeoutMs = LISTING_LOOKUP_MS,
  relays: string[] = DEFAULT_RELAYS,
  client: RelayClient = pool,
): Promise<NostrEvent | null> {
  if (!lookup.identifier) return null
  const filter: Filter = lookup.pubkey
    ? { kinds: [LISTING_KIND], authors: [lookup.pubkey], '#d': [lookup.identifier] }
    : { kinds: [LISTING_KIND], '#d': [lookup.identifier], '#t': ['bfire'] }
  const targets = relayTargets(relays)
  try {
    const events = await Promise.race([
      client.querySync(targets, filter, { maxWait: timeoutMs }),
      new Promise<NostrEvent[]>((_, reject) => {
        setTimeout(() => reject(new Error('relay timeout')), timeoutMs)
      }),
    ])
    return newestListing(events, lookup)
  } catch {
    return null
  }
}

export async function fetchListingByShareId(
  id: string,
  timeoutMs = LISTING_LOOKUP_MS,
  relays: string[] = DEFAULT_RELAYS,
  client: RelayClient = pool,
): Promise<Listing | null> {
  const event = await fetchListing(parseListingShareId(id), timeoutMs, relays, client)
  return event ? listingFromEvent(event, false) : null
}

export async function publishEvent(
  event: NostrEvent,
  relays: string[] = DEFAULT_RELAYS,
  client: RelayClient = pool,
  timeoutMs = PUBLISH_WAIT_MS,
): Promise<PublishResult> {
  if (event.kind === LISTING_KIND) assertListingFitsRelays(event)
  const ok: string[] = []
  const failed: string[] = []
  const reasons: Record<string, string> = {}
  const targets = relayTargets(relays)
  await Promise.all(
    targets.map(async (relay) => {
      try {
        await waitForPublish(client, relay, event, timeoutMs)
        ok.push(relay)
      } catch (error) {
        failed.push(relay)
        reasons[relay] = reasonOf(error)
      }
    }),
  )
  return { ok, failed, reasons }
}

export function describeListingPublish(
  result: PublishResult,
  relayCount: number,
): { live: boolean; message: string } {
  if (result.ok.length === 0) {
    const details = result.failed
      .map((relay) => `${relay.replace(/^wss:\/\//, '')}: ${result.reasons[relay] || 'rejected'}`)
      .join('; ')
    return {
      live: false,
      message: details
        ? `No relay accepted this listing, so it is not live. ${details}`
        : 'No relay accepted this listing, so it is not live.',
    }
  }
  return {
    live: true,
    message: `Your listing is live on ${result.ok.length} of ${relayCount} relays. Copy the link and share it anywhere.`,
  }
}

export async function publishWraps(wraps: NostrEvent[]): Promise<void> {
  await Promise.all(wraps.map((wrap) => publishEvent(wrap)))
}
