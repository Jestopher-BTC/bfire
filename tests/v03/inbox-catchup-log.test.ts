/**
 * The laptop log line `catch-up wraps 0 deep true` is the v0.2 trade-key walk.
 * v0.3 inbox catch-up has to leave its own log, or wraps 0 cannot say whether
 * the buyer missed a seller reply.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Filter } from 'nostr-tools'
import { exportDiagnosticLog, resetDiagLogForTests, setDiagEnabled } from '../../src/lib/diagLog'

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
})

describe('v0.3 inbox catch-up log', () => {
  it('logs inbox catch-up separately from the v0.2 trade wrap walk', async () => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: memoryStorage(),
    })
    resetDiagLogForTests()
    setDiagEnabled(true)

    const queries: Filter[] = []
    vi.resetModules()
    vi.doMock('../../src/nostr/relays', () => ({
      publishEvent: async () => ({ ok: ['wss://relay.example'], failed: [], reasons: {} }),
      subscribeEvents: () => ({ close: () => undefined }),
      queryEvents: async (filter: Filter) => {
        queries.push(filter)
        return [{ id: 'cd'.repeat(32), tags: [['p', inbox]] }] as never
      },
      onRelayReconnect: () => () => undefined,
    }))

    const { runDesk } = await import('../../src/state/v03/browser')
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
    })
    stop()

    const logged = exportDiagnosticLog().entries.filter((entry) => entry.event === 'v03-catch-up')
    expect(logged.length).toBeGreaterThan(0)
    expect(logged[0]?.data).toMatchObject({ wraps: 1, inboxes: 1, typeCounts: { accept: 1 } })
    expect(logged[0]?.data).not.toHaveProperty('types')
    expect(typeof logged[0]?.data?.tabId).toBe('string')
    expect(JSON.stringify(logged)).not.toContain(inbox)
    expect(exportDiagnosticLog().entries.some((entry) => entry.event === 'catch-up')).toBe(false)
  })
})
