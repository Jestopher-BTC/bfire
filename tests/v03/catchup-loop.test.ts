/**
 * Catch-up must log type counts, stay quiet while nothing changes, and keep
 * one timer if runDesk starts again after reload, restore, or reconnect.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Filter } from 'nostr-tools'
import { resetDiagLogForTests, setDiagEnabled } from '../../src/lib/diagLog'
import { resetTabIdForTests } from '../../src/lib/tabId'

function memoryStorage() {
  const store = new Map<string, string>()
  return {
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null
    },
    setItem(key: string, value: string) {
      store.set(key, String(value))
    },
    removeItem(key: string) {
      store.delete(key)
    },
    clear() {
      store.clear()
    },
  }
}

afterEach(() => {
  vi.doUnmock('../../src/nostr/relays')
  vi.resetModules()
  vi.useRealTimers()
  resetDiagLogForTests()
  resetTabIdForTests()
})

describe('v0.3 catch-up loop', () => {
  it('logs type counts once, then stays quiet until the counts change', async () => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: memoryStorage(),
    })
    resetDiagLogForTests()
    setDiagEnabled(true)

    let wraps = 1
    const queries: Filter[] = []
    vi.resetModules()
    vi.doMock('../../src/nostr/relays', () => ({
      publishEvent: async () => ({ ok: ['wss://relay.example'], failed: [], reasons: {} }),
      subscribeEvents: () => ({ close: () => undefined }),
      queryEvents: async (filter: Filter) => {
        queries.push(filter)
        return Array.from({ length: wraps }, (_, i) => ({ id: `${i}`.padStart(64, 'a'), tags: [['p', inbox]] })) as never
      },
      onRelayReconnect: () => () => undefined,
    }))

    const { runDesk } = await import('../../src/state/v03/browser')
    const diag = await import('../../src/lib/diagLog')
    diag.resetDiagLogForTests()
    diag.setDiagEnabled(true)
    const inbox = 'ab'.repeat(32)
    const desk = {
      inboxes: async () => [{ key: inbox, relays: ['wss://relay.example'] }],
      restoring: async () => false,
      receive: async () => null,
      wrapType: async () => 'accept',
      tick: async () => {},
    }

    const stop = runDesk(desk as never)
    await vi.waitFor(() => {
      expect(queries.length).toBeGreaterThan(0)
      expect(diag.exportDiagnosticLog().entries.filter((entry) => entry.event === 'v03-catch-up')).toHaveLength(1)
    }, { timeout: 3_000 })
    await new Promise((resolve) => setTimeout(resolve, 5_500))
    expect(diag.exportDiagnosticLog().entries.filter((entry) => entry.event === 'v03-catch-up')).toHaveLength(1)

    wraps = 2
    await vi.waitFor(() => {
      expect(diag.exportDiagnosticLog().entries.filter((entry) => entry.event === 'v03-catch-up').length).toBeGreaterThan(1)
    }, { timeout: 8_000 })
    const logged = diag.exportDiagnosticLog().entries.filter((entry) => entry.event === 'v03-catch-up')
    expect(logged.at(-1)?.data).toMatchObject({ wraps: 2, typeCounts: { accept: 2 } })
    stop()
  }, 20_000)

  it('stops the previous desk loop when runDesk starts again', async () => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: memoryStorage(),
    })
    const intervals: Array<ReturnType<typeof setInterval>> = []
    const realSetInterval = globalThis.setInterval
    vi.spyOn(globalThis, 'setInterval').mockImplementation(((handler: TimerHandler, timeout?: number) => {
      const id = realSetInterval(handler, timeout)
      intervals.push(id)
      return id
    }) as typeof setInterval)

    vi.resetModules()
    vi.doMock('../../src/nostr/relays', () => ({
      publishEvent: async () => ({ ok: ['wss://relay.example'], failed: [], reasons: {} }),
      subscribeEvents: () => ({ close: () => undefined }),
      queryEvents: async () => [],
      onRelayReconnect: () => () => undefined,
    }))
    const { runDesk } = await import('../../src/state/v03/browser')
    const desk = {
      inboxes: async () => [],
      restoring: async () => false,
      receive: async () => null,
      tick: async () => {},
    }
    const first = runDesk(desk as never)
    const second = runDesk(desk as never)
    expect(intervals.length).toBe(2)
    first()
    second()
    vi.restoreAllMocks()
  })
})
