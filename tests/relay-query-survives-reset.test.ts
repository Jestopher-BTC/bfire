import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Event as NostrEvent, Filter } from 'nostr-tools'

import { sampleListings } from '../src/sandbox/samples'

const listing = sampleListings()[0]!.event

describe('in-flight relay queries survive a reconnect', () => {
  beforeEach(() => {
    vi.resetModules()
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('does not treat a reset as a final empty listing fetch', async () => {
    const { SimplePool } = await import('nostr-tools/pool')
    let generation = 0
    vi.spyOn(SimplePool.prototype, 'ensureRelay').mockResolvedValue({} as never)
    vi.spyOn(SimplePool.prototype, 'subscribeMany').mockImplementation((_relays, _filter, params) => {
      const mine = generation
      const timer = setTimeout(() => {
        if (mine !== generation) return
        params.onevent?.(listing)
        params.oneose?.()
      }, 40)
      return {
        close: () => {
          clearTimeout(timer)
          params.onclose?.([{ url: 'wss://relay.primal.net', reason: 'relay connections reset' }])
        },
      } as never
    })

    const relays = await import('../src/nostr/relays')
    const pending = relays.fetchListings(400, ['wss://relay.primal.net'])
    await new Promise((resolve) => setTimeout(resolve, 10))
    generation += 1
    relays.resetRelayConnections()
    const found = await pending
    expect(found.map((item) => item.id)).toContain(listing.id)
    expect(found.length).toBeGreaterThan(0)
  })

  it('reissues a one-shot queryEvents catch-up after reset instead of returning wraps 0', async () => {
    const { SimplePool } = await import('nostr-tools/pool')
    const wrap: NostrEvent = {
      id: 'ab'.repeat(32),
      pubkey: 'cd'.repeat(32),
      created_at: Math.floor(Date.now() / 1000) - 2 * 86_400,
      kind: 1059,
      tags: [['p', 'ef'.repeat(32)]],
      content: 'cipher',
      sig: '11'.repeat(64),
    }
    let generation = 0
    vi.spyOn(SimplePool.prototype, 'ensureRelay').mockResolvedValue({} as never)
    vi.spyOn(SimplePool.prototype, 'subscribeMany').mockImplementation((_relays, filter: Filter, params) => {
      const mine = generation
      const timer = setTimeout(() => {
        if (mine !== generation) return
        if (filter.kinds?.includes(1059)) params.onevent?.(wrap)
        params.oneose?.()
      }, 40)
      return {
        close: () => {
          clearTimeout(timer)
          params.onclose?.([{ url: 'wss://relay.primal.net', reason: 'relay connections reset' }])
        },
      } as never
    })

    const relays = await import('../src/nostr/relays')
    const pending = relays.queryEvents({ kinds: [1059], '#p': ['ef'.repeat(32)] }, 400, ['wss://relay.primal.net'])
    await new Promise((resolve) => setTimeout(resolve, 10))
    generation += 1
    relays.resetRelayConnections()
    await expect(pending).resolves.toEqual([wrap])
  })

  it('does not reset healthy sockets on a pageshow that is not a background resume', async () => {
    const windowListeners = new Map<string, Set<(event?: { persisted?: boolean }) => void>>()
    const document = {
      visibilityState: 'visible' as DocumentVisibilityState,
      addEventListener() {},
    }
    const window = {
      addEventListener(type: string, listener: (event?: { persisted?: boolean }) => void) {
        const set = windowListeners.get(type) ?? new Set()
        set.add(listener)
        windowListeners.set(type, set)
      },
      dispatch(type: string, event?: { persisted?: boolean }) {
        for (const listener of windowListeners.get(type) ?? []) listener(event)
      },
    }
    Object.defineProperty(globalThis, 'document', { configurable: true, value: document })
    Object.defineProperty(globalThis, 'window', { configurable: true, value: window })

    const { SimplePool } = await import('nostr-tools/pool')
    vi.spyOn(SimplePool.prototype, 'ensureRelay').mockResolvedValue({} as never)
    const relays = await import('../src/nostr/relays')
    const pool = relays.currentRelayPool()
    window.dispatch('pageshow', { persisted: false })
    expect(relays.currentRelayPool()).toBe(pool)
  })
})
