/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { sampleListings } from '../src/sandbox/samples'
import { createOfferTrade } from '../src/protocol/tradeRuntime'
import { diagLog, resetDiagLogForTests, setDiagEnabled } from '../src/lib/diagLog'
import {
  TESTER_LOG_SETTINGS_KEY,
  TESTER_LOG_UPLOAD_ENDPOINT,
  TESTER_LOG_UPLOAD_QUEUE_CAP,
  flushTesterLogUpload,
  getTesterLogUploadSettings,
  getTesterLogUploadStatus,
  installTesterLogUpload,
  resetTesterLogUploadForTests,
  setTesterLogUploadEnabled,
  testerLogPayloadContainsSecrets,
  testerLogUploadAvailable,
  testerLogUploadQueueSizeForTests,
} from '../src/lib/testerLogUpload'
import { testerLogUploadBuildEnabled, testerLogUploadHostAllowed } from '../src/lib/testerLogUploadGate'
import type { StoredTrade } from '../src/types'

const FAKE_NSEC = ['ns', 'ec1', 'q'.repeat(58)].join('')
const FAKE_HEX = '11'.repeat(32)
const FAKE_MNEMONIC = 'abandon ability able about above absent absorb abstract absurd abuse access accident'
const listing = sampleListings()[0]

function tradeWithSecrets(tradeId: string): StoredTrade {
  const buyerSecret = bytesToHex(generateSecretKey())
  const sellerSecret = bytesToHex(generateSecretKey())
  const stored = createOfferTrade({
    listing: { ...listing, pubkey: getPublicKey(generateSecretKey()), tradePubkey: sellerSecret.slice(0, 64) },
    tradeId,
    session: null,
    demo: false,
    userRole: 'buyer',
    actors: {
      buyerSecret,
      sellerSecret,
      buyerPubkey: getPublicKey(generateSecretKey()),
      sellerPubkey: getPublicKey(generateSecretKey()),
      buyerArkSecret: FAKE_HEX,
      sellerArkSecret: '22'.repeat(32),
      buyerArkPk: getPublicKey(generateSecretKey()),
      sellerArkPk: getPublicKey(generateSecretKey()),
    },
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@wallet.com',
  })
  return {
    ...stored,
    actors: {
      ...stored.actors,
      buyerSecret,
      sellerSecret,
    },
  }
}

function enableMutinynetHost() {
  vi.stubEnv('VITE_ARKADE_NETWORK', 'mutinynet')
}

beforeEach(() => {
  localStorage.clear()
  resetDiagLogForTests()
  resetTesterLogUploadForTests()
  setDiagEnabled(true)
})

afterEach(() => {
  resetTesterLogUploadForTests()
  resetDiagLogForTests()
  localStorage.clear()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('tester log upload gates', () => {
  it('stays off on the default mainnet build even if storage says on', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    localStorage.setItem(TESTER_LOG_SETTINGS_KEY, JSON.stringify({ enabled: true, deviceId: 'device-mainnet-01' }))
    expect(testerLogUploadBuildEnabled()).toBe(false)
    expect(testerLogUploadAvailable()).toBe(false)
    expect(setTesterLogUploadEnabled(true).enabled).toBe(false)
    installTesterLogUpload()
    diagLog('trade', 'publish', { tradeId: 'mainnet-trade', nsec: FAKE_NSEC })
    await flushTesterLogUpload()
    await flushTesterLogUpload({ beacon: true })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('never treats bfire.org as an allowed upload host', () => {
    expect(testerLogUploadHostAllowed('bfire.org')).toBe(false)
    expect(testerLogUploadHostAllowed('www.bfire.org')).toBe(false)
    expect(testerLogUploadHostAllowed('test.bfire.org')).toBe(true)
  })
})

describe('tester log upload on Mutinynet', () => {
  const fetchMock = vi.fn()
  const beaconMock = vi.fn(() => true)

  beforeEach(() => {
    enableMutinynetHost()
    fetchMock.mockReset()
    fetchMock.mockResolvedValue({ ok: true, status: 200 })
    beaconMock.mockReset()
    beaconMock.mockReturnValue(true)
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('navigator', { ...navigator, sendBeacon: beaconMock })
    resetTesterLogUploadForTests()
  })

  it('is opt-in, off by default, and does not POST until the switch is on', async () => {
    expect(testerLogUploadAvailable()).toBe(true)
    expect(getTesterLogUploadSettings().enabled).toBe(false)
    diagLog('trade', 'publish', { tradeId: 'trade-off' })
    await flushTesterLogUpload()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('batches redacted entries with device id, version, commit, and trade id', async () => {
    const stored = tradeWithSecrets('trade_upload_1')
    localStorage.setItem('bfire:trades', JSON.stringify([stored]))
    setTesterLogUploadEnabled(true)
    diagLog('trade', 'publish', {
      tradeId: stored.id,
      nsec: FAKE_NSEC,
      arkSecretHex: FAKE_HEX,
      mnemonic: FAKE_MNEMONIC,
      seed: FAKE_HEX,
      content: 'raw decrypted trade message',
      plaintext: 'secret handshake plaintext',
    })
    await flushTesterLogUpload()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[0]).toBe(TESTER_LOG_UPLOAD_ENDPOINT)
    const body = String(fetchMock.mock.calls[0]?.[1]?.body ?? '')
    const payload = JSON.parse(body) as {
      deviceId: string
      appVersion: string
      appCommit: string
      tradeId: string | null
      tradeIds: string[]
      entries: unknown[]
    }
    expect(payload.deviceId).toMatch(/^[a-zA-Z0-9._-]{8,80}$/)
    expect(payload.appVersion).toBeTruthy()
    expect(payload.appCommit).toBeTruthy()
    expect(payload.tradeId).toBe(stored.id)
    expect(payload.tradeIds).toContain(stored.id)
    expect(payload.entries.length).toBeGreaterThan(0)
    expect(testerLogPayloadContainsSecrets(body)).toBe(false)
    expect(body).not.toContain(FAKE_NSEC)
    expect(body).not.toContain(FAKE_HEX)
    expect(body).not.toContain(FAKE_MNEMONIC)
    expect(body).not.toContain(stored.actors.buyerSecret)
    expect(body).not.toContain(stored.actors.buyerArkSecret)
    expect(body).not.toContain('raw decrypted trade message')
    expect(body).not.toContain('secret handshake plaintext')
    expect(body).not.toMatch(/nsec1/i)
  })

  it('uses sendBeacon on page hide', async () => {
    setTesterLogUploadEnabled(true)
    installTesterLogUpload()
    diagLog('trade', 'publish', { tradeId: 'trade-beacon' })
    window.dispatchEvent(new Event('pagehide'))
    expect(beaconMock).toHaveBeenCalledTimes(1)
    expect(beaconMock.mock.calls[0]?.[0]).toBe(TESTER_LOG_UPLOAD_ENDPOINT)
  })

  it('caps the queue and ignores collector failures', async () => {
    setTesterLogUploadEnabled(true)
    fetchMock.mockRejectedValue(new Error('collector down'))
    for (let i = 0; i < TESTER_LOG_UPLOAD_QUEUE_CAP + 25; i += 1) {
      diagLog('ui', 'tick', { i, tradeId: 'trade-cap' })
    }
    expect(testerLogUploadQueueSizeForTests()).toBeLessThanOrEqual(TESTER_LOG_UPLOAD_QUEUE_CAP)
    await expect(flushTesterLogUpload()).resolves.toBeUndefined()
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(1)
    await flushTesterLogUpload()
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(testerLogUploadQueueSizeForTests()).toBeGreaterThan(0)
    expect(getTesterLogUploadStatus().lastError).toBeTruthy()
  })

  it('still uploads a catch-up sized payload that Chrome keepalive would reject', async () => {
    setTesterLogUploadEnabled(true)
    fetchMock.mockImplementation(async (_url: string, init?: { body?: string; keepalive?: boolean }) => {
      const bytes = new TextEncoder().encode(String(init?.body ?? '')).length
      if (init?.keepalive && bytes > 65_536) throw new TypeError('Failed to fetch')
      return { ok: true, status: 200 }
    })
    for (let i = 0; i < 200; i += 1) {
      diagLog('trade', 'v03-catch-up', {
        inboxes: 1,
        wraps: 21,
        failed: 0,
        types: Array.from({ length: 21 }, () => 'accept'),
        i,
      })
    }
    await flushTesterLogUpload()
    expect(fetchMock).toHaveBeenCalled()
    const body = String(fetchMock.mock.calls[0]?.[1]?.body ?? '')
    expect(new TextEncoder().encode(body).length).toBeGreaterThan(65_536)
    expect(fetchMock.mock.calls[0]?.[1]?.keepalive).toBe(false)
    expect(getTesterLogUploadStatus().lastError).toBeNull()
    expect(getTesterLogUploadStatus().lastSentAt).toBeGreaterThan(0)
  })

  it('drops only the secret entry and still uploads the rest', async () => {
    setTesterLogUploadEnabled(true)
    diagLog('trade', 'publish', { tradeId: 'trade-clean', note: 'ok' })
    diagLog('trade', 'publish', { tradeId: 'trade-secret', leaked: FAKE_NSEC })
    await flushTesterLogUpload()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const body = String(fetchMock.mock.calls[0]?.[1]?.body ?? '')
    expect(body).toContain('trade-clean')
    expect(body).not.toContain(FAKE_NSEC)
    expect(testerLogPayloadContainsSecrets(body)).toBe(false)
  })
})
