import { describe, expect, it, vi } from 'vitest'
import type { Event as NostrEvent, Filter } from 'nostr-tools'
import { sampleListings } from '../src/sandbox/samples'
import {
  describeListingPublish,
  fetchListing,
  fetchListingByShareId,
  fetchListings,
  publishEvent,
  publishV03Event,
  queryEvents,
  type RelayClient,
  type RelaySubscribeParams,
} from '../src/nostr/relays'
import {
  assertListingFitsRelays,
  listingEventByteLength,
  listingFitsRelays,
  parseListingShareId,
} from '../src/protocol/listing'
import { listingSharePath } from '../src/lib/lightning'
import { listingPhotoFits } from '../src/lib/photo'
import { LISTING_KIND, MAX_LISTING_EVENT_BYTES, MAX_LISTING_PHOTO_BYTES } from '../src/protocol/constants'
import { listingFeedTags } from '../src/protocol/networkIsolation'

const listing = sampleListings()[0]
const otherListing = sampleListings()[1]
const event = listing.event
const otherEvent = otherListing.event

function delayed<T>(value: T, ms: number, fail?: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      if (fail !== undefined) reject(fail)
      else resolve(value)
    }, ms)
  })
}

function mockPool(handlers: {
  publish?: RelayClient['publish']
  querySync?: RelayClient['querySync']
  subscribeMany?: RelayClient['subscribeMany']
}): RelayClient {
  return {
    publish:
      handlers.publish ??
      (() => {
        throw new Error('publish should not be called')
      }),
    querySync: handlers.querySync ?? (async () => []),
    ...(handlers.subscribeMany ? { subscribeMany: handlers.subscribeMany } : {}),
  }
}

function subscribeWithEvents(
  events: NostrEvent[],
  options: { eoseAfterMs?: number; emitAfterMs?: number } = {},
): NonNullable<RelayClient['subscribeMany']> {
  return (_relays, _filter, params: RelaySubscribeParams) => {
    const emitAfterMs = options.emitAfterMs ?? 5
    const timers: ReturnType<typeof setTimeout>[] = []
    timers.push(
      setTimeout(() => {
        for (const item of events) params.onevent?.(item)
        if (options.eoseAfterMs != null) {
          timers.push(setTimeout(() => params.oneose?.(), options.eoseAfterMs))
        }
      }, emitAfterMs),
    )
    return {
      close: () => {
        for (const timer of timers) clearTimeout(timer)
      },
    }
  }
}

describe('publishEvent', () => {
  it('awaits the promise array returned by pool.publish before reporting success', async () => {
    let settled = false
    let resolvePublish: ((reason: string) => void) | undefined
    const pool = mockPool({
      publish: () => [
        new Promise<string>((resolve) => {
          resolvePublish = resolve
        }),
      ],
    })

    const pending = publishEvent(event, ['wss://relay.example'], pool).then((result) => {
      settled = true
      return result
    })

    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(settled).toBe(false)
    expect(resolvePublish).toBeTypeOf('function')
    resolvePublish?.('stored')
    const result = await pending
    expect(settled).toBe(true)
    expect(result.ok).toEqual(['wss://relay.example'])
    expect(result.failed).toEqual([])
  })

  it('does not report a rejecting relay as ok and keeps the rejection reason', async () => {
    const pool = mockPool({
      publish: (relays) => relays.map(() => delayed('ok', 10, 'blocked: event too large')),
    })

    const result = await publishEvent(event, ['wss://relay.example'], pool)
    expect(result.ok).toEqual([])
    expect(result.failed).toEqual(['wss://relay.example'])
    expect(result.reasons['wss://relay.example']).toBe('blocked: event too large')
  })

  it('separates accepted and rejected relays when every publish finishes', async () => {
    const pool = mockPool({
      publish: (relays) =>
        relays.map((relay) =>
          relay.includes('nos.lol') ? delayed('ok', 5, new Error('blocked: pow required')) : delayed('ok', 40),
        ),
    })

    const result = await publishEvent(event, ['wss://relay.example', 'wss://nos.lol'], pool, 200)
    expect(result.ok).toEqual(['wss://relay.example'])
  })

  it('waits for a relay quorum instead of returning on the first accept', async () => {
    const pool = mockPool({
      publish: (relays) =>
        relays.map((relay) => (relay.includes('primal') ? delayed('ok', 20) : delayed('ok', 80))),
    })

    const started = Date.now()
    const result = await publishEvent(
      event,
      ['wss://relay.primal.net', 'wss://relay.example', 'wss://nos.lol'],
      pool,
      400,
    )
    expect(Date.now() - started).toBeGreaterThanOrEqual(70)
    expect(result.ok).toEqual(['wss://relay.primal.net', 'wss://relay.example', 'wss://nos.lol'])
  })

  it('still waits for the listing and v0.2 quorum when one of three relays hangs', async () => {
    const pool = mockPool({
      publish: (relays) =>
        relays.map((relay) =>
          relay.includes('nos.lol') ? new Promise<string>(() => {}) : delayed('ok', 20),
        ),
    })

    const started = Date.now()
    const pending = publishEvent(
      event,
      ['wss://relay.primal.net', 'wss://relay.example', 'wss://nos.lol'],
      pool,
      400,
    )
    await new Promise((resolve) => setTimeout(resolve, 120))
    let settled = false
    void pending.then(() => {
      settled = true
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(settled).toBe(false)
    const result = await pending
    expect(Date.now() - started).toBeGreaterThanOrEqual(350)
    expect(result.ok).toEqual(['wss://relay.primal.net', 'wss://relay.example'])
    expect(result.failed).toContain('wss://nos.lol')
  })

  it('returns after the quorum grace when extra relays hang', async () => {
    const pool = mockPool({
      publish: (relays) =>
        relays.map((relay) =>
          relay.includes('offchain') ? new Promise<string>(() => {}) : delayed('ok', 20),
        ),
    })

    const started = Date.now()
    const result = await publishEvent(
      event,
      ['wss://relay.primal.net', 'wss://relay.example', 'wss://nos.lol', 'wss://offchain.pub'],
      pool,
      2500,
    )
    expect(Date.now() - started).toBeGreaterThanOrEqual(20)
    expect(Date.now() - started).toBeLessThan(2000)
    expect(result.ok).toHaveLength(3)
    expect(result.ok).not.toContain('wss://offchain.pub')
  })

  it('retries a connection failure once after closing the stale relay socket', async () => {
    let attempts = 0
    const closed: string[] = []
    const pool = mockPool({
      publish: () => {
        attempts += 1
        if (attempts === 1) return [Promise.reject('connection failure: connection failed')]
        return [Promise.resolve('stored')]
      },
    })
    pool.close = (relays) => {
      closed.push(...relays)
    }

    const result = await publishEvent(event, ['wss://relay.example'], pool, 500)
    expect(attempts).toBe(2)
    expect(closed).toEqual(['wss://relay.example'])
    expect(result.ok).toEqual(['wss://relay.example'])
    expect(result.failed).toEqual([])
  })

  it('does not retry a protected-event rejection', async () => {
    let attempts = 0
    const pool = mockPool({
      publish: () => {
        attempts += 1
        return [Promise.reject('blocked: event marked as protected')]
      },
    })

    const result = await publishEvent(event, ['wss://relay.primal.net'], pool, 200)
    expect(attempts).toBe(1)
    expect(result.ok).toEqual([])
    expect(result.failed).toEqual(['wss://relay.primal.net'])
    expect(result.reasons['wss://relay.primal.net']).toBe('blocked: event marked as protected')
  })

  it('treats a hung publish as a failure instead of a false success', async () => {
    const pool = mockPool({
      publish: () => [new Promise<string>(() => {})],
    })
    const result = await publishEvent(event, ['wss://relay.example'], pool, 40)
    expect(result.ok).toEqual([])
    expect(result.failed).toEqual(['wss://relay.example'])
    expect(result.reasons['wss://relay.example']).toMatch(/timed out/)
  })

  it('refuses oversized listing events before contacting relays', async () => {
    const huge: NostrEvent = {
      ...event,
      tags: event.tags.map((tag) =>
        tag[0] === 'image' ? ['image', `data:image/jpeg;base64,${'A'.repeat(80_000)}`] : tag,
      ),
    }
    expect(listingFitsRelays(huge)).toBe(false)
    expect(listingEventByteLength(huge)).toBeGreaterThan(MAX_LISTING_EVENT_BYTES)
    expect(() => assertListingFitsRelays(huge)).toThrow(/too|bytes|photo/i)

    let published = false
    const pool = mockPool({
      publish: () => {
        published = true
        return [Promise.resolve('ok')]
      },
    })
    await expect(publishEvent(huge, ['wss://relay.example'], pool)).rejects.toThrow(/bytes/)
    expect(published).toBe(false)
  })
})

describe('publishV03Event', () => {
  const relays = ['wss://relay.primal.net', 'wss://relay.example', 'wss://nos.lol']

  it('returns once two relays accept, without waiting for a slow third relay', async () => {
    const pool = mockPool({
      publish: (targets) =>
        targets.map((relay) =>
          relay.includes('nos.lol') ? new Promise<string>(() => {}) : delayed('ok', 20),
        ),
    })
    const started = Date.now()
    const result = await publishV03Event(event, relays, pool, 2_000, { type: 'accept' })
    expect(Date.now() - started).toBeLessThan(500)
    expect(result.ok).toHaveLength(2)
    expect(result.ok).not.toContain('wss://nos.lol')
  })

  it('returns after one accept and a short grace when the other relays stay quiet', async () => {
    const pool = mockPool({
      publish: (targets) =>
        targets.map((relay) =>
          relay.includes('primal') ? delayed('ok', 20) : new Promise<string>(() => {}),
        ),
    })
    const started = Date.now()
    const result = await publishV03Event(event, relays, pool, 8_000, { type: 'lock' })
    const elapsed = Date.now() - started
    expect(elapsed).toBeGreaterThanOrEqual(2_900)
    expect(elapsed).toBeLessThan(5_000)
    expect(result.ok).toEqual(['wss://relay.primal.net'])
  })

  it('retries a slow relay in the background after the v0.3 send returns', async () => {
    let nosAttempts = 0
    const pool = mockPool({
      publish: (targets) =>
        targets.map((relay) => {
          if (!relay.includes('nos.lol')) return delayed('ok', 15)
          nosAttempts += 1
          if (nosAttempts === 1) return Promise.reject('connection failure: connection failed')
          return delayed('ok', 15)
        }),
    })
    const result = await publishV03Event(event, relays, pool, 2_000, { type: 'offer' })
    expect(result.ok).toHaveLength(2)
    await vi.waitFor(() => {
      expect(nosAttempts).toBeGreaterThanOrEqual(2)
    })
  })
})

describe('describeListingPublish', () => {
  it('never claims a listing is live when every relay failed', () => {
    const described = describeListingPublish(
      {
        ok: [],
        failed: ['wss://relay.damus.io', 'wss://nos.lol'],
        reasons: {
          'wss://relay.damus.io': 'blocked: pow required',
          'wss://nos.lol': 'connection failure',
        },
      },
      2,
    )
    expect(described.live).toBe(false)
    expect(described.message).not.toMatch(/listing is live/i)
    expect(described.message).toContain('relay.damus.io: blocked: pow required')
    expect(described.message).toContain('nos.lol: connection failure')
  })

  it('reports how many relays accepted the event', () => {
    const described = describeListingPublish(
      { ok: ['wss://relay.damus.io', 'wss://nos.lol'], failed: [], reasons: {} },
      4,
    )
    expect(described.live).toBe(true)
    expect(described.message).toContain('2 of 4 relays')
  })
})

describe('listing lookup', () => {
  it('queries relays by author and d tag from a pubkey:d share id', async () => {
    const seen: Filter[] = []
    const pool = mockPool({
      querySync: async (_relays, filter) => {
        seen.push(filter)
        return [event]
      },
    })

    const found = await fetchListingByShareId(`${listing.pubkey}:${listing.d}`, 500, ['wss://relay.example'], pool)
    expect(found?.d).toBe(listing.d)
    expect(found?.pubkey).toBe(listing.pubkey)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({
      kinds: [30402],
      authors: [listing.pubkey],
      '#d': [listing.d],
    })
  })

  it('queries relays by author and d tag from an naddr share id', async () => {
    const seen: Filter[] = []
    const pool = mockPool({
      querySync: async (_relays, filter) => {
        seen.push(filter)
        return [event]
      },
    })

    const found = await fetchListingByShareId(listing.naddr, 500, ['wss://relay.example'], pool)
    expect(found?.d).toBe(listing.d)
    expect(found?.pubkey).toBe(listing.pubkey)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({
      kinds: [30402],
      authors: [listing.pubkey],
      '#d': [listing.d],
    })
  })

  it('falls back to a d-tag query for older share links', async () => {
    const seen: Filter[] = []
    const pool = mockPool({
      querySync: async (_relays, filter) => {
        seen.push(filter)
        return [event]
      },
    })

    const found = await fetchListing(parseListingShareId(listing.d), 500, ['wss://relay.example'], pool)
    expect(found?.id).toBe(event.id)
    expect(seen[0]).toMatchObject({
      kinds: [30402],
      '#d': [listing.d],
      '#t': ['bfire'],
    })
  })

  it('returns null when relays do not have the listing', async () => {
    const pool = mockPool({
      querySync: async () => [],
    })
    await expect(fetchListingByShareId(listing.naddr, 200, ['wss://relay.example'], pool)).resolves.toBeNull()
  })

  it('does not discard a found listing when one relay stays slow until maxWait', async () => {
    const timeoutMs = 40
    const pool = mockPool({
      querySync: async (_relays, _filter, params) => {
        await delayed(null, params?.maxWait ?? timeoutMs)
        return [event]
      },
    })

    const found = await fetchListing(parseListingShareId(listing.naddr), timeoutMs, ['wss://relay.fast', 'wss://relay.slow'], pool)
    expect(found?.id).toBe(event.id)
  })

  it('keeps a listing from subscribeMany when a slow relay never sends EOSE', async () => {
    const timeoutMs = 50
    const pool = mockPool({
      querySync: async () => {
        throw new Error('querySync should not run when subscribeMany is available')
      },
      subscribeMany: subscribeWithEvents([event]),
    })

    const found = await fetchListing(
      parseListingShareId(listing.naddr),
      timeoutMs,
      ['wss://relay.fast', 'wss://relay.slow'],
      pool,
    )
    expect(found?.id).toBe(event.id)
  })
})

describe('relay query timeouts', () => {
  it('returns listings from querySync even when a slow relay resolves at maxWait', async () => {
    const timeoutMs = 40
    const pool = mockPool({
      querySync: async (_relays, _filter, params) => {
        await delayed(null, params?.maxWait ?? timeoutMs)
        return [event, otherEvent]
      },
    })

    const started = Date.now()
    const listings = await fetchListings(timeoutMs, ['wss://relay.fast', 'wss://relay.slow'], pool)
    expect(Date.now() - started).toBeLessThan(timeoutMs + 400)
    expect(listings.map((item) => item.id).sort()).toEqual([event.id, otherEvent.id].sort())
  })

  it('returns listings already received from subscribeMany when a slow relay stalls past timeoutMs', async () => {
    const timeoutMs = 50
    const pool = mockPool({
      querySync: async () => {
        throw new Error('querySync should not run when subscribeMany is available')
      },
      subscribeMany: subscribeWithEvents([event, otherEvent]),
    })

    const listings = await fetchListings(timeoutMs, ['wss://relay.fast', 'wss://relay.slow'], pool)
    expect(listings.map((item) => item.id).sort()).toEqual([event.id, otherEvent.id].sort())
  })

  it('settles fetchListings early after subscribeMany EOSE from responsive relays', async () => {
    const timeoutMs = 400
    const pool = mockPool({
      querySync: async () => [],
      subscribeMany: subscribeWithEvents([event], { eoseAfterMs: 10 }),
    })

    const started = Date.now()
    const listings = await fetchListings(timeoutMs, ['wss://relay.fast', 'wss://relay.slow'], pool)
    expect(Date.now() - started).toBeLessThan(200)
    expect(listings).toHaveLength(1)
    expect(listings[0]?.id).toBe(event.id)
  })

  it('keeps queryEvents results from querySync when a slow relay resolves at maxWait', async () => {
    const timeoutMs = 40
    const pool = mockPool({
      querySync: async (_relays, _filter, params) => {
        await delayed(null, params?.maxWait ?? timeoutMs)
        return [event]
      },
    })

    const events = await queryEvents({ kinds: [30402] }, timeoutMs, ['wss://relay.fast', 'wss://relay.slow'], pool)
    expect(events.map((item) => item.id)).toEqual([event.id])
  })

  it('keeps queryEvents results from subscribeMany when a slow relay stalls past timeoutMs', async () => {
    const timeoutMs = 50
    const pool = mockPool({
      querySync: async () => {
        throw new Error('querySync should not run when subscribeMany is available')
      },
      subscribeMany: subscribeWithEvents([event]),
    })

    const events = await queryEvents({ kinds: [30402] }, timeoutMs, ['wss://relay.fast', 'wss://relay.slow'], pool)
    expect(events.map((item) => item.id)).toEqual([event.id])
  })
})

describe('listing fetch observer', () => {
  it('keeps the same subscribe call and waits for EOSE while surfacing events early', async () => {
    const calls: Array<{ relays: string[]; filter: Filter; maxWait?: number }> = []
    const seen: string[] = []
    let finishEose: (() => void) | undefined
    const pool = mockPool({
      querySync: async () => {
        throw new Error('querySync should not run when subscribeMany is available')
      },
      subscribeMany: (relays, filter, params) => {
        calls.push({ relays, filter, maxWait: params.maxWait })
        params.onevent?.(event)
        params.receivedEvent?.({ url: relays[0]! }, event.id)
        finishEose = () => params.oneose?.()
        return { close: () => {} }
      },
    })

    const pending = fetchListings(400, ['wss://relay.fast', 'wss://relay.slow'], pool, {
      onEvent: (item) => seen.push(item.id),
    })
    await delayed(null, 20)
    expect(seen).toEqual([event.id])
    expect(calls).toHaveLength(1)
    expect(calls[0]?.relays).toEqual(['wss://relay.fast', 'wss://relay.slow'])
    expect(calls[0]?.filter).toEqual({ kinds: [LISTING_KIND], '#t': listingFeedTags(), limit: 80 })
    expect(calls[0]?.maxWait).toBe(400)

    let settled = false
    void pending.then(() => {
      settled = true
    })
    await delayed(null, 20)
    expect(settled).toBe(false)

    finishEose?.()
    const listings = await pending
    expect(listings).toHaveLength(1)
    expect(listings[0]?.id).toBe(event.id)
  })

  it('reports a timeout without changing the listing filter or timeout', async () => {
    const timeoutMs = 40
    let settled: { timedOut: boolean; eventCount: number } | undefined
    const pool = mockPool({
      querySync: async () => {
        throw new Error('querySync should not run when subscribeMany is available')
      },
      subscribeMany: (_relays, filter, params) => {
        expect(filter).toEqual({ kinds: [LISTING_KIND], '#t': listingFeedTags(), limit: 80 })
        expect(params.maxWait).toBe(timeoutMs)
        return { close: () => {} }
      },
    })

    const listings = await fetchListings(timeoutMs, ['wss://relay.fast', 'wss://relay.slow'], pool, {
      onSettled: (info) => {
        settled = info
      },
    })
    expect(listings).toEqual([])
    expect(settled?.timedOut).toBe(true)
    expect(settled?.eventCount).toBe(0)
  })

  it('keeps publish results the same when a relay observer is attached', async () => {
    const relays = ['wss://relay.one', 'wss://relay.two', 'wss://relay.three']
    const seen: Array<{ relay: string; ok: boolean }> = []
    const pool = mockPool({
      publish: (targets) => targets.map(async (relay) => relay),
    })

    const withoutObserver = await publishEvent(event, relays, pool, 200)
    const withObserver = await publishEvent(event, relays, pool, 200, {
      onRelay: (relay, ok) => seen.push({ relay, ok }),
    })
    expect(withObserver.ok.sort()).toEqual(withoutObserver.ok.sort())
    expect(withObserver.failed).toEqual(withoutObserver.failed)
    expect(seen).toHaveLength(3)
    expect(seen.every((item) => item.ok)).toBe(true)
  })

  it('keeps v0.3 publish timing when a relay observer reads each result', async () => {
    const relays = ['wss://relay.primal.net', 'wss://relay.example', 'wss://nos.lol']
    const seen: string[] = []
    const pool = mockPool({
      publish: (targets) =>
        targets.map((relay) =>
          relay.includes('nos.lol') ? new Promise<string>(() => {}) : delayed('ok', 20),
        ),
    })
    const started = Date.now()
    const result = await publishV03Event(event, relays, pool, 2_000, { type: 'accept' }, {
      onRelay: (relay, ok) => {
        if (ok) seen.push(relay)
      },
    })
    expect(Date.now() - started).toBeLessThan(500)
    expect(result.ok).toHaveLength(2)
    expect(seen.sort()).toEqual(result.ok.sort())
  })
})

describe('share links and photo size', () => {
  it('builds share paths from the listing pubkey and d tag', () => {
    expect(listingSharePath(listing)).toBe(`/l/${listing.pubkey}/${encodeURIComponent(listing.d)}`)
    expect(parseListingShareId(listing.naddr)).toEqual({
      pubkey: listing.pubkey,
      identifier: listing.d,
    })
    expect(parseListingShareId(`${listing.pubkey}:${listing.d}`)).toEqual({
      pubkey: listing.pubkey,
      identifier: listing.d,
    })
  })

  it('keeps sample listings and the photo budget inside the relay size cap', () => {
    expect(listingFitsRelays(event)).toBe(true)
    expect(listingEventByteLength(event)).toBeLessThan(MAX_LISTING_EVENT_BYTES)
    expect(MAX_LISTING_PHOTO_BYTES).toBeLessThan(MAX_LISTING_EVENT_BYTES)
    expect(listingPhotoFits('/listings/camera.svg')).toBe(true)
    expect(listingPhotoFits(`data:image/jpeg;base64,${'A'.repeat(MAX_LISTING_PHOTO_BYTES * 2)}`)).toBe(false)
  })
})
