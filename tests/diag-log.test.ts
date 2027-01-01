import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DIAG_LOG_KEY,
  DIAG_MAX_ENTRIES,
  DIAG_SETTINGS_KEY,
  clearDiagnosticLog,
  diagLog,
  exportDiagnosticLog,
  flushDiagnosticLog,
  applyAccountCreationDiagPreference,
  getDiagSettings,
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

const FAKE_NSEC = ['ns', 'ec1', 'q'.repeat(58)].join('')
const FAKE_NSEC_IN_NOTE = ['ns', 'ec1', 'deadbeefcafebabe'].join('')
const FAKE_HEX_A = '11'.repeat(32)
const FAKE_HEX_B = '22'.repeat(32)
const FAKE_HEX_C = '33'.repeat(32)
const FAKE_PUBKEY = 'aa'.repeat(32)
const FAKE_BUNKER = ['bun', 'ker://aabbcc?relay=wss://relay.example&', 'sec', 'ret=', 'pairing-token'].join('')
const FAKE_NOTE = ['keep ', FAKE_NSEC_IN_NOTE, ' and ', 'bun', 'ker://xyz?', 'sec', 'ret=', 'note-token out of logs'].join('')
const NSEC_PREFIX_RE = new RegExp(['ns', 'ec1'].join(''), 'i')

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

  it('keeps local debug logging on and remote streaming off for a fresh anonymous visit', async () => {
    const settings = getDiagSettings()
    expect(settings.enabled).toBe(true)
    expect(settings.remoteEnabled).toBe(false)
    expect(JSON.parse(store.get(DIAG_SETTINGS_KEY) ?? '{}')).toMatchObject({
      enabled: true,
      remoteEnabled: false,
    })

    diagLog('trade', 'publish', { tradeId: 'fresh-1' })
    await flushDiagnosticLog()
    expect(getDiagnosticLogCount()).toBe(1)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not stream leftover default-on remote logs for an anonymous visitor', async () => {
    store.set(
      DIAG_SETTINGS_KEY,
      JSON.stringify({ enabled: true, remoteEnabled: true, deviceId: 'dev-abc123' }),
    )
    resetDiagLogForTests()
    expect(getDiagSettings()).toMatchObject({ enabled: true, remoteEnabled: false })
    diagLog('trade', 'publish', { tradeId: 'anon-legacy' })
    await flushDiagnosticLog()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('keeps remote streaming on for an existing account that already had it enabled', async () => {
    store.set('bfire:session', JSON.stringify({ pubkey: 'aa'.repeat(32) }))
    store.set(
      DIAG_SETTINGS_KEY,
      JSON.stringify({ enabled: true, remoteEnabled: true, deviceId: 'dev-abc123' }),
    )
    resetDiagLogForTests()
    expect(getDiagSettings()).toMatchObject({ enabled: true, remoteEnabled: true })
    diagLog('trade', 'publish', { tradeId: 'existing-account' })
    await flushDiagnosticLog()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('enables remote logging when account creation keeps the default share checkbox', async () => {
    expect(getDiagSettings().remoteEnabled).toBe(false)
    applyAccountCreationDiagPreference(true)
    expect(getDiagSettings()).toMatchObject({ enabled: true, remoteEnabled: true, remoteOptIn: true })
    diagLog('trade', 'publish', { tradeId: 'created-account' })
    await flushDiagnosticLog()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('persists an explicit opt-out when account creation unchecks debug log sharing', () => {
    applyAccountCreationDiagPreference(false)
    expect(getDiagSettings()).toMatchObject({ enabled: true, remoteEnabled: false, remoteOptIn: false })
  })

  it('is a complete no-op when logging is disabled', async () => {
    setDiagEnabled(false)
    const setItem = vi.spyOn(localStorage, 'setItem')
    diagLog('nostr', 'publishEvent', { kind: 1, nsec: FAKE_NSEC })
    await flushDiagnosticLog()
    expect(setItem).not.toHaveBeenCalled()
    expect(store.has(DIAG_LOG_KEY)).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(getDiagnosticLogCount()).toBe(0)
  })

  it('strips secrets and decrypted message contents from logged payloads', () => {
    const sanitized = sanitizeDiagData({
      nsec: FAKE_NSEC,
      arkSecretHex: FAKE_HEX_A,
      secret: FAKE_HEX_B,
      bunker: FAKE_BUNKER,
      note: FAKE_NOTE,
      content: 'raw decrypted trade message',
      text: 'private chat text',
      details: '123 Secret Street',
      tradeId: 'trade-1',
      pubkey: FAKE_PUBKEY,
    })
    const dumped = JSON.stringify(sanitized)
    expect(dumped).not.toMatch(NSEC_PREFIX_RE)
    expect(dumped).not.toContain(FAKE_HEX_A)
    expect(dumped).not.toContain(FAKE_HEX_B)
    expect(dumped).not.toContain('pairing-token')
    expect(dumped).not.toContain('note-token')
    expect(dumped).not.toContain('raw decrypted trade message')
    expect(dumped).not.toContain('private chat text')
    expect(dumped).not.toContain('123 Secret Street')
    expect(sanitized?.tradeId).toBe('trade-1')
    expect(sanitized?.pubkey).toBe('aaaaaaaa')
    expect(sanitizeDiagData({ nip46ClientSecretHex: FAKE_HEX_C })?.nip46ClientSecretHex).toBe('[redacted]')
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
    expect(exported.appCommit).toBeTruthy()
    expect(exported.appVersion).toBeTruthy()
  })

  it('puts the app commit on a remote diagnostic upload', async () => {
    setDiagEnabled(true)
    setDiagRemoteEnabled(true)
    diagLog('trade', 'publish', { tradeId: 't-commit' })
    await flushDiagnosticLog()
    const body = JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body ?? '{}')) as {
      appCommit?: string
      appVersion?: string
    }
    expect(body.appCommit).toBeTruthy()
    expect(body.appVersion).toBeTruthy()
  })

  it('streams remotely only when both local and remote logging are enabled', async () => {
    setDiagEnabled(true)
    setDiagRemoteEnabled(false)
    diagLog('trade', 'publish', { tradeId: 't1' })
    await flushDiagnosticLog()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(JSON.parse(store.get(DIAG_SETTINGS_KEY) ?? '{}')).toMatchObject({
      enabled: true,
      remoteEnabled: false,
    })

    setDiagRemoteEnabled(true)
    diagLog('trade', 'publish', { tradeId: 't2' })
    await flushDiagnosticLog()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/debug-log')
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      method: 'POST',
      keepalive: true,
    })
    expect(JSON.parse(store.get(DIAG_SETTINGS_KEY) ?? '{}')).toMatchObject({
      enabled: true,
      remoteEnabled: true,
    })
  })

  it('keeps an explicit opt-out across reloads and string flag values', async () => {
    setDiagEnabled(false)
    resetDiagLogForTests()
    expect(getDiagSettings()).toMatchObject({ enabled: false, remoteEnabled: false })

    store.set(
      DIAG_SETTINGS_KEY,
      JSON.stringify({ enabled: '0', remoteEnabled: 'false', deviceId: 'dev-abc123' }),
    )
    resetDiagLogForTests()
    expect(getDiagSettings()).toMatchObject({
      enabled: false,
      remoteEnabled: false,
      deviceId: 'dev-abc123',
    })

    store.set('bfire:session', JSON.stringify({ pubkey: 'bb'.repeat(32) }))
    store.set(
      DIAG_SETTINGS_KEY,
      JSON.stringify({ enabled: '1', remoteEnabled: 'true', deviceId: 'dev-abc123' }),
    )
    resetDiagLogForTests()
    expect(getDiagSettings()).toMatchObject({ enabled: true, remoteEnabled: true })
  })

  it('ignores collector fetch rejections', async () => {
    setDiagEnabled(true)
    setDiagRemoteEnabled(true)
    fetchMock.mockRejectedValue(new Error('collector down'))
    diagLog('error', 'collector', { ok: false })
    await expect(flushDiagnosticLog()).resolves.toBeUndefined()
  })

  it('does not write log entries as a side effect of a disabled log call', () => {
    setDiagEnabled(false)
    diagLog('auth', 'signer-connect', { method: 'nip07' })
    expect(store.has(DIAG_LOG_KEY)).toBe(false)
    expect(getDiagnosticLogCount()).toBe(0)
  })

  it('clears stored entries without throwing', () => {
    setDiagEnabled(true)
    diagLog('ui', 'mode-switch', { mode: 'live' })
    expect(getDiagnosticLogCount()).toBe(1)
    clearDiagnosticLog()
    expect(getDiagnosticLogCount()).toBe(0)
  })
})
