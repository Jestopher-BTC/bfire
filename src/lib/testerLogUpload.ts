import { ARKADE_NETWORK, parseArkadeNetwork } from '../protocol/constants'
import { appCommit, appVersion } from './appBuild'
import { diagLog, sanitizeDiagData, sanitizeDiagValue, exportDiagnosticLog, subscribeDiagLog, type DiagEntry } from './diagLog'
import { loadJson, STORAGE_KEYS } from './storage'
import { currentTabId } from './tabId'
import { buildProtocolSyncLog, redactProtocolSyncLog } from './protocolSyncLog'
import { v03ProtocolLogs } from './v03ProtocolLogs'
import {
  testerLogUploadBuildEnabled,
  testerLogUploadRuntimeAllowed,
} from './testerLogUploadGate'
import type { StoredTrade } from '../types'

export const TESTER_LOG_UPLOAD_ENDPOINT = '/api/logs/v1/logs'
export const TESTER_LOG_UPLOAD_INTERVAL_MS = 30_000
export const TESTER_LOG_UPLOAD_QUEUE_CAP = 200
export const TESTER_LOG_UPLOAD_MAX_BODY = 240_000
/** Chrome rejects keepalive/beacon bodies over 64 KiB. Stay under that for unload sends. */
export const TESTER_LOG_KEEPALIVE_MAX_BODY = 60_000
export const TESTER_LOG_SETTINGS_KEY = 'bfire.testerLogUpload.v1'
export const TESTER_LOG_STATUS_KEY = 'bfire.testerLogUpload.status.v1'
export const TESTER_LOG_LOCK_KEY = 'bfire.testerLogUpload.lock.v1'
export const TESTER_LOG_UPLOAD_LABEL =
  'Send redacted protocol and sync logs to the test.bfire.org collector'
export const TESTER_LOG_PROTOCOL_TRADE_CAP = 4
export const TESTER_LOG_FAILURE_DIAG_MS = 5 * 60_000
const LOCK_TTL_MS = 20_000
const IN_FLIGHT_STALE_MS = 15_000

export interface TesterLogUploadSettings {
  enabled: boolean
  deviceId: string
}

export interface TesterLogUploadStatus {
  lastSentAt: number | null
  lastAttemptAt: number | null
  lastError: string | null
  lastHttpStatus: number | null
}

export interface TesterLogUploadView {
  settings: TesterLogUploadSettings
  status: TesterLogUploadStatus
  label: string
}

export interface TesterLogUploadPayload {
  deviceId: string
  appVersion: string
  appCommit: string
  network: string
  sentAt: string
  tradeId: string | null
  tradeIds: string[]
  tabId: string
  entries: DiagEntry[]
  protocolLogs: unknown[]
}

const listeners = new Set<() => void>()
const NSEC_RE = /nsec1[a-z0-9]+/i
const MNEMONIC_KEY = /mnemonic|seedphrase|seed.?phrase|walletsecret/i
const SECRET_KEY = /secret|nsec|privkey|private.?key|mnemonic|seed|passphrase|walletsecret/i
const SECRET_FIELD_RE =
  /"?(nsec|secretHex|arkSecretHex|tradeSecretHex|buyerSecret|sellerSecret|mnemonic|seedPhrase)"?\s*:\s*"(?!\[redacted\])[^"]+"/i

let queue: DiagEntry[] = []
let seen = new Set<string>()
let flushTimer: ReturnType<typeof setInterval> | null = null
let installed = false
let inFlight = false
let inFlightSince = 0
let diagUnsub: (() => void) | null = null
let cachedSettings: TesterLogUploadSettings | null = null
let cachedStatus: TesterLogUploadStatus | null = null
let cachedView: TesterLogUploadView | null = null
let lastFailureDiagAt = 0
let lastFailureDiagReason = ''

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

function emptyStatus(): TesterLogUploadStatus {
  return { lastSentAt: null, lastAttemptAt: null, lastError: null, lastHttpStatus: null }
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

function parseStatus(raw: string | null): TesterLogUploadStatus {
  if (!raw) return emptyStatus()
  try {
    const parsed = JSON.parse(raw) as Partial<TesterLogUploadStatus>
    if (!parsed || typeof parsed !== 'object') return emptyStatus()
    return {
      lastSentAt: typeof parsed.lastSentAt === 'number' ? parsed.lastSentAt : null,
      lastAttemptAt: typeof parsed.lastAttemptAt === 'number' ? parsed.lastAttemptAt : null,
      lastError: typeof parsed.lastError === 'string' ? parsed.lastError : null,
      lastHttpStatus: typeof parsed.lastHttpStatus === 'number' ? parsed.lastHttpStatus : null,
    }
  } catch {
    return emptyStatus()
  }
}

function persistSettings(settings: TesterLogUploadSettings): void {
  cachedSettings = settings
  cachedView = null
  writeRaw(TESTER_LOG_SETTINGS_KEY, JSON.stringify(settings))
}

function persistStatus(status: TesterLogUploadStatus): void {
  cachedStatus = status
  cachedView = null
  writeRaw(TESTER_LOG_STATUS_KEY, JSON.stringify(status))
}

function notify(): void {
  cachedView = null
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // UI listeners must never break uploads.
    }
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

export function getTesterLogUploadStatus(): TesterLogUploadStatus {
  if (cachedStatus) return cachedStatus
  cachedStatus = parseStatus(readRaw(TESTER_LOG_STATUS_KEY))
  return cachedStatus
}

export function formatTesterLogUploadStatus(
  settings: TesterLogUploadSettings = getTesterLogUploadSettings(),
  status: TesterLogUploadStatus = getTesterLogUploadStatus(),
): string {
  if (!settings.enabled) return 'Sharing off'
  if (status.lastError) return `Not sending: ${status.lastError}`
  if (status.lastSentAt) {
    const when = new Date(status.lastSentAt)
    const label = Number.isNaN(when.getTime())
      ? ''
      : when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    return label ? `Last sent ${label}` : 'Last sent'
  }
  return 'Not sending: waiting for the first upload'
}

export function getTesterLogUploadView(): TesterLogUploadView {
  if (cachedView) return cachedView
  const settings = getTesterLogUploadSettings()
  const status = getTesterLogUploadStatus()
  cachedView = { settings, status, label: formatTesterLogUploadStatus(settings, status) }
  return cachedView
}

function recordStatus(patch: Partial<TesterLogUploadStatus>): void {
  persistStatus({ ...getTesterLogUploadStatus(), ...patch })
  notify()
}

function logUploadFailure(reason: string): void {
  const now = Date.now()
  if (reason === lastFailureDiagReason && now - lastFailureDiagAt < TESTER_LOG_FAILURE_DIAG_MS) return
  lastFailureDiagAt = now
  lastFailureDiagReason = reason
  try {
    diagLog('ui', 'tester-log-upload', { ok: false, reason, tabId: currentTabId() }, 'warn')
  } catch {
    // Upload diagnostics must never throw into the app.
  }
}

function failUpload(reason: string, httpStatus: number | null = null): void {
  recordStatus({
    lastAttemptAt: Date.now(),
    lastError: reason,
    lastHttpStatus: httpStatus,
  })
  logUploadFailure(reason)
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
    recordStatus({ lastError: null })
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

function compactProtocolLog(log: unknown): unknown {
  if (!log || typeof log !== 'object' || Array.isArray(log)) return log
  const input = log as Record<string, unknown>
  const deliveries = Array.isArray(input.deliveries) ? input.deliveries.slice(-12) : input.deliveries
  const relays = Array.isArray(input.relays)
    ? input.relays.map((item) => {
        if (!item || typeof item !== 'object') return item
        const relay = item as Record<string, unknown>
        return {
          url: relay.url,
          connected: relay.connected,
          lastError: typeof relay.lastError === 'string' ? relay.lastError.slice(0, 80) : relay.lastError,
        }
      })
    : input.relays
  return {
    tradeId: input.tradeId,
    protocol: input.protocol,
    role: input.role,
    place: input.place,
    fault: input.fault,
    closed: input.closed,
    stage: input.stage,
    appVersion: input.appVersion,
    appCommit: input.appCommit,
    relays,
    deliveries,
    sequences: input.sequences,
    arkade: input.arkade,
    lightning: Array.isArray(input.lightning) ? input.lightning.slice(-4) : input.lightning,
    payoutChunks: Array.isArray(input.payoutChunks) ? input.payoutChunks.slice(-4) : input.payoutChunks,
    sent: Array.isArray(input.sent) ? input.sent.slice(-20) : input.sent,
    received: Array.isArray(input.received) ? input.received.slice(-20) : input.received,
  }
}

function collectProtocolLogs(): { tradeIds: string[]; protocolLogs: unknown[] } {
  const trades = storedTrades().slice(-TESTER_LOG_PROTOCOL_TRADE_CAP)
  const v03 = v03ProtocolLogs().slice(-TESTER_LOG_PROTOCOL_TRADE_CAP)
  const tradeIds = [...trades.map((item) => item.id), ...v03.map((item) => item.tradeId)]
  const protocolLogs: unknown[] = v03.map((item) => compactProtocolLog(item))
  const relays = customRelays()
  const pubkey = localTradePubkey()
  for (const stored of trades) {
    try {
      protocolLogs.push(
        compactProtocolLog(
          sanitizeDiagValue(
            redactProtocolSyncLog(
              buildProtocolSyncLog({
                stored,
                customRelays: relays,
                localTradePubkey: pubkey,
              }),
            ),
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
  if (SECRET_FIELD_RE.test(payload)) return true
  return false
}

function stripSecretKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripSecretKeys)
  if (!value || typeof value !== 'object') {
    return typeof value === 'string' ? value.replace(/nsec1[a-z0-9]+/gi, '[redacted]') : value
  }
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

function fieldLooksSecret(value: unknown): boolean {
  try {
    return testerLogPayloadContainsSecrets(JSON.stringify(value))
  } catch {
    return true
  }
}

function scrubPayloadSecrets(payload: TesterLogUploadPayload): TesterLogUploadPayload {
  const entries = payload.entries.flatMap((entry) => {
    const cleaned = stripSecretKeys(redactEntry(entry)) as DiagEntry
    if (!fieldLooksSecret(cleaned)) return [cleaned]
    const withoutData: DiagEntry = { ...cleaned, data: { redacted: true } }
    return fieldLooksSecret(withoutData) ? [] : [withoutData]
  })
  const protocolLogs = payload.protocolLogs.flatMap((item) => {
    const cleaned = stripSecretKeys(scrubUnknown(item))
    if (!fieldLooksSecret(cleaned)) return [cleaned]
    if (cleaned && typeof cleaned === 'object' && !Array.isArray(cleaned) && 'tradeId' in cleaned) {
      return [{ tradeId: (cleaned as { tradeId: unknown }).tradeId, stage: 'redacted' }]
    }
    return []
  })
  return { ...payload, entries, protocolLogs }
}

function buildPayload(entries: DiagEntry[]): TesterLogUploadPayload {
  const settings = getTesterLogUploadSettings()
  const snapshots = collectProtocolLogs()
  const redactedEntries = entries.map((entry) => stripSecretKeys(redactEntry(entry)) as DiagEntry)
  return scrubPayloadSecrets({
    deviceId: settings.deviceId,
    appVersion: appVersion(),
    appCommit: appCommit(),
    network: 'mutinynet',
    sentAt: new Date().toISOString(),
    tradeId: tradeIdFromEntries(redactedEntries, snapshots.tradeIds),
    tradeIds: snapshots.tradeIds,
    tabId: currentTabId(),
    entries: redactedEntries,
    protocolLogs: snapshots.protocolLogs.map((item) => stripSecretKeys(scrubUnknown(item))),
  })
}

function utf8Bytes(body: string): number {
  try {
    return new TextEncoder().encode(body).length
  } catch {
    return body.length
  }
}

function encodePayload(
  payload: TesterLogUploadPayload,
  maxBytes: number,
): { body: string; entries: DiagEntry[] } | null {
  const attempts: TesterLogUploadPayload[] = [
    payload,
    { ...payload, protocolLogs: payload.protocolLogs.slice(-2) },
    { ...payload, protocolLogs: [], entries: payload.entries.slice(-40) },
    { ...payload, protocolLogs: [], entries: payload.entries.slice(-10) },
    { ...payload, protocolLogs: [], entries: payload.entries.slice(-3) },
  ]
  for (const attempt of attempts) {
    const cleaned = scrubPayloadSecrets(attempt)
    const body = JSON.stringify(cleaned)
    if (testerLogPayloadContainsSecrets(body)) continue
    if (utf8Bytes(body) <= maxBytes) return { body, entries: cleaned.entries }
  }
  return null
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
    if (utf8Bytes(body) > TESTER_LOG_KEEPALIVE_MAX_BODY) return false
    const blob = new Blob([body], { type: 'application/json' })
    return navigator.sendBeacon(endpoint(), blob)
  } catch {
    return false
  }
}

async function readErrorReason(response: Response): Promise<string> {
  try {
    const text = await response.text()
    if (!text) return `HTTP ${response.status}`
    try {
      const parsed = JSON.parse(text) as { error?: unknown; reason?: unknown }
      const reason = typeof parsed.reason === 'string' ? parsed.reason : ''
      const error = typeof parsed.error === 'string' ? parsed.error : ''
      const detail = [error, reason].filter(Boolean).join(': ')
      return detail ? `HTTP ${response.status} ${detail}` : `HTTP ${response.status}`
    } catch {
      return `HTTP ${response.status}`
    }
  } catch {
    return `HTTP ${response.status}`
  }
}

async function postBody(body: string): Promise<{ ok: boolean; status: number | null; error: string | null }> {
  const bytes = utf8Bytes(body)
  const timeout =
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(8_000)
      : undefined
  const send = async (keepalive: boolean) => {
    const response = await fetch(endpoint(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive,
      signal: timeout,
    })
    if (response && (response.ok || response.status === 204)) {
      return { ok: true, status: response.status, error: null }
    }
    const status = response?.status ?? null
    return { ok: false, status, error: response ? await readErrorReason(response) : 'no response' }
  }
  try {
    // Interval uploads run while the page is open. keepalive is only safe under 64 KiB.
    if (bytes <= TESTER_LOG_KEEPALIVE_MAX_BODY) {
      try {
        return await send(true)
      } catch {
        return await send(false)
      }
    }
    return await send(false)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'network error'
    return { ok: false, status: null, error: message || 'network error' }
  }
}

function claimUploadLock(): boolean {
  const now = Date.now()
  const tabId = currentTabId()
  try {
    const raw = readRaw(TESTER_LOG_LOCK_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as { tabId?: unknown; at?: unknown }
      if (
        typeof parsed.tabId === 'string' &&
        parsed.tabId !== tabId &&
        typeof parsed.at === 'number' &&
        now - parsed.at < LOCK_TTL_MS
      ) {
        return false
      }
    }
    writeRaw(TESTER_LOG_LOCK_KEY, JSON.stringify({ tabId, at: now }))
    return true
  } catch {
    return true
  }
}

function dropSentEntries(sent: DiagEntry[]): void {
  if (sent.length === 0) return
  const sentKeys = new Set(sent.map(entryKey))
  queue = queue.filter((entry) => !sentKeys.has(entryKey(entry)))
}

function dropUnsendableEntries(batch: DiagEntry[]): void {
  const drop = new Set<string>()
  for (const entry of batch) {
    const cleaned = stripSecretKeys(redactEntry(entry)) as DiagEntry
    if (fieldLooksSecret(cleaned)) {
      const withoutData: DiagEntry = { ...cleaned, data: { redacted: true } }
      if (fieldLooksSecret(withoutData)) drop.add(entryKey(entry))
    }
  }
  if (drop.size === 0) return
  queue = queue.filter((entry) => !drop.has(entryKey(entry)))
}

export async function flushTesterLogUpload(options: { beacon?: boolean } = {}): Promise<void> {
  try {
    if (!canUpload()) {
      if (!getTesterLogUploadSettings().enabled) queue = []
      return
    }
    if (inFlight && !options.beacon) {
      if (Date.now() - inFlightSince < IN_FLIGHT_STALE_MS) return
      inFlight = false
    }
    if (!options.beacon && !claimUploadLock()) return
    syncFromDiagLog()
    const snapshots = collectProtocolLogs()
    if (queue.length === 0 && snapshots.protocolLogs.length === 0) return
    const batch = queue.slice()
    dropUnsendableEntries(batch)
    const payload = buildPayload(queue.slice())
    const maxBytes = options.beacon ? TESTER_LOG_KEEPALIVE_MAX_BODY : TESTER_LOG_UPLOAD_MAX_BODY
    const encoded = encodePayload(payload, maxBytes)
    if (!encoded) {
      failUpload('payload could not be encoded')
      return
    }
    if (options.beacon) {
      const sent = sendBeacon(encoded.body)
      if (sent) {
        dropSentEntries(encoded.entries.length ? encoded.entries : batch)
        recordStatus({
          lastSentAt: Date.now(),
          lastAttemptAt: Date.now(),
          lastError: null,
          lastHttpStatus: null,
        })
      } else {
        failUpload('beacon rejected the payload')
      }
      return
    }
    inFlight = true
    inFlightSince = Date.now()
    const result = await postBody(encoded.body)
    if (result.ok) {
      dropSentEntries(encoded.entries.length ? encoded.entries : batch)
      recordStatus({
        lastSentAt: Date.now(),
        lastAttemptAt: Date.now(),
        lastError: null,
        lastHttpStatus: result.status,
      })
    } else {
      failUpload(result.error || 'upload failed', result.status)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'upload failed'
    failUpload(message)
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

export function stopTesterLogUpload(): void {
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
  cachedStatus = null
  cachedView = null
  inFlight = false
  inFlightSince = 0
  lastFailureDiagAt = 0
  lastFailureDiagReason = ''
  stopTesterLogUpload()
}

export function testerLogUploadQueueSizeForTests(): number {
  return queue.length
}

export function testerLogUploadInFlightForTests(): boolean {
  return inFlight
}
