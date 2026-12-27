import { beforeEach, describe, expect, it, vi } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import type { Event as NostrEvent, Filter } from 'nostr-tools'
import { bytesToHex } from '../src/lib/bytes'
import type { Session } from '../src/types'

const queryEvents = vi.fn(async () => [] as NostrEvent[])

vi.mock('../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/relays')>()
  return {
    ...actual,
    queryEvents: (...args: unknown[]) => queryEvents(...args),
  }
})

const NOW = 1_800_000_000
const PAGE = 500
const RELAY = 'wss://relay.primal.net'

function wrap(id: string, createdAt: number): NostrEvent {
  return {
    id,
    pubkey: 'a'.repeat(64),
    created_at: createdAt,
    kind: 1059,
    tags: [['p', 'b'.repeat(64)]],
    content: 'cipher',
    sig: 'c'.repeat(128),
  }
}

function sessionFor(): Session {
  const trade = generateSecretKey()
  return {
    method: 'local',
    pubkey: getPublicKey(generateSecretKey()),
    npub: 'npub1test',
    lud16: 'seller@strike.me',
    arkSecretHex: bytesToHex(generateSecretKey()),
    arkPubkey: getPublicKey(generateSecretKey()),
    tradeSecretHex: bytesToHex(trade),
    tradePubkey: getPublicKey(trade),
    vaultUnlocked: true,
  }
}

function cappedRelay(events: NostrEvent[], cap = PAGE) {
  return async (filter: Filter) => {
    const until = typeof filter.until === 'number' ? filter.until : Number.POSITIVE_INFINITY
    return events
      .filter((event) => event.created_at <= until)
      .sort((left, right) => right.created_at - left.created_at || right.id.localeCompare(left.id))
      .slice(0, Math.min(cap, filter.limit ?? cap))
  }
}

beforeEach(() => {
  queryEvents.mockReset()
  queryEvents.mockImplementation(async () => [])
})

describe('kind 1059 catch-up pagination', () => {
  it('pages per relay with until so a backdated wrap past the first 500-event cap is fetched', async () => {
    const { fetchTradeWraps } = await import('../src/nostr/tradeSync')
    const session = sessionFor()
    const newest = Array.from({ length: PAGE }, (_, index) => wrap(`recent-${index}`, NOW - index))
    const backdated = wrap('backdated-offer', NOW - 2 * 24 * 60 * 60)
    const stored = [...newest, backdated]
    queryEvents.mockImplementation(async (filter: Filter, _timeout: number, relays: string[]) => {
      expect(relays).toEqual([RELAY])
      return cappedRelay(stored)(filter)
    })

    const found = await fetchTradeWraps(session, [RELAY], 50, undefined, { nowSec: NOW })
    expect(found.map((event) => event.id)).toContain('backdated-offer')
    expect(queryEvents.mock.calls.length).toBeGreaterThan(1)
    expect(queryEvents.mock.calls[1]?.[0]).toMatchObject({ until: NOW - (PAGE - 1) - 1 })
  })

  it('does not stop paging just because a page only contains already-seen wrap ids', async () => {
    const { fetchTradeWrapsFromRelay } = await import('../src/nostr/tradeSync')
    const newest = Array.from({ length: PAGE }, (_, index) => wrap(`seen-${index}`, NOW - index))
    const backdated = wrap('fresh-backdated', NOW - 36 * 60 * 60)
    queryEvents.mockImplementation(async (filter: Filter) => cappedRelay([...newest, backdated])(filter))

    const found = await fetchTradeWrapsFromRelay('d'.repeat(64), RELAY, { nowSec: NOW, timeoutMs: 50 })
    expect(found.map((event) => event.id)).toContain('fresh-backdated')
  })

  it('stops on an empty page, a short page, the window cutoff, non-advancing timestamps, and the max page cap', async () => {
    const { fetchTradeWrapsFromRelay, TRADE_WRAP_CATCH_UP_WINDOW_SEC, TRADE_WRAP_MAX_PAGES } = await import(
      '../src/nostr/tradeSync'
    )

    queryEvents.mockImplementation(async () => [])
    await expect(fetchTradeWrapsFromRelay('d'.repeat(64), RELAY, { nowSec: NOW, timeoutMs: 50 })).resolves.toEqual([])
    expect(queryEvents).toHaveBeenCalledTimes(1)

    queryEvents.mockReset()
    queryEvents.mockImplementation(async (filter: Filter) => cappedRelay([wrap('only', NOW - 10)])(filter))
    const short = await fetchTradeWrapsFromRelay('d'.repeat(64), RELAY, { nowSec: NOW, timeoutMs: 50 })
    expect(short.map((event) => event.id)).toEqual(['only'])
    expect(queryEvents).toHaveBeenCalledTimes(1)

    queryEvents.mockReset()
    const inside = Array.from({ length: PAGE }, (_, index) => wrap(`in-${index}`, NOW - index))
    const crossing = Array.from({ length: PAGE }, (_, index) =>
      wrap(`cross-${index}`, NOW - TRADE_WRAP_CATCH_UP_WINDOW_SEC - index),
    )
    const deeper = wrap('too-old', NOW - TRADE_WRAP_CATCH_UP_WINDOW_SEC - PAGE - 10)
    queryEvents.mockImplementation(async (filter: Filter) => cappedRelay([...inside, ...crossing, deeper])(filter))
    const windowed = await fetchTradeWrapsFromRelay('d'.repeat(64), RELAY, { nowSec: NOW, timeoutMs: 50 })
    expect(windowed.map((event) => event.id)).toContain('cross-0')
    expect(windowed.map((event) => event.id)).not.toContain('too-old')
    expect(queryEvents.mock.calls.length).toBe(2)

    queryEvents.mockReset()
    const stuck = Array.from({ length: PAGE }, (_, index) => wrap(`stuck-${index}`, NOW - 5))
    queryEvents.mockImplementation(async () => stuck)
    const stalled = await fetchTradeWrapsFromRelay('d'.repeat(64), RELAY, { nowSec: NOW, timeoutMs: 50 })
    expect(stalled).toHaveLength(PAGE)
    expect(queryEvents.mock.calls.length).toBe(2)

    queryEvents.mockReset()
    queryEvents.mockImplementation(async (filter: Filter) => {
      const until = typeof filter.until === 'number' ? filter.until : NOW
      return Array.from({ length: PAGE }, (_, index) => wrap(`cap-${until}-${index}`, until - index))
    })
    await fetchTradeWrapsFromRelay('d'.repeat(64), RELAY, {
      nowSec: NOW,
      timeoutMs: 50,
      deep: true,
      maxPages: TRADE_WRAP_MAX_PAGES,
    })
    expect(queryEvents).toHaveBeenCalledTimes(TRADE_WRAP_MAX_PAGES)
  })

  it('queries each relay independently and keeps the live subscription filter unpaged by until', async () => {
    const { fetchTradeWraps, tradeWrapFilter } = await import('../src/nostr/tradeSync')
    const session = sessionFor()
    queryEvents.mockImplementation(async (_filter: Filter, _timeout: number, relays: string[]) => {
      if (relays[0] === 'wss://relay.ditto.pub') return [wrap('ditto-only', NOW - 20)]
      return [wrap('primal-only', NOW - 10)]
    })

    const found = await fetchTradeWraps(session, ['wss://relay.primal.net', 'wss://relay.ditto.pub'], 50, undefined, {
      nowSec: NOW,
    })
    expect(found.map((event) => event.id).sort()).toEqual(['ditto-only', 'primal-only'])
    expect(queryEvents.mock.calls.map((call) => call[2])).toEqual([['wss://relay.primal.net'], ['wss://relay.ditto.pub']])
    expect(tradeWrapFilter(session.tradePubkey!)).toEqual({
      kinds: [1059],
      '#p': [session.tradePubkey],
      limit: 500,
    })
  })
})

describe('seenTradeWraps capacity', () => {
  it('holds more than 1,500 wrap IDs without evicting recent wraps', async () => {
    const { rememberSeenTradeWrapId, SEEN_TRADE_WRAP_LIMIT, trimSeenTradeWrapIds } = await import('../src/nostr/tradeSync')
    expect(SEEN_TRADE_WRAP_LIMIT).toBeGreaterThan(1_500)

    let ids: string[] = []
    for (let index = 0; index < 2_000; index += 1) {
      ids = rememberSeenTradeWrapId(ids, `wrap-${index}`)
    }
    expect(ids).toHaveLength(2_000)
    expect(ids[0]).toBe('wrap-0')
    expect(ids.at(-1)).toBe('wrap-1999')
    expect(trimSeenTradeWrapIds(ids)).toHaveLength(2_000)

    ids = Array.from({ length: SEEN_TRADE_WRAP_LIMIT }, (_, index) => `wrap-${index}`)
    ids = rememberSeenTradeWrapId(ids, `wrap-${SEEN_TRADE_WRAP_LIMIT}`)
    expect(ids).toHaveLength(SEEN_TRADE_WRAP_LIMIT)
    expect(ids).toContain(`wrap-${SEEN_TRADE_WRAP_LIMIT}`)
    expect(ids).toContain('wrap-1999')
    expect(ids).not.toContain('wrap-0')
  })
})
