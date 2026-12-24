import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SimplePool } from 'nostr-tools/pool'
import type { Event as NostrEvent } from 'nostr-tools'
import { sampleListings } from '../src/sandbox/samples'

const listingEvent = sampleListings()[0].event

type Listener = () => void

function createDom() {
  const documentListeners = new Map<string, Set<Listener>>()
  const windowListeners = new Map<string, Set<Listener>>()
  const document = {
    visibilityState: 'visible' as DocumentVisibilityState,
    addEventListener(type: string, listener: Listener) {
      const set = documentListeners.get(type) ?? new Set<Listener>()
      set.add(listener)
      documentListeners.set(type, set)
    },
    dispatch(type: string) {
      for (const listener of documentListeners.get(type) ?? []) listener()
    },
  }
  const window = {
    addEventListener(type: string, listener: Listener) {
      const set = windowListeners.get(type) ?? new Set<Listener>()
      set.add(listener)
      windowListeners.set(type, set)
    },
    dispatch(type: string) {
      for (const listener of windowListeners.get(type) ?? []) listener()
    },
  }
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: window })
  return { document, window }
}

describe('relay resume handling', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('does not destroy the relay pool or drop in-flight queries on tab visibilitychange', async () => {
    const { document, window } = createDom()
    const subscribeSpy = vi.spyOn(SimplePool.prototype, 'subscribeMany').mockReturnValue({
      close() {},
    } as never)

    const relays = await import('../src/nostr/relays')
    const pool = relays.currentRelayPool()
    const destroy = vi.spyOn(pool, 'destroy')

    let finishQuery: (() => void) | undefined
    const pending = relays.fetchListings(400, ['wss://relay.example'], {
      publish: () => {
        throw new Error('publish should not be called')
      },
      querySync: async () => [],
      subscribeMany: (_relays, _filter, params) => {
        finishQuery = () => {
          params.onevent?.(listingEvent as NostrEvent)
          params.oneose?.()
        }
        return { close() {} }
      },
    })

    await Promise.resolve()
    expect(relays.relayQueriesInFlight()).toBeGreaterThan(0)

    document.visibilityState = 'hidden'
    document.dispatch('visibilitychange')
    document.visibilityState = 'visible'
    document.dispatch('visibilitychange')
    window.dispatch('pageshow')

    expect(destroy).not.toHaveBeenCalled()
    expect(relays.currentRelayPool()).toBe(pool)

    finishQuery?.()
    const listings = await pending
    expect(listings.map((item) => item.id)).toEqual([listingEvent.id])
    expect(relays.relayQueriesInFlight()).toBe(0)
    subscribeSpy.mockRestore()
  })

  it('reopens tracked subscriptions if resetRelayConnections is called explicitly', async () => {
    createDom()
    const closes: Array<ReturnType<typeof vi.fn>> = []
    const subscribeSpy = vi.spyOn(SimplePool.prototype, 'subscribeMany').mockImplementation(() => {
      const close = vi.fn()
      closes.push(close)
      return { close } as never
    })

    const relays = await import('../src/nostr/relays')
    const firstPool = relays.currentRelayPool()
    const sub = relays.subscribeEvents({ kinds: [1059] }, () => {})
    expect(subscribeSpy).toHaveBeenCalledTimes(1)

    relays.resetRelayConnections()
    expect(relays.currentRelayPool()).not.toBe(firstPool)
    expect(subscribeSpy.mock.calls.length).toBeGreaterThanOrEqual(2)

    sub.close()
    subscribeSpy.mockRestore()
  })
})
