import { ARKADE_NETWORK, parseArkadeNetwork } from '../protocol/constants'
import { sanitizeDiagData, sanitizeDiagValue, exportDiagnosticLog, subscribeDiagLog, type DiagEntry } from './diagLog'
import { loadJson, STORAGE_KEYS } from './storage'
import { buildProtocolSyncLog, redactProtocolSyncLog } from './protocolSyncLog'
import {
  testerLogUploadBuildEnabled,
  testerLogUploadRuntimeAllowed,
} from './testerLogUploadGate'
import type { StoredTrade } from '../types'

export const TESTER_LOG_UPLOAD_ENDPOINT = '/api/logs/v1/logs'
export const TESTER_LOG_UPLOAD_INTERVAL_MS = 30_000
export const TESTER_LOG_UPLOAD_QUEUE_CAP = 200
export const TESTER_LOG_UPLOAD_MAX_BODY = 240_000
export const TESTER_LOG_SETTINGS_KEY = 'bfire.testerLogUpload.v1'
export const TESTER_LOG_UPLOAD_LABEL =
  'Send redacted protocol and sync logs to the test.bfire.org collector'

export interface TesterLogUploadSettings {
  enabled: boolean
  deviceId: string
}

export interface TesterLogUploadPayload {
  deviceId: string
  appVersion: string
  appCommit: string
  network: string
  sentAt: string
  tradeId: string | null
  tradeIds: string[]
  entries: DiagEntry[]
  protocolLogs: unknown[]
}

const listeners = new Set<() => void>()
const NSEC_RE = /nsec1[a-z0-9]+/i
const MNEMONIC_KEY = /mnemonic|seedphrase|seed.?phrase|walletsecret/i
const SECRET_KEY = /secret|nsec|privkey|private.?key|mnemonic|seed|passphrase|walletsecret/i

let queue: DiagEntry[] = []
let seen = new Set<string>()
let flushTimer: ReturnType<typeof setInterval> | null = null
let installed = false
let inFlight = false
let diagUnsub: (() => void) | null = null
let cachedSettings: TesterLogUploadSettings | null = null

function storageAvailable(): boolean {
  try {
    return typeof localStorage !== 'undefined'
  } catch {
    return false
  }
}

function readRaw(key: string): string | null {
  if (!storageAvailable()) return null
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeRaw(key: string, value: string): boolean {
  if (!storageAvailable()) return false
  try {
    localStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

function randomDeviceId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID()
    }
  } catch {
    // Fall through to a random hex id.
  }
  const bytes = new Uint8Array(16)
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(bytes)
    } else {
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256)
    }
  } catch {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256)
  }
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function isDeviceId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9._-]{8,80}$/.test(value)
}

function defaultSettings(): TesterLogUploadSettings {
  return { enabled: false, deviceId: randomDeviceId() }
}

function parseSettings(raw: string | null): TesterLogUploadSettings | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<TesterLogUploadSettings>
    if (!parsed || typeof parsed !== 'object') return null
    return {
      enabled: parsed.enabled === true,
      deviceId: isDeviceId(parsed.deviceId) ? parsed.deviceId : randomDeviceId(),
    }
  } catch {
    return null
  }
}

function persistSettings(settings: TesterLogUploadSettings): void {
  cachedSettings = settings
  writeRaw(TESTER_LOG_SETTINGS_KEY, JSON.stringify(settings))
}

function notify(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // UI listeners must never break uploads.
    }
  }
}

function appVersion(): string {
  try {
    return typeof __BFIRE_APP_VERSION__ === 'string' && __BFIRE_APP_VERSION__ ? __BFIRE_APP_VERSION__ : '0.0.0'
  } catch {
    return '0.0.0'
  }
}

function appCommit(): string {
  try {
    return typeof __BFIRE_APP_COMMIT__ === 'string' && __BFIRE_APP_COMMIT__ ? __BFIRE_APP_COMMIT__ : 'unknown'
  } catch {
    return 'unknown'
  }
}

function currentNetworkIsMutinynet(): boolean {
  try {
    const fromEnv = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_ARKADE_NETWORK : undefined
    return parseArkadeNetwork(typeof fromEnv === 'string' ? fromEnv : ARKADE_NETWORK) === 'mutinynet'
  } catch {
    return ARKADE_NETWORK === 'mutinynet'
  }
}

export function testerLogUploadAvailable(): boolean {
  return testerLogUploadBuildEnabled() && testerLogUploadRuntimeAllowed() && currentNetworkIsMutinynet()
}

export function getTesterLogUploadSettings(): TesterLogUploadSettings {
  if (cachedSettings) return cachedSettings
  const stored = parseSettings(readRaw(TESTER_LOG_SETTINGS_KEY))
  if (stored) {
    persistSettings(stored)
    return stored
  }
  const created = defaultSettings()
  persistSettings(created)
  return created
}

export function setTesterLogUploadEnabled(enabled: boolean): TesterLogUploadSettings {
  const current = getTesterLogUploadSettings()
  const next: TesterLogUploadSettings = {
    ...current,
    enabled: testerLogUploadAvailable() ? enabled : false,
  }
  persistSettings(next)
  if (!next.enabled) {
    queue = []
  } else {
    installTesterLogUpload()
    syncFromDiagLog()
  }
  notify()
  return next
}

export function subscribeTesterLogUpload(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function canUpload(): boolean {
  if (!testerLogUploadAvailable()) return false
  return getTesterLogUploadSettings().enabled
}

function entryKey(entry: DiagEntry): string {
  return `${entry.ts}|${entry.deviceId}|${entry.category}|${entry.event}|${entry.level}|${JSON.stringify(entry.data ?? {})}`
}

function redactEntry(entry: DiagEntry): DiagEntry {
  return {
    ts: entry.ts,
    deviceId: entry.deviceId,
    category: entry.category,
    event: entry.event,
    level: entry.level,
    data: sanitizeDiagData(redactProtocolSyncLog(entry.data ?? {})),
  }
}

function enqueue(entry: DiagEntry): void {
  const redacted = redactEntry(entry)
  const key = entryKey(redacted)
  if (seen.has(key)) return
  seen.add(key)
  queue.push(redacted)
  if (queue.length > TESTER_LOG_UPLOAD_QUEUE_CAP) {
    const dropped = queue.splice(0, queue.length - TESTER_LOG_UPLOAD_QUEUE_CAP)
    for (const item of dropped) seen.delete(entryKey(item))
  }
  if (seen.size > TESTER_LOG_UPLOAD_QUEUE_CAP * 2) {
    seen = new Set(queue.map(entryKey))
  }
}

function syncFromDiagLog(): void {
  try {
    const exported = exportDiagnosticLog()
    for (const entry of exported.entries) enqueue(entry)
  } catch {
    // Reading local logs must never throw into the app.
  }
}

function storedTrades(): StoredTrade[] {
  const trades = loadJson<StoredTrade[]>(STORAGE_KEYS.trades, [])
  return Array.isArray(trades) ? trades.filter((item) => item && typeof item.id === 'string') : []
}

function localTradePubkey(): string | undefined {
  const session = loadJson<{ tradePubkey?: unknown } | null>(STORAGE_KEYS.session, null)
  return typeof session?.tradePubkey === 'string' ? session.tradePubkey : undefined
}

function customRelays(): string[] {
  const relays = loadJson<string[]>(STORAGE_KEYS.relays, [])
  return Array.isArray(relays) ? relays.filter((item) => typeof item === 'string') : []
}

function collectProtocolLogs(): { tradeIds: string[]; protocolLogs: unknown[] } {
  const trades = storedTrades().slice(-8)
  const tradeIds = trades.map((item) => item.id)
  const protocolLogs: unknown[] = []
  const relays = customRelays()
  const pubkey = localTradePubkey()
  for (const stored of trades) {
    try {
      protocolLogs.push(
        sanitizeDiagValue(
          redactProtocolSyncLog(
            buildProtocolSyncLog({
              stored,
              customRelays: relays,
              localTradePubkey: pubkey,
            }),
          ),
        ),
      )
    } catch {
      protocolLogs.push({ tradeId: stored.id, stage: 'unavailable' })
    }
  }
  return { tradeIds, protocolLogs }
}

function tradeIdFromEntries(entries: DiagEntry[], tradeIds: string[]): string | null {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const value = entries[i]?.data?.tradeId
    if (typeof value === 'string' && value) return value
  }
  return tradeIds[tradeIds.length - 1] ?? null
}

export function testerLogPayloadContainsSecrets(payload: string): boolean {
  if (NSEC_RE.test(payload)) return true
  if (/"?(nsec|secretHex|arkSecretHex|tradeSecretHex|buyerSecret|sellerSecret|mnemonic|seedPhrase)"?\s*:\s*"(?!\[redacted\])[^"]+"/i.test(payload)) {
    return true
  }
  return false
}

function stripSecretKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripSecretKeys)
  if (!value || typeof value !== 'object') return value
  const output: Record<string, unknown> = {}
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEY.test(key.replace(/[^a-z0-9]/gi, '')) || MNEMONIC_KEY.test(key.replace(/[^a-z0-9]/gi, ''))) {
      continue
    }
    output[key] = stripSecretKeys(child)
  }
  return output
}

function scrubUnknown(value: unknown, key?: string): unknown {
  if (key && MNEMONIC_KEY.test(key.replace(/[^a-z0-9]/gi, ''))) return '[redacted]'
  return sanitizeDiagValue(redactProtocolSyncLog(value), key)
}

function buildPayload(entries: DiagEntry[]): TesterLogUploadPayload {
  const settings = getTesterLogUploadSettings()
  const snapshots = collectProtocolLogs()
  const redactedEntries = entries.map((entry) => stripSecretKeys(redactEntry(entry)) as DiagEntry)
  return {
    deviceId: settings.deviceId,
    appVersion: appVersion(),
    appCommit: appCommit(),
    network: 'mutinynet',
    sentAt: new Date().toISOString(),
    tradeId: tradeIdFromEntries(redactedEntries, snapshots.tradeIds),
    tradeIds: snapshots.tradeIds,
    entries: redactedEntries,
    protocolLogs: snapshots.protocolLogs.map((item) => stripSecretKeys(scrubUnknown(item))),
  }
}

function encodePayload(payload: TesterLogUploadPayload): string | null {
  let body = JSON.stringify(payload)
  if (testerLogPayloadContainsSecrets(body)) return null
  if (body.length <= TESTER_LOG_UPLOAD_MAX_BODY) return body
  const slim: TesterLogUploadPayload = { ...payload, protocolLogs: [], entries: payload.entries.slice(-40) }
  body = JSON.stringify(slim)
  if (testerLogPayloadContainsSecrets(body)) return null
  if (body.length <= TESTER_LOG_UPLOAD_MAX_BODY) return body
  const tiny: TesterLogUploadPayload = { ...slim, entries: slim.entries.slice(-10) }
  body = JSON.stringify(tiny)
  if (testerLogPayloadContainsSecrets(body) || body.length > TESTER_LOG_UPLOAD_MAX_BODY) return null
  return body
}

function endpoint(): string {
  try {
    const fromEnv = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_TESTER_LOG_ENDPOINT : undefined
    if (typeof fromEnv === 'string' && fromEnv.trim()) return fromEnv.trim()
  } catch {
    // Fall through to the same-origin collector path.
  }
  return TESTER_LOG_UPLOAD_ENDPOINT
}

function sendBeacon(body: string): boolean {
  try {
    if (typeof navigator === 'undefined' || typeof navigator.sendBeacon !== 'function') return false
    const blob = new Blob([body], { type: 'application/json' })
    return navigator.sendBeacon(endpoint(), blob)
  } catch {
    return false
  }
}

async function postBody(body: string): Promise<boolean> {
  try {
    const timeout =
      typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(8_000)
        : undefined
    const response = await fetch(endpoint(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
      signal: timeout,
    })
    return Boolean(response && (response.ok || response.status === 204))
  } catch {
    return false
  }
}

export async function flushTesterLogUpload(options: { beacon?: boolean } = {}): Promise<void> {
  try {
    if (!canUpload()) {
      queue = []
      return
    }
    if (inFlight && !options.beacon) return
    syncFromDiagLog()
    const snapshots = collectProtocolLogs()
    if (queue.length === 0 && snapshots.protocolLogs.length === 0) return
    const batch = queue.slice()
    const payload = buildPayload(batch)
    const body = encodePayload(payload)
    if (!body) {
      queue = []
      return
    }
    if (options.beacon) {
      sendBeacon(body)
      queue = []
      return
    }
    inFlight = true
    const ok = await postBody(body)
    if (ok) queue = []
    // Failures stay silent. The next 30s tick is the only retry.
  } catch {
    // Upload must never break or slow the app.
  } finally {
    inFlight = false
  }
}

function onPageHide(): void {
  void flushTesterLogUpload({ beacon: true })
}

function onVisibilityChange(): void {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    void flushTesterLogUpload({ beacon: true })
  }
}

export function installTesterLogUpload(): void {
  if (!testerLogUploadAvailable()) return
  if (installed) return
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  installed = true
  diagUnsub = subscribeDiagLog(() => {
    if (!canUpload()) return
    syncFromDiagLog()
  })
  flushTimer = setInterval(() => {
    void flushTesterLogUpload()
  }, TESTER_LOG_UPLOAD_INTERVAL_MS)
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('pagehide', onPageHide)
  if (canUpload()) syncFromDiagLog()
}

/** Test helper: drop in-memory state so Vitest cases start from a clean slate. */
export function resetTesterLogUploadForTests(): void {
  queue = []
  seen = new Set()
  cachedSettings = null
  inFlight = false
  if (flushTimer != null) {
    clearInterval(flushTimer)
    flushTimer = null
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('pagehide', onPageHide)
  }
  if (diagUnsub) {
    diagUnsub()
    diagUnsub = null
  }
  installed = false
}

export function testerLogUploadQueueSizeForTests(): number {
  return queue.length
}
