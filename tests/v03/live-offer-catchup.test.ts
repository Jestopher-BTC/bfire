/**
 * Live Mutinynet repro: a v0.3 offer wrap from the buyer must reach the seller
 * through catch-up after the phone was asleep, including a NIP-59 created_at
 * up to 2 days in the past. A last-seen `since` cursor would miss that wrap.
 */
import { matchFilter, type Event as NostrEvent, type Filter } from 'nostr-tools'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { openTradeRumor, openTradeWrap } from '../../src/protocol/v03/transport'
import { PACKAGE2_EXTENSIONS } from '../../src/protocol/v03/ext'
import { Table } from './desks'
import { NOW, makeWorld, type World } from './world'

const HISTORY_SEC = 14 * 86_400
const TWO_DAYS = 2 * 86_400

let w: World
beforeAll(async () => {
  w = await makeWorld()
})
afterEach(() => {
  vi.doUnmock('../../src/nostr/relays')
  vi.resetModules()
  vi.useRealTimers()
})

function sellerInboxFilter(key: string, nowSec: number, restoring = false): Filter {
  const since = restoring ? undefined : nowSec - HISTORY_SEC
  return { kinds: [1059], '#p': [key], ...(since === undefined ? {} : { since }) }
}

describe('v0.3 offer wrap through the seller catch-up path', () => {
  it('unwraps a real buyer offer that the seller inbox filter returns, including a 2-day backdate', async () => {
    const t = new Table(w)
    t.buyer.extra = { extensions: PACKAGE2_EXTENSIONS }
    t.seller.extra = { extensions: PACKAGE2_EXTENSIONS }
    t.buyer.restart()
    t.seller.restart()
    await t.seller.desk.addListing(t.listing)
    await t.buyer.desk.offer(t.listing, t.terms())
    const published = t.published
    expect(published.length).toBeGreaterThan(0)

    const listingKey = t.seller.desk.listingKey('bitaxe')
    const sellerInboxes = await t.seller.desk.inboxes()
    expect(sellerInboxes.some((inbox) => inbox.key === listingKey)).toBe(true)

    const offerWraps = published.filter((wrap) => wrap.tags.some((tag) => tag[0] === 'p' && tag[1] === listingKey))
    expect(offerWraps.length).toBeGreaterThan(0)

    const filter = sellerInboxFilter(listingKey, NOW)
    const v02Filter: Filter = { kinds: [1059], '#p': [t.seller.me.tradeKey], limit: 500 }

    for (const wrap of offerWraps) {
      expect(wrap.kind).toBe(1059)
      expect(wrap.created_at).toBeGreaterThanOrEqual(NOW - TWO_DAYS)
      expect(wrap.created_at).toBeLessThanOrEqual(NOW)
      expect(matchFilter(filter, wrap), `seller filter missed wrap created_at=${wrap.created_at}`).toBe(true)
      expect(matchFilter(v02Filter, wrap), 'v0.2 catch-up looks up a different key than the v0.3 listing').toBe(false)
      expect(openTradeWrap(wrap, t.seller.keys.secret('listing/bitaxe'), listingKey)?.type).toBe('offer')
      expect(openTradeRumor(wrap, t.seller.keys.secret('listing/bitaxe'), listingKey)).not.toBeNull()
    }

    const received = await t.seller.desk.receive(offerWraps[0]!)
    expect(received).toBeTruthy()
    expect(await t.seller.state()).toBe('offered')
  })

  it('still matches after resume when the wrap created_at is two days behind last-seen', async () => {
    const t = new Table(w)
    await t.seller.desk.addListing(t.listing)
    await t.buyer.desk.offer(t.listing, t.terms())
    const listingKey = t.seller.desk.listingKey('bitaxe')
    const wrap = t.published.find((item) => item.tags[0]?.[1] === listingKey)
    expect(wrap).toBeTruthy()
    const backdated = { ...wrap!, created_at: NOW - TWO_DAYS }
    const lastSeen = NOW
    const resumeSinceLastSeen: Filter = { kinds: [1059], '#p': [listingKey], since: lastSeen }
    expect(matchFilter(resumeSinceLastSeen, backdated), 'a last-seen since cursor drops NIP-59 backdated wraps').toBe(false)
    expect(matchFilter(sellerInboxFilter(listingKey, NOW), backdated)).toBe(true)
    expect(openTradeWrap(wrap!, t.seller.keys.secret('listing/bitaxe'), listingKey)?.type).toBe('offer')
  })

  it('finds a wrap that arrived while the seller was asleep, even if the live subscription missed it', async () => {
    const stored: NostrEvent[] = []
    const queries: Filter[] = []
    vi.resetModules()
    vi.doMock('../../src/nostr/relays', () => ({
      publishEvent: async () => ({ ok: ['wss://seller.example.com'], failed: [], reasons: {} }),
      subscribeEvents: () => ({ close: () => undefined }),
      queryEvents: async (filter: Filter) => {
        queries.push(filter)
        return stored.filter((wrap) => matchFilter(filter, wrap))
      },
      onRelayReconnect: () => () => undefined,
    }))

    const { runDesk } = await import('../../src/state/v03/browser')
    const t = new Table(w)
    t.buyer.extra = { extensions: PACKAGE2_EXTENSIONS }
    t.seller.extra = { extensions: PACKAGE2_EXTENSIONS }
    t.buyer.restart()
    t.seller.restart()
    await t.seller.desk.addListing(t.listing)
    await t.buyer.desk.offer(t.listing, t.terms())
    const listingKey = t.seller.desk.listingKey('bitaxe')
    const offer = t.published.find((wrap) => wrap.tags[0]?.[1] === listingKey)
    expect(offer).toBeTruthy()
    stored.push({ ...offer!, created_at: NOW - TWO_DAYS })

    const stop = runDesk(t.seller.desk)
    await vi.waitFor(async () => {
      expect(await t.seller.state()).toBe('offered')
    })
    expect(queries.length).toBeGreaterThan(0)
    expect(queries.every((filter) => filter.since == null || filter.since <= NOW - TWO_DAYS)).toBe(true)
    stop()
  })
})
