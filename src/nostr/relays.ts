import { SimplePool } from 'nostr-tools/pool'
import type { Event as NostrEvent, Filter } from 'nostr-tools'
import { DEFAULT_RELAYS, LISTING_KIND } from '../protocol/constants'
import { listingAcceptedOnNetwork, listingFeedTags } from '../protocol/networkIsolation'
import { diagLog } from '../lib/diagLog'
import {
  assertListingFitsRelays,
  listingFromEvent,
  parseListingShareId,
  type ListingShareLookup,
} from '../protocol/listing'
import { activeRelays } from './relayList'
import { shouldResetDisconnectedPool } from './relayStatus'
import { noteRelaySync } from './relaySync'
import { noteLateRelay, noteSend, startSend } from '../lib/connectionLight'
import type { ListingFetchObserver } from '../lib/listingFeed'
import type { PublishRelayObserver } from '../lib/relayAction'
import type { Listing } from '../types'

const CONNECTION_WAIT_MS = 8_000
const PUBLISH_ATTEMPT_MS = 8_000
const PUBLISH_WAIT_MS = 16_000
/** Listings and trade wraps should land on more than one relay before publish returns. */
export const PUBLISH_MIN_OK = 3
const PUBLISH_QUORUM_GRACE_MS = 1_500
/** v0.3 peer and copy publishes only. Two relays are enough to continue the trade. */
export const V03_PUBLISH_MIN_OK = 2
/** After one v0.3 relay accepts, wait this long for a second before continuing. */
export const V03_PUBLISH_GRACE_MS = 3_000
const LISTING_LOOKUP_MS = 8_000
const LISTING_FEED_TIMEOUT_MS = 5_000
const QUERY_TIMEOUT_BUFFER_MS = 1_500
const QUERY_EOSE_GRACE_MS = 250

let pool = createPool()
let inFlightQueries = 0
let resumeHandlerInstalled = false
let tabWasHidden = false
let hiddenAt = 0
/** A hide shorter than this is a load or focus flicker, not a sleep that kills sockets. */
export const RELAY_RESUME_RESET_MS = 2_000
let relayGeneration = 0
const PUBLISH_HARD_CAP_MS = 20_000

interface TrackedSubscription {
  filter: Filter
  onEvent: (event: NostrEvent) => void
  relays: string[]
  sub: { close: (reason?: string) => void } | null
  closed: boolean
  lastReopenAt: number
}

const trackedSubscriptions = new Set<TrackedSubscription>()
const reconnectListeners = new Set<(reason: string) => void>()
let resettingPool = false
const PING_TIMEOUT_MS = 45_000

const relayErrors = new Map<string, string>()
let configuredRelays: string[] = [...DEFAULT_RELAYS]
const RELAY_BACKOFF_KEYS = ['bfire:relayBackoff', 'relayBackoff']

/** A saved backoff must never keep relays offline after the app restarts. */
export function clearPersistedRelayBackoff(): void {
  if (typeof localStorage === 'undefined') return
  for (const key of RELAY_BACKOFF_KEYS) {
    try {
      localStorage.removeItem(key)
    } catch {
      // Private mode or a blocked store should not stop relay startup.
    }
  }
}

function relayErrorKey(url: string): string {
  return url.replace(/\/+$/, '')
}

function noteRelaySuccess(url: string): void {
  relayErrors.delete(relayErrorKey(url))
  noteRelaySync(url)
}

function noteRelayFailure(url: string, error = 'connection failed'): void {
  relayErrors.set(relayErrorKey(url), error)
}

export function relayLastError(url: string): string {
  return relayErrors.get(relayErrorKey(url)) ?? ''
}

function createPool(): SimplePool {
  const next = new SimplePool({ enablePing: true, enableReconnect: false })
  next.maxWaitForConnection = CONNECTION_WAIT_MS
  // Constructor ignores idleTimeout 0, and the pool default of 20s closes sockets after a query.
  // Keep sockets open in the browser. Node tests still need the idle close so the process can exit.
  if (typeof window !== 'undefined') next.idleTimeout = 0
  // SimplePool's constructor type omits these callbacks, but the pool stores them.
  next.onRelayConnectionSuccess = (url) => noteRelaySuccess(url)
  next.onRelayConnectionFailure = (url) => noteRelayFailure(url)
  return next
}

function keepRelayAlive(relay: { pingTimeout: number; idleTimeout: number }): void {
  if (typeof window !== 'undefined') relay.idleTimeout = 0
  // Browser sockets have no ping(); the dummy REQ needs longer than a slow EOSE.
  relay.pingTimeout = PING_TIMEOUT_MS
}

/** Open sockets for the active relays even before a trade subscription exists. */
export function ensureRelayConnections(relays: string[] = configuredRelays): void {
  clearPersistedRelayBackoff()
  configuredRelays = activeRelays(relays)
  const poolNow = pool
  for (const url of configuredRelays) {
    void poolNow.ensureRelay(url).then(
      (relay) => {
        keepRelayAlive(relay)
        noteRelaySuccess(url)
      },
      (error: unknown) => noteRelayFailure(url, error instanceof Error ? error.message : 'connection failed'),
    )
  }
}

function notifyRelayReconnect(reason: string, trigger?: string): void {
  diagLog('nostr', 'relay-reconnect', {
    reason,
    ...(trigger ? { trigger } : {}),
    inFlightQueries,
    subscriptions: trackedSubscriptions.size,
  })
  for (const listener of reconnectListeners) {
    try {
      listener(reason)
    } catch {
      // A reconnect listener must never break relay recovery.
    }
  }
}

function openTrackedSubscription(tracked: TrackedSubscription): void {
  const targets = relayTargets(tracked.relays)
  tracked.sub = pool.subscribeMany(targets, tracked.filter, {
    onevent: tracked.onEvent,
    onclose: () => {
      if (tracked.closed || resettingPool) return
      tracked.sub = null
      // subscribeMany can close synchronously when a relay is down. Reopen later so that cannot recurse.
      queueMicrotask(() => {
        if (tracked.closed || resettingPool || tracked.sub) return
        const now = Date.now()
        if (now - tracked.lastReopenAt < 1_000) return
        tracked.lastReopenAt = now
        try {
          openTrackedSubscription(tracked)
        } catch {
          tracked.sub = null
        }
      })
    },
  })
}

function reopenTrackedSubscriptions(): void {
  for (const tracked of trackedSubscriptions) {
    if (tracked.closed) continue
    try {
      tracked.sub?.close()
    } catch {
      // Closing a stale subscription is best-effort before reopening.
    }
    try {
      openTrackedSubscription(tracked)
    } catch {
      tracked.sub = null
    }
  }
}

export function currentRelayPool(): SimplePool {
  return pool
}

export function relayQueriesInFlight(): number {
  return inFlightQueries
}

export function onRelayReconnect(listener: (reason: string) => void): () => void {
  reconnectListeners.add(listener)
  return () => {
    reconnectListeners.delete(listener)
  }
}

export function currentRelayGeneration(): number {
  return relayGeneration
}

function hiddenLongEnough(): boolean {
  return tabWasHidden && hiddenAt > 0 && Date.now() - hiddenAt >= RELAY_RESUME_RESET_MS
}

export function resetRelayConnections(trigger = 'manual'): void {
  clearPersistedRelayBackoff()
  relayGeneration += 1
  resettingPool = true
  try {
    pool.destroy()
  } catch {
    // A half-closed pool should not block the next publish.
  }
  pool = createPool()
  reopenTrackedSubscriptions()
  ensureRelayConnections(configuredRelays)
  resettingPool = false
  notifyRelayReconnect('reset', trigger)
}

export function installRelayResumeHandler(): void {
  if (resumeHandlerInstalled) return
  if (typeof document === 'undefined' || typeof window === 'undefined') return
  resumeHandlerInstalled = true

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState && document.visibilityState !== 'visible') {
      tabWasHidden = true
      hiddenAt = Date.now()
      return
    }
    const resumed = tabWasHidden
    const longHide = hiddenLongEnough()
    tabWasHidden = false
    hiddenAt = 0
    if (!resumed) return
    // A brief hide during load used to reset twice and drop in-flight queries.
    if (longHide || shouldResetDisconnectedPool(pool.listConnectionStatus(), configuredRelays)) {
      resetRelayConnections('visibility')
    }
  })
  window.addEventListener('pageshow', (event) => {
    // Mobile PWAs often resume with pageshow and no prior hidden visibility event.
    // The first pageshow on a healthy load must not tear down in-flight queries.
    const persisted = Boolean(event && 'persisted' in event && (event as PageTransitionEvent).persisted)
    const longHide = hiddenLongEnough()
    tabWasHidden = false
    hiddenAt = 0
    if (persisted || longHide) {
      resetRelayConnections('pageshow')
      return
    }
    if (shouldResetDisconnectedPool(pool.listConnectionStatus(), configuredRelays)) {
      resetRelayConnections('pageshow')
    }
  })
  window.addEventListener('online', () => {
    resetRelayConnections('online')
  })
}

installRelayResumeHandler()

export interface RelaySubscription {
  close: (reason?: string) => void
}

export interface RelaySubscribeParams {
  maxWait?: number
  onevent?: (event: NostrEvent) => void
  oneose?: () => void
  onclose?: (reasons: { url: string; reason: string }[]) => void
  /** Observational: fires when a relay delivers an event. Does not change the query. */
  receivedEvent?: (relay: { url: string }, id: string) => void
}

export interface RelayClient {
  publish(
    relays: string[],
    event: NostrEvent,
    params?: { maxWait?: number },
  ): Promise<string>[] | Promise<string[]>
  querySync(relays: string[], filter: Filter, params?: { maxWait?: number }): Promise<NostrEvent[]>
  subscribeMany?(relays: string[], filter: Filter, params: RelaySubscribeParams): RelaySubscription
  close?(relays: string[]): void
}

interface QueryRelaysResult {
  events: NostrEvent[]
  timedOut: boolean
}

export interface PublishResult {
  ok: string[]
  failed: string[]
  reasons: Record<string, string>
}

function relayTargets(relays: string[]): string[] {
  return activeRelays(relays)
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

function isRetryablePublishError(error: unknown): boolean {
  const reason = reasonOf(error).toLowerCase()
  if (reason.includes('blocked') || reason.includes('protected') || reason.includes('invalid') || reason.includes('pow')) {
    return false
  }
  return (
    reason.includes('connection') ||
    reason.includes('timed out') ||
    reason.includes('timeout') ||
    reason.includes('websocket') ||
    reason.includes('closed') ||
    reason.includes('failed')
  )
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
  const published = client.publish([relay], event, { maxWait: timeoutMs })
  const pending = Array.isArray(published) ? Promise.all(published) : published
  await withTimeout(pending, timeoutMs, 'publish timed out')
}

async function publishToRelay(
  client: RelayClient,
  relay: string,
  event: NostrEvent,
  timeoutMs: number,
): Promise<void> {
  const started = Date.now()
  const attemptMs = Math.min(timeoutMs, PUBLISH_ATTEMPT_MS)
  try {
    await waitForPublish(client, relay, event, attemptMs)
  } catch (error) {
    if (!isRetryablePublishError(error)) throw error
    const remaining = timeoutMs - (Date.now() - started)
    if (remaining < 250) throw error
    try {
      client.close?.([relay])
    } catch {
      // Closing a stale socket is best-effort before the retry.
    }
    await waitForPublish(client, relay, event, remaining)
  }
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

function dedupeEvents(events: NostrEvent[]): NostrEvent[] {
  const byId = new Map<string, NostrEvent>()
  for (const event of events) {
    if (!event?.id || byId.has(event.id)) continue
    byId.set(event.id, event)
  }
  return [...byId.values()]
}

function hasSubscribeMany(
  client: RelayClient,
): client is RelayClient & { subscribeMany: NonNullable<RelayClient['subscribeMany']> } {
  return typeof client.subscribeMany === 'function'
}

async function queryRelaysViaQuerySync(
  targets: string[],
  filter: Filter,
  timeoutMs: number,
  client: RelayClient,
): Promise<QueryRelaysResult> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (events: NostrEvent[], timedOut: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ events: dedupeEvents(events), timedOut })
    }
    const timer = setTimeout(() => finish([], true), timeoutMs + QUERY_TIMEOUT_BUFFER_MS)
    void client.querySync(targets, filter, { maxWait: timeoutMs }).then(
      (events) => finish(events, false),
      () => finish([], true),
    )
  })
}

async function queryRelaysViaSubscribe(
  targets: string[],
  filter: Filter,
  timeoutMs: number,
  client: RelayClient & { subscribeMany: NonNullable<RelayClient['subscribeMany']> },
  observer?: ListingFetchObserver,
): Promise<QueryRelaysResult> {
  return new Promise((resolve, reject) => {
    const byId = new Map<string, NostrEvent>()
    const answered = new Set<string>()
    let settled = false
    let sub: RelaySubscription | undefined
    let graceTimer: ReturnType<typeof setTimeout> | undefined

    const noteAnswered = (url: string) => {
      const key = url.replace(/\/+$/, '')
      if (!key || answered.has(key)) return
      answered.add(key)
      noteRelaySync(url)
      observer?.onAnswered?.(answered.size, targets.length)
    }

    const finish = (timedOut: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timeoutTimer)
      clearTimeout(guardTimer)
      if (graceTimer) clearTimeout(graceTimer)
      try {
        sub?.close()
      } catch {
        // Closing a finished query subscription is best-effort.
      }
      if (!timedOut) observer?.onAnswered?.(targets.length, targets.length)
      resolve({ events: [...byId.values()], timedOut })
    }

    const timeoutTimer = setTimeout(() => {
      if (settled) return
      if (graceTimer) clearTimeout(graceTimer)
      graceTimer = setTimeout(() => finish(true), QUERY_EOSE_GRACE_MS)
    }, timeoutMs)

    const guardTimer = setTimeout(() => finish(true), timeoutMs + QUERY_TIMEOUT_BUFFER_MS)

    try {
      sub = client.subscribeMany(targets, filter, {
        maxWait: timeoutMs,
        onevent: (event) => {
          if (!event?.id || byId.has(event.id)) return
          byId.set(event.id, event)
          observer?.onEvent?.(event)
        },
        oneose: () => finish(false),
        onclose: () => finish(byId.size === 0),
        ...(observer
          ? {
              receivedEvent: (relay: { url: string }) => {
                noteAnswered(relay.url)
              },
            }
          : {}),
      })
    } catch (error) {
      if (settled) return
      settled = true
      clearTimeout(timeoutTimer)
      clearTimeout(guardTimer)
      if (graceTimer) clearTimeout(graceTimer)
      reject(error)
    }
  })
}

function isSharedPoolClient(client: RelayClient): boolean {
  if (client === pool) return true
  const maybePool = client as SimplePool
  return typeof maybePool.destroy === 'function' && typeof maybePool.listConnectionStatus === 'function'
}

async function queryRelaysOnce(
  targets: string[],
  filter: Filter,
  timeoutMs: number,
  client: RelayClient,
  observer?: ListingFetchObserver,
): Promise<QueryRelaysResult> {
  if (hasSubscribeMany(client)) {
    try {
      return await queryRelaysViaSubscribe(targets, filter, timeoutMs, client, observer)
    } catch {
      // Fall through to querySync when a subscribe-capable client still fails to open.
    }
  }
  return await queryRelaysViaQuerySync(targets, filter, timeoutMs, client)
}

async function queryRelays(
  targets: string[],
  filter: Filter,
  timeoutMs: number,
  client: RelayClient,
  observer?: ListingFetchObserver,
): Promise<QueryRelaysResult> {
  if (targets.length === 0) return { events: [], timedOut: false }
  inFlightQueries += 1
  const usingSharedPool = isSharedPoolClient(client)
  let seenGeneration = relayGeneration
  try {
    let result = await queryRelaysOnce(targets, filter, timeoutMs, usingSharedPool ? pool : client, observer)
    // A reset closes the old socket. Re-issue on the new pool instead of treating that empty close as final.
    for (let attempt = 0; usingSharedPool && attempt < 3 && relayGeneration !== seenGeneration; attempt += 1) {
      seenGeneration = relayGeneration
      const retry = await queryRelaysOnce(targets, filter, timeoutMs, pool, observer)
      result = {
        events: dedupeEvents([...result.events, ...retry.events]),
        timedOut: retry.timedOut && result.events.length === 0 && retry.events.length === 0,
      }
    }
    return result
  } finally {
    inFlightQueries = Math.max(0, inFlightQueries - 1)
  }
}

export async function fetchListings(
  timeoutMs = LISTING_FEED_TIMEOUT_MS,
  relays: string[] = DEFAULT_RELAYS,
  client: RelayClient = pool,
  observer?: ListingFetchObserver,
): Promise<NostrEvent[]> {
  const started = Date.now()
  const filter: Filter = { kinds: [LISTING_KIND], '#t': listingFeedTags(), limit: 80 }
  const targets = relayTargets(relays)
  try {
    const { events, timedOut } = await queryRelays(targets, filter, timeoutMs, client, observer)
    const byAddr = new Map<string, NostrEvent>()
    for (const event of events) {
      const d = event.tags.find((t) => t[0] === 'd')?.[1]
      if (!d) continue
      const key = `${event.pubkey}:${d}`
      const prev = byAddr.get(key)
      if (!prev || event.created_at > prev.created_at) byAddr.set(key, event)
    }
    const listings = [...byAddr.values()].filter((event) => listingAcceptedOnNetwork(event))
    diagLog(
      'nostr',
      'fetchListings',
      {
        count: listings.length,
        relays: targets.length,
        durationMs: Date.now() - started,
        timedOut,
      },
      timedOut && listings.length === 0 ? 'warn' : 'info',
    )
    observer?.onSettled?.({
      timedOut,
      eventCount: listings.length,
      answered: targets.length,
      total: targets.length,
    })
    return listings
  } catch (error) {
    diagLog(
      'nostr',
      'fetchListings',
      {
        count: 0,
        relays: targets.length,
        durationMs: Date.now() - started,
        timedOut: true,
        error: error instanceof Error ? error.message : 'relay timeout',
      },
      'warn',
    )
    observer?.onSettled?.({ timedOut: true, eventCount: 0, answered: 0, total: targets.length })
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
  const started = Date.now()
  const filter: Filter = lookup.pubkey
    ? { kinds: [LISTING_KIND], authors: [lookup.pubkey], '#d': [lookup.identifier] }
    : { kinds: [LISTING_KIND], '#d': [lookup.identifier], '#t': listingFeedTags() }
  const targets = relayTargets(relays)
  try {
    const { events } = await queryRelays(targets, filter, timeoutMs, client)
    const found = newestListing(events, lookup)
    diagLog('nostr', 'fetchListing', {
      found: Boolean(found),
      listingD: lookup.identifier,
      durationMs: Date.now() - started,
    })
    return found
  } catch (error) {
    diagLog(
      'nostr',
      'fetchListing',
      {
        found: false,
        listingD: lookup.identifier,
        durationMs: Date.now() - started,
        error: error instanceof Error ? error.message : 'relay timeout',
      },
      'warn',
    )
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

export function publishQuorum(relayCount: number): number {
  if (relayCount <= 0) return 0
  return Math.min(PUBLISH_MIN_OK, relayCount)
}

/** Optional log fields. They do not change when publish returns. */
export interface PublishLogMeta {
  type?: string
}

function isPublishObserver(value: PublishLogMeta | PublishRelayObserver | undefined): value is PublishRelayObserver {
  return Boolean(value && 'onRelay' in value)
}

function relayHost(relay: string): string {
  return relay.replace(/^wss:\/\//, '')
}

function publishRelayResults(
  targets: string[],
  ok: string[],
  failed: string[],
  reasons: Record<string, string>,
): { relay: string; result: string }[] {
  return targets.map((relay) => {
    if (ok.includes(relay)) return { relay: relayHost(relay), result: 'ok' }
    if (failed.includes(relay)) return { relay: relayHost(relay), result: reasons[relay] || 'rejected' }
    return { relay: relayHost(relay), result: 'pending' }
  })
}

function logPublish(
  event: NostrEvent,
  targets: string[],
  result: PublishResult,
  started: number,
  ticket: number,
  meta?: PublishLogMeta,
  path?: 'v03',
) {
  noteSend(result.ok.length, targets.length, ticket)
  diagLog(
    'nostr',
    'publishEvent',
    {
      kind: event.kind,
      ...(meta?.type ? { type: meta.type } : {}),
      wrap: event.id.slice(0, 8),
      ok: result.ok.length,
      failed: result.failed.length,
      reasons: result.reasons,
      relays: publishRelayResults(targets, result.ok, result.failed, result.reasons),
      durationMs: Date.now() - started,
      ...(path ? { path } : {}),
    },
    result.ok.length === 0 ? 'warn' : 'info',
  )
}

export async function publishEvent(
  event: NostrEvent,
  relays: string[] = DEFAULT_RELAYS,
  client: RelayClient = pool,
  timeoutMs = PUBLISH_WAIT_MS,
  meta?: PublishLogMeta | PublishRelayObserver,
  observer?: PublishRelayObserver,
): Promise<PublishResult> {
  const relayObserver = observer ?? (isPublishObserver(meta) ? meta : undefined)
  const logMeta = isPublishObserver(meta) ? undefined : meta
  const started = Date.now()
  const ticket = startSend()
  if (event.kind === LISTING_KIND) assertListingFitsRelays(event)
  const ok: string[] = []
  const failed: string[] = []
  const reasons: Record<string, string> = {}
  const targets = relayTargets(relays)
  const pending = new Set(targets)
  const quorum = publishQuorum(targets.length)
  const boundedTimeoutMs = Math.min(timeoutMs, PUBLISH_HARD_CAP_MS)
  const generation = relayGeneration
  const usingSharedPool = client === pool

  await new Promise<void>((resolve) => {
    let settled = false
    let graceTimer: ReturnType<typeof setTimeout> | undefined
    let resetWatch: ReturnType<typeof setInterval> | undefined
    const finish = () => {
      if (settled) return
      settled = true
      if (graceTimer) clearTimeout(graceTimer)
      if (resetWatch) clearInterval(resetWatch)
      resolve()
    }

    const timer = setTimeout(() => {
      for (const relay of pending) {
        failed.push(relay)
        reasons[relay] = reasons[relay] || 'publish timed out'
      }
      pending.clear()
      finish()
    }, boundedTimeoutMs)

    resetWatch = usingSharedPool
      ? setInterval(() => {
          if (relayGeneration === generation) return
          for (const relay of pending) {
            failed.push(relay)
            reasons[relay] = reasons[relay] || 'relay connections reset'
          }
          pending.clear()
          clearTimeout(timer)
          finish()
        }, 250)
      : undefined

    const settleIfReady = () => {
      if (pending.size === 0) {
        clearTimeout(timer)
        finish()
        return
      }
      if (ok.length >= quorum && !graceTimer) {
        graceTimer = setTimeout(() => {
          clearTimeout(timer)
          finish()
        }, Math.min(PUBLISH_QUORUM_GRACE_MS, timeoutMs))
      }
    }

    for (const relay of targets) {
      void publishToRelay(client, relay, event, boundedTimeoutMs).then(
        () => {
          if (!pending.has(relay)) return
          pending.delete(relay)
          ok.push(relay)
          noteRelaySync(relay)
          relayObserver?.onRelay?.(relay, true)
          settleIfReady()
        },
        (error: unknown) => {
          if (!pending.has(relay)) return
          pending.delete(relay)
          failed.push(relay)
          reasons[relay] = reasonOf(error)
          relayObserver?.onRelay?.(relay, false)
          settleIfReady()
        },
      )
    }

    if (targets.length === 0) {
      clearTimeout(timer)
      finish()
    }
  })

  const result = { ok, failed, reasons }
  logPublish(event, targets, result, started, ticket, logMeta)
  return result
}

/**
 * v0.3 only. Returns once two relays accept, or once one has and the others
 * have had a short grace period. Listings and v0.2 keep publishEvent.
 * A relay that has not answered is retried in the background. That retry
 * does not change trade state.
 */
export async function publishV03Event(
  event: NostrEvent,
  relays: string[] = DEFAULT_RELAYS,
  client: RelayClient = pool,
  timeoutMs = PUBLISH_WAIT_MS,
  meta?: PublishLogMeta,
  observer?: PublishRelayObserver,
): Promise<PublishResult> {
  const started = Date.now()
  const ticket = startSend()
  const ok: string[] = []
  const failed: string[] = []
  const reasons: Record<string, string> = {}
  const targets = relayTargets(relays)
  const pending = new Set(targets)
  const quorum = Math.min(V03_PUBLISH_MIN_OK, targets.length)
  const boundedTimeoutMs = Math.min(timeoutMs, PUBLISH_HARD_CAP_MS)
  const attempts = new Map<string, Promise<void>>()

  await new Promise<void>((resolve) => {
    let settled = false
    let graceTimer: ReturnType<typeof setTimeout> | undefined
    const finish = () => {
      if (settled) return
      settled = true
      if (graceTimer) clearTimeout(graceTimer)
      resolve()
    }

    const timer = setTimeout(() => {
      for (const relay of pending) {
        failed.push(relay)
        reasons[relay] = reasons[relay] || 'publish timed out'
      }
      pending.clear()
      finish()
    }, boundedTimeoutMs)

    const settleIfReady = () => {
      if (settled) return
      if (pending.size === 0 || ok.length >= quorum) {
        clearTimeout(timer)
        finish()
        return
      }
      if (ok.length >= 1 && !graceTimer) {
        graceTimer = setTimeout(() => {
          clearTimeout(timer)
          finish()
        }, Math.min(V03_PUBLISH_GRACE_MS, timeoutMs))
      }
    }

    for (const relay of targets) {
      const attempt = publishToRelay(client, relay, event, boundedTimeoutMs)
      attempts.set(relay, attempt)
      void attempt.then(
        () => {
          if (!pending.has(relay)) return
          pending.delete(relay)
          ok.push(relay)
          observer?.onRelay?.(relay, true)
          settleIfReady()
        },
        (error: unknown) => {
          if (!pending.has(relay)) return
          pending.delete(relay)
          failed.push(relay)
          reasons[relay] = reasonOf(error)
          observer?.onRelay?.(relay, false)
          settleIfReady()
        },
      )
    }

    if (targets.length === 0) {
      clearTimeout(timer)
      finish()
    }
  })

  const result = { ok: [...ok], failed: [...failed], reasons: { ...reasons } }
  logPublish(event, targets, result, started, ticket, meta, 'v03')
  retryV03Relays(event, targets, client, attempts, new Set(ok), ticket, meta)
  return result
}

function retryV03Relays(
  event: NostrEvent,
  targets: string[],
  client: RelayClient,
  attempts: Map<string, Promise<void>>,
  accepted: Set<string>,
  ticket: number,
  meta?: PublishLogMeta,
) {
  for (const relay of targets) {
    if (accepted.has(relay)) continue
    const first = attempts.get(relay) ?? Promise.reject(new Error('publish timed out'))
    void first.then(
      () => undefined,
      () => publishToRelay(client, relay, event, PUBLISH_WAIT_MS),
    ).then(
      () => {
        noteLateRelay(ticket)
        diagLog('nostr', 'publishEvent-retry', {
          kind: event.kind,
          ...(meta?.type ? { type: meta.type } : {}),
          wrap: event.id.slice(0, 8),
          relay: relayHost(relay),
          result: 'ok',
        })
      },
      (error: unknown) => {
        diagLog(
          'nostr',
          'publishEvent-retry',
          {
            kind: event.kind,
            ...(meta?.type ? { type: meta.type } : {}),
            wrap: event.id.slice(0, 8),
            relay: relayHost(relay),
            result: reasonOf(error),
          },
          'warn',
        )
      },
    )
  }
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

export async function publishWraps(
  wraps: NostrEvent[],
  relays: string[] = DEFAULT_RELAYS,
  client: RelayClient = pool,
  observer?: PublishRelayObserver,
): Promise<PublishResult[]> {
  return Promise.all(wraps.map((wrap) => publishEvent(wrap, relays, client, PUBLISH_WAIT_MS, undefined, observer)))
}

export async function queryEvents(
  filter: Filter,
  timeoutMs = 3500,
  relays: string[] = DEFAULT_RELAYS,
  client: RelayClient = pool,
): Promise<NostrEvent[]> {
  const targets = relayTargets(relays)
  try {
    const { events } = await queryRelays(targets, filter, timeoutMs, client)
    return events
  } catch {
    return []
  }
}

export function subscribeEvents(
  filter: Filter,
  onEvent: (event: NostrEvent) => void,
  relays: string[] = DEFAULT_RELAYS,
): { close: () => void } {
  const tracked: TrackedSubscription = {
    filter,
    onEvent,
    relays,
    sub: null,
    closed: false,
    lastReopenAt: 0,
  }
  openTrackedSubscription(tracked)
  trackedSubscriptions.add(tracked)
  return {
    close: () => {
      tracked.closed = true
      trackedSubscriptions.delete(tracked)
      try {
        tracked.sub?.close()
      } catch {
        // Closing a relay subscription is best-effort.
      }
      tracked.sub = null
    },
  }
}

export function describeWrapPublish(results: PublishResult[], relayCount: number): { live: boolean; message: string } {
  const accepted = new Set(results.flatMap((result) => result.ok))
  if (accepted.size === 0) {
    const reasons = results
      .flatMap((result) => result.failed.map((relay) => `${relay.replace(/^wss:\/\//, '')}: ${result.reasons[relay] || 'rejected'}`))
      .filter(Boolean)
    return {
      live: false,
      message: reasons.length
        ? `No relay accepted this trade message, so the other person may not see it yet. ${reasons.join('; ')}`
        : 'No relay accepted this trade message, so the other person may not see it yet.',
    }
  }
  return {
    live: true,
    message: `Trade update sent to ${accepted.size} of ${relayCount} relays.`,
  }
}
