import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DIAG_LOG_KEY,
  DIAG_MAX_ENTRIES,
  DIAG_SETTINGS_KEY,
  clearDiagnosticLog,
  diagLog,
  exportDiagnosticLog,
  flushDiagnosticLog,
  getDiagnosticLogCount,
  resetDiagLogForTests,
  sanitizeDiagData,
  setDiagEnabled,
  setDiagRemoteEnabled,
} from '../src/lib/diagLog'

function installMemoryStorage() {
  const store = new Map<string, string>()
  const localStorageMock = {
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
    key(index: number) {
      return [...store.keys()][index] ?? null
    },
    get length() {
      return store.size
    },
  }
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: localStorageMock,
  })
  return store
}

describe('diagLog privacy and buffering', () => {
  let store: Map<string, string>
  const fetchMock = vi.fn()

  beforeEach(() => {
    store = installMemoryStorage()
    resetDiagLogForTests()
    fetchMock.mockReset()
    fetchMock.mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    resetDiagLogForTests()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('is a complete no-op when logging is disabled', async () => {
    const setItem = vi.spyOn(localStorage, 'setItem')
    diagLog('nostr', 'publishEvent', { kind: 1, nsec: 'nsec1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq' })
    await flushDiagnosticLog()
    expect(setItem).not.toHaveBeenCalled()
    expect(store.has(DIAG_LOG_KEY)).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(getDiagnosticLogCount()).toBe(0)
  })

  it('strips secrets and decrypted message contents from logged payloads', () => {
    const sanitized = sanitizeDiagData({
      nsec: 'nsec1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq',
      arkSecretHex: '11'.repeat(32),
      secret: '22'.repeat(32),
      bunker: 'bunker://aabbcc?relay=wss://relay.example&secret=supersecret',
      note: 'keep nsec1deadbeefcafebabe and bunker://xyz?secret=abc123 out of logs',
      content: 'raw decrypted trade message',
      tradeId: 'trade-1',
      pubkey: 'aa'.repeat(32),
    })
    const dumped = JSON.stringify(sanitized)
    expect(dumped).not.toMatch(/nsec1/i)
    expect(dumped).not.toContain('11'.repeat(32))
    expect(dumped).not.toContain('22'.repeat(32))
    expect(dumped).not.toContain('supersecret')
    expect(dumped).not.toContain('abc123')
    expect(dumped).not.toContain('raw decrypted trade message')
    expect(sanitized?.tradeId).toBe('trade-1')
    expect(sanitized?.pubkey).toBe('aaaaaaaa')
    expect(sanitizeDiagData({ nip46ClientSecretHex: '33'.repeat(32) })?.nip46ClientSecretHex).toBe('[redacted]')
  })

  it('caps the ring buffer at 300 entries', () => {
    setDiagEnabled(true)
    for (let i = 0; i < DIAG_MAX_ENTRIES + 12; i += 1) {
      diagLog('ui', 'tick', { i })
    }
    expect(getDiagnosticLogCount()).toBe(DIAG_MAX_ENTRIES)
    const exported = exportDiagnosticLog()
    expect(exported.entries).toHaveLength(DIAG_MAX_ENTRIES)
    expect(exported.entries[0]?.data?.i).toBe(12)
    expect(exported.deviceId).toMatch(/^dev-[0-9a-f]{6}$/)
  })

  it('streams remotely only when both local and remote logging are enabled', async () => {
    setDiagEnabled(true)
    diagLog('trade', 'publish', { tradeId: 't1' })
    await flushDiagnosticLog()
    expect(fetchMock).not.toHaveBeenCalled()

    setDiagRemoteEnabled(true)
    diagLog('trade', 'publish', { tradeId: 't2' })
    await flushDiagnosticLog()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/debug-log')
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      method: 'POST',
      keepalive: true,
    })
  })

  it('ignores collector fetch rejections', async () => {
    setDiagEnabled(true)
    setDiagRemoteEnabled(true)
    fetchMock.mockRejectedValue(new Error('collector down'))
    diagLog('error', 'collector', { ok: false })
    await expect(flushDiagnosticLog()).resolves.toBeUndefined()
  })

  it('does not persist settings as a side effect of a disabled log call', () => {
    expect(store.has(DIAG_SETTINGS_KEY)).toBe(false)
    diagLog('auth', 'signer-connect', { method: 'nip07' })
    expect(store.has(DIAG_SETTINGS_KEY)).toBe(false)
  })

  it('clears stored entries without throwing', () => {
    setDiagEnabled(true)
    diagLog('ui', 'mode-switch', { mode: 'live' })
    expect(getDiagnosticLogCount()).toBe(1)
    clearDiagnosticLog()
    expect(getDiagnosticLogCount()).toBe(0)
  })
})
