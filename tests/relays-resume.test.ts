import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SimplePool } from 'nostr-tools/pool'

type Listener = (event?: { persisted?: boolean }) => void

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
    dispatch(type: string, event?: { persisted?: boolean }) {
      for (const listener of windowListeners.get(type) ?? []) listener(event)
    },
  }
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: window })
  return { document, window }
}

describe('relay resume handling', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.spyOn(SimplePool.prototype, 'ensureRelay').mockResolvedValue({} as never)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('resets stale relay connections when a hidden tab becomes visible again', async () => {
    vi.useFakeTimers()
    const { document } = createDom()
    const subscribeSpy = vi.spyOn(SimplePool.prototype, 'subscribeMany').mockReturnValue({
      close() {},
    } as never)

    const relays = await import('../src/nostr/relays')
    const pool = relays.currentRelayPool()
    const destroy = vi.spyOn(pool, 'destroy')
    const reasons: string[] = []
    const stop = relays.onRelayReconnect((reason) => {
      reasons.push(reason)
    })

    document.visibilityState = 'hidden'
    document.dispatch('visibilitychange')
    vi.advanceTimersByTime(relays.RELAY_RESUME_RESET_MS)
    document.visibilityState = 'visible'
    document.dispatch('visibilitychange')

    expect(destroy).toHaveBeenCalled()
    expect(relays.currentRelayPool()).not.toBe(pool)
    expect(reasons).toContain('reset')
    stop()
    subscribeSpy.mockRestore()
  })

  it('does not reset healthy relay connections when the tab only flickers hidden', async () => {
    const { document } = createDom()
    const relays = await import('../src/nostr/relays')
    const pool = relays.currentRelayPool()
    const reasons: string[] = []
    const stop = relays.onRelayReconnect((reason) => {
      reasons.push(reason)
    })

    document.visibilityState = 'hidden'
    document.dispatch('visibilitychange')
    document.visibilityState = 'visible'
    document.dispatch('visibilitychange')
    document.visibilityState = 'hidden'
    document.dispatch('visibilitychange')
    document.visibilityState = 'visible'
    document.dispatch('visibilitychange')

    expect(relays.currentRelayPool()).toBe(pool)
    expect(reasons).toEqual([])
    stop()
  })

  it('does not reset healthy relay connections on the first pageshow', async () => {
    const { window } = createDom()
    const relays = await import('../src/nostr/relays')
    const pool = relays.currentRelayPool()
    window.dispatch('pageshow', { persisted: false })
    expect(relays.currentRelayPool()).toBe(pool)
  })

  it('resets stale relay connections when a mobile page is restored from the background', async () => {
    const { window } = createDom()
    const relays = await import('../src/nostr/relays')
    const pool = relays.currentRelayPool()
    window.dispatch('pageshow', { persisted: true })
    expect(relays.currentRelayPool()).not.toBe(pool)
  })

  it('resets stale relay connections when the browser comes back online', async () => {
    const { window } = createDom()
    const relays = await import('../src/nostr/relays')
    const pool = relays.currentRelayPool()
    window.dispatch('online')
    expect(relays.currentRelayPool()).not.toBe(pool)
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
