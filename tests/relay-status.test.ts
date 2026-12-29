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
    const { relayStatusLookupKeys, relayConnected, shouldResetDisconnectedPool } = await import('../src/nostr/relayStatus')
    expect(relayStatusLookupKeys('wss://relay.primal.net')).toContain('wss://relay.primal.net/')
    expect(new URL('wss://relay.primal.net').toString()).toBe('wss://relay.primal.net/')

    const status = new Map(DEFAULT_RELAYS.map((url) => [`${url}/`, true]))
    expect(DEFAULT_RELAYS.every((url) => relayConnected(status, url))).toBe(true)
    expect(shouldResetDisconnectedPool(status, [...DEFAULT_RELAYS])).toBe(false)
  })

  it('resets the pool only when every configured relay is actually down', async () => {
    const { shouldResetDisconnectedPool } = await import('../src/nostr/relayStatus')
    const down = new Map(DEFAULT_RELAYS.map((url) => [`${url}/`, false]))
    expect(shouldResetDisconnectedPool(down, [...DEFAULT_RELAYS])).toBe(true)
    expect(shouldResetDisconnectedPool(new Map(), [...DEFAULT_RELAYS])).toBe(false)

    const oneUp = new Map(DEFAULT_RELAYS.map((url, index) => [`${url}/`, index === 0]))
    expect(shouldResetDisconnectedPool(oneUp, [...DEFAULT_RELAYS])).toBe(false)
  })

  it('records delivery from publish acks, not from the connection snapshot', async () => {
    const { deliveryLabel, markTradeDeliveryResult, markTradeDeliverySending } = await import('../src/protocol/tradeOutbox')
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: memoryStorage(),
    })
    markTradeDeliverySending({
      rumorId: 'rumor-ack',
      tradeId: 'trade_ack',
      type: 'trade.split_propose',
      seq: 9,
    })
    const delivered = markTradeDeliveryResult('rumor-ack', { okCount: 4, relayCount: 5 })
    expect(delivered?.status).toBe('delivered')
    expect(deliveryLabel(delivered)).toBe('Delivered to 4 relays')

    markTradeDeliverySending({
      rumorId: 'rumor-miss',
      tradeId: 'trade_ack',
      type: 'trade.split_propose',
      seq: 10,
    })
    const failed = markTradeDeliveryResult('rumor-miss', { okCount: 0, relayCount: 5 })
    expect(failed?.status).toBe('failed')
    expect(deliveryLabel(failed)).toBe('Not delivered, retry')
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
