import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SimplePool } from 'nostr-tools/pool'
import { DEFAULT_RELAYS } from '../src/protocol/constants'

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

describe('relay status lookup', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('matches nostr-tools pool keys that include a trailing slash', async () => {
    const { relayStatusLookupKeys } = await import('../src/lib/protocolSyncLog')
    expect(relayStatusLookupKeys('wss://relay.primal.net')).toContain('wss://relay.primal.net/')
    expect(new URL('wss://relay.primal.net').toString()).toBe('wss://relay.primal.net/')
  })

  it('reports a relay connected when the pool key has a trailing slash', async () => {
    const relays = await import('../src/nostr/relays')
    const { relayConnectionSnapshot } = await import('../src/lib/protocolSyncLog')
    const status = new Map(DEFAULT_RELAYS.map((url) => [`${url}/`, true]))
    vi.spyOn(relays.currentRelayPool(), 'listConnectionStatus').mockReturnValue(status)

    const snapshot = relayConnectionSnapshot()
    expect(snapshot).toHaveLength(DEFAULT_RELAYS.length)
    expect(snapshot.every((relay) => relay.connected)).toBe(true)
    expect(snapshot.every((relay) => relay.lastError === '')).toBe(true)
  })

  it('keeps the last connection error on a relay that is not connected', async () => {
    const relays = await import('../src/nostr/relays')
    const { relayConnectionSnapshot } = await import('../src/lib/protocolSyncLog')
    vi.spyOn(relays.currentRelayPool(), 'listConnectionStatus').mockReturnValue(new Map())
    vi.spyOn(relays.currentRelayPool(), 'ensureRelay').mockRejectedValue(new Error('timed out'))

    relays.ensureRelayConnections(['wss://nos.lol'])
    await vi.waitFor(() => {
      expect(relays.relayLastError('wss://nos.lol')).toBe('timed out')
    })

    const snapshot = relayConnectionSnapshot(['wss://nos.lol'])
    expect(snapshot).toEqual([
      { url: 'wss://nos.lol', connected: false, lastError: 'timed out' },
    ])
  })
})

describe('relay startup and persisted backoff', () => {
  beforeEach(() => {
    vi.resetModules()
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: memoryStorage(),
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('clears a stored backoff and still opens relays after a restart', async () => {
    localStorage.setItem(
      'bfire:relayBackoff',
      JSON.stringify({ until: Date.now() + 60 * 60 * 1000, failures: 12 }),
    )
    const ensure = vi.spyOn(SimplePool.prototype, 'ensureRelay').mockResolvedValue({} as never)
    const relays = await import('../src/nostr/relays')

    relays.ensureRelayConnections()

    expect(localStorage.getItem('bfire:relayBackoff')).toBeNull()
    expect(ensure).toHaveBeenCalled()
    expect(ensure.mock.calls.map((call) => call[0])).toEqual(expect.arrayContaining([...DEFAULT_RELAYS]))
  })

  it('opens the relay pool again when connections are reset on resume', async () => {
    const ensure = vi.spyOn(SimplePool.prototype, 'ensureRelay').mockResolvedValue({} as never)
    const relays = await import('../src/nostr/relays')
    ensure.mockClear()

    relays.resetRelayConnections()

    expect(ensure).toHaveBeenCalled()
    expect(ensure.mock.calls.map((call) => String(call[0]).replace(/\/$/, ''))).toEqual(
      expect.arrayContaining([...DEFAULT_RELAYS]),
    )
  })
})
