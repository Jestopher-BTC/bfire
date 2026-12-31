import { ARKADE_NETWORK } from '../protocol/constants'
import { appCommit, appVersion } from './appBuild'
import { loadJson, STORAGE_KEYS } from './storage'

export const DIAG_SETTINGS_KEY = 'bfire.diag.v1'
export const DIAG_LOG_KEY = 'bfire.diag.log.v1'
export const DIAG_MAX_ENTRIES = 300
export const DIAG_FLUSH_MS = 1500
export const DIAG_BATCH_SIZE = 10
/** Beta/testing default: keep local sanitized logs on, but do not stream them until account creation or an explicit opt-in. */
export const DIAG_DEFAULT_ENABLED = true
export const DIAG_DEFAULT_REMOTE_ENABLED = false
export const DIAG_ACCOUNT_REMOTE_LABEL =
  'Send error reports to help us fix problems'

export type DiagCategory = 'nostr' | 'trade' | 'arkade' | 'auth' | 'ui' | 'error'
export type DiagLevel = 'info' | 'warn' | 'error'

export interface DiagSettings {
  enabled: boolean
  remoteEnabled: boolean
  remoteOptIn: boolean
  deviceId: string
}

export interface DiagEntry {
  ts: number
  deviceId: string
  category: DiagCategory
  event: string
  level: DiagLevel
  data?: Record<string, unknown>
}

export interface DiagnosticExport {
  deviceId: string
  appVersion: string
  appCommit: string
  mode: 'practice' | 'live'
  network: string
  exportedAt: string
  entries: DiagEntry[]
}

const SECRET_FIELD_NAMES = new Set(['secret', 'nsec', 'privkey', 'privatekey', 'authorization', 'authheader'])

const MESSAGE_FIELD_NAMES = new Set([
  'content',
  'plaintext',
  'plain',
  'decrypted',
  'rumor',
  'payload',
  'messagebody',
  'raw',
  'text',
  'details',
  'handoffdetails',
  'deliverydetails',
  'deliveryhistory',
  'address',
  'shippingaddress',
  'note',
  'cancelnote',
  'lat',
  'lng',
  'lon',
  'latitude',
  'longitude',
  'what3words',
  'w3w',
  'coordinates',
  'pin',
  'approxlat',
  'approxlng',
])

const PUBKEY_FIELD_NAMES = new Set([
  'pubkey',
  'counterparty',
  'buyerpubkey',
  'sellerpubkey',
  'rumorpubkey',
  'sessionpubkey',
  'author',
])

const NSEC_PREFIX = ['ns', 'ec', '1'].join('')
const BUNKER_SCHEME = ['bun', 'ker://'].join('')
const BUNKER_SECRET_PARAM = ['sec', 'ret='].join('')
const NSEC_RE = new RegExp(`${NSEC_PREFIX}[a-z0-9]+`, 'gi')
const BUNKER_SECRET_RE = new RegExp(`${BUNKER_SCHEME}[^\\s"'\\\\]*${BUNKER_SECRET_PARAM}[^\\s"'\\\\]*`, 'gi')
const HEX64_RE = /^[0-9a-f]{64}$/i

const listeners = new Set<() => void>()

let memoryEntries: DiagEntry[] | null = null
let pendingRemote: DiagEntry[] = []
let flushTimer: ReturnType<typeof setTimeout> | null = null
let flushInstalled = false
let flushing = false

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

function removeRaw(key: string): void {
  if (!storageAvailable()) return
  try {
    localStorage.removeItem(key)
  } catch {
    // Ignore private-mode failures while clearing diagnostics.
  }
}

function randomDeviceId(): string {
  const bytes = new Uint8Array(3)
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(bytes)
    } else {
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256)
    }
  } catch {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256)
  }
  return `dev-${[...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

function isDeviceId(value: unknown): value is string {
  return typeof value === 'string' && /^dev-[0-9a-f]{6}$/i.test(value)
}

function parseDiagFlag(value: unknown, fallback: boolean): boolean {
  if (value === true || value === 'true' || value === '1' || value === 1) return true
  if (value === false || value === 'false' || value === '0' || value === 0) return false
  return fallback
}

function defaultDiagSettings(deviceId = randomDeviceId()): DiagSettings {
  return {
    enabled: DIAG_DEFAULT_ENABLED,
    remoteEnabled: DIAG_DEFAULT_REMOTE_ENABLED,
    remoteOptIn: false,
    deviceId,
  }
}

function hasAccountSession(): boolean {
  const raw = readRaw('bfire:session')
  if (!raw) return false
  try {
    const parsed = JSON.parse(raw) as { pubkey?: unknown }
    return typeof parsed?.pubkey === 'string' && parsed.pubkey.length > 0
  } catch {
    return false
  }
}

function parseSettings(raw: string | null): DiagSettings | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<DiagSettings>
    if (!parsed || typeof parsed !== 'object') return null
    const remoteOptIn = parsed.remoteOptIn === true
    const storedRemote = parseDiagFlag(parsed.remoteEnabled, DIAG_DEFAULT_REMOTE_ENABLED)
    // PR #99 persisted remote-on for every first visit. That is not an explicit opt-in,
    // so anonymous visitors stay off until they create an account or turn Logs on.
    const remoteEnabled = storedRemote && (remoteOptIn || hasAccountSession())
    return {
      enabled: parseDiagFlag(parsed.enabled, DIAG_DEFAULT_ENABLED),
      remoteEnabled,
      remoteOptIn,
      deviceId: isDeviceId(parsed.deviceId) ? parsed.deviceId : randomDeviceId(),
    }
  } catch {
    return null
  }
}

function persistSettings(settings: DiagSettings): void {
  writeRaw(DIAG_SETTINGS_KEY, JSON.stringify(settings))
}

function notify(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // UI listeners must never break logging.
    }
  }
}

function loadEntries(): DiagEntry[] {
  if (memoryEntries) return memoryEntries
  const raw = readRaw(DIAG_LOG_KEY)
  if (!raw) {
    memoryEntries = []
    return memoryEntries
  }
  try {
    const parsed = JSON.parse(raw) as unknown
    memoryEntries = Array.isArray(parsed) ? parsed.filter(isDiagEntry).slice(-DIAG_MAX_ENTRIES) : []
  } catch {
    memoryEntries = []
  }
  return memoryEntries
}

function isDiagEntry(value: unknown): value is DiagEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as Partial<DiagEntry>
  return typeof entry.ts === 'number' && typeof entry.event === 'string' && typeof entry.category === 'string'
}

function persistEntries(entries: DiagEntry[]): void {
  const trimmed = entries.slice(-DIAG_MAX_ENTRIES)
  memoryEntries = trimmed
  if (!writeRaw(DIAG_LOG_KEY, JSON.stringify(trimmed))) {
    // Quota or private mode: keep the in-memory ring and drop the oldest half if needed.
    if (trimmed.length > 1) {
      const slim = trimmed.slice(Math.floor(trimmed.length / 2))
      memoryEntries = slim
      writeRaw(DIAG_LOG_KEY, JSON.stringify(slim))
    }
  }
}

function fieldName(key: string | undefined): string {
  return (key ?? '').replace(/[^a-z0-9]/gi, '').toLowerCase()
}

function redactString(value: string): string {
  return value.replace(NSEC_RE, '[redacted]').replace(BUNKER_SECRET_RE, `${BUNKER_SCHEME}[redacted]`)
}

function looksLikeSecretField(key: string | undefined): boolean {
  const name = fieldName(key)
  if (!name) return false
  if (SECRET_FIELD_NAMES.has(name)) return true
  return (
    name.includes('secret') ||
    name.includes('seed') ||
    name.includes('passphrase') ||
    name.endsWith('privkey') ||
    name.endsWith('privatekey')
  )
}

function looksLikeMessageField(key: string | undefined): boolean {
  return MESSAGE_FIELD_NAMES.has(fieldName(key))
}

function looksLikePubkeyField(key: string | undefined): boolean {
  const name = fieldName(key)
  return PUBKEY_FIELD_NAMES.has(name) || name.endsWith('pubkey')
}

export function sanitizeDiagValue(value: unknown, key?: string, depth = 0): unknown {
  if (looksLikeSecretField(key) || looksLikeMessageField(key)) return '[redacted]'
  if (value == null) return value
  if (typeof value === 'string') {
    const redacted = redactString(value)
    if (looksLikePubkeyField(key) && HEX64_RE.test(redacted)) return redacted.slice(0, 8)
    if (looksLikeSecretField(key) && HEX64_RE.test(redacted)) return '[redacted]'
    return redacted.length > 500 ? `${redacted.slice(0, 500)}…` : redacted
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (depth >= 4) return '[truncated]'
  if (Array.isArray(value)) {
    return value.slice(0, 40).map((item) => sanitizeDiagValue(item, key, depth + 1))
  }
  if (typeof value === 'object') {
    const output: Record<string, unknown> = {}
    for (const [childKey, childValue] of Object.entries(value as Record<string, unknown>)) {
      output[childKey] = sanitizeDiagValue(childValue, childKey, depth + 1)
    }
    return output
  }
  return String(value)
}

export function sanitizeDiagData(data: unknown): Record<string, unknown> | undefined {
  if (data == null) return undefined
  const sanitized = sanitizeDiagValue(data)
  if (!sanitized || typeof sanitized !== 'object' || Array.isArray(sanitized)) {
    return { value: sanitized }
  }
  return sanitized as Record<string, unknown>
}

export function getDiagSettings(): DiagSettings {
  const raw = readRaw(DIAG_SETTINGS_KEY)
  const stored = parseSettings(raw)
  if (stored) {
    const serialized = JSON.stringify(stored)
    if (!raw || raw !== serialized) persistSettings(stored)
    return stored
  }
  const created = defaultDiagSettings()
  persistSettings(created)
  return created
}

export function peekDiagSettings(): DiagSettings {
  return parseSettings(readRaw(DIAG_SETTINGS_KEY)) ?? defaultDiagSettings('dev-000000')
}

function currentSettings(): DiagSettings {
  // Persist a real device id on first use so default-on sessions do not log as dev-000000.
  return getDiagSettings()
}

export function setDiagEnabled(enabled: boolean): DiagSettings {
  const current = getDiagSettings()
  const next: DiagSettings = {
    ...current,
    enabled,
    remoteEnabled: enabled ? current.remoteEnabled : false,
    remoteOptIn: enabled ? current.remoteOptIn : false,
  }
  persistSettings(next)
  if (!next.enabled) {
    pendingRemote = []
    clearFlushTimer()
  } else {
    installFlushHandlers()
  }
  notify()
  return next
}

export function setDiagRemoteEnabled(remoteEnabled: boolean): DiagSettings {
  const current = getDiagSettings()
  const nextRemote = current.enabled ? remoteEnabled : false
  const next: DiagSettings = {
    ...current,
    remoteEnabled: nextRemote,
    remoteOptIn: nextRemote,
  }
  persistSettings(next)
  if (next.enabled && next.remoteEnabled) installFlushHandlers()
  if (!next.remoteEnabled) {
    pendingRemote = []
    clearFlushTimer()
  }
  notify()
  return next
}

/** Apply the account-creation checkbox: default on shares logs, unchecked persists opt-out. */
export function applyAccountCreationDiagPreference(shareRemote: boolean): DiagSettings {
  const current = getDiagSettings()
  if (!current.enabled && shareRemote) setDiagEnabled(true)
  return setDiagRemoteEnabled(shareRemote)
}

function canStreamRemote(settings: DiagSettings): boolean {
  if (!settings.enabled || !settings.remoteEnabled) return false
  return settings.remoteOptIn || hasAccountSession()
}

export function subscribeDiagLog(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getDiagnosticLogCount(): number {
  if (!currentSettings().enabled && !memoryEntries && !readRaw(DIAG_LOG_KEY)) return 0
  return loadEntries().length
}

export function diagEndpoint(): string {
  try {
    const fromEnv = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_DIAG_ENDPOINT : undefined
    if (typeof fromEnv === 'string' && fromEnv.trim()) return fromEnv.trim()
  } catch {
    // Fall through to the default collector path.
  }
  return '/api/debug-log'
}

function clearFlushTimer(): void {
  if (flushTimer != null) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
}

function scheduleFlush(): void {
  if (flushTimer != null) return
  flushTimer = setTimeout(() => {
    flushTimer = null
    void flushDiagnosticLog()
  }, DIAG_FLUSH_MS)
}

function installFlushHandlers(): void {
  if (flushInstalled) return
  if (typeof document === 'undefined' || typeof window === 'undefined') return
  flushInstalled = true
  const flush = () => {
    void flushDiagnosticLog()
  }
  document.addEventListener('visibilitychange', flush)
  window.addEventListener('pagehide', flush)
}

export async function flushDiagnosticLog(): Promise<void> {
  const settings = currentSettings()
  if (!canStreamRemote(settings)) {
    pendingRemote = []
    return
  }
  if (flushing || pendingRemote.length === 0) return
  const batch = pendingRemote
  pendingRemote = []
  flushing = true
  try {
    const body = JSON.stringify({
      deviceId: settings.deviceId,
      appVersion: appVersion(),
      appCommit: appCommit(),
      network: ARKADE_NETWORK,
      sentAt: new Date().toISOString(),
      entries: batch,
    })
    await fetch(diagEndpoint(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
    })
  } catch {
    // Diagnostic streaming must never break or slow the app.
  } finally {
    flushing = false
  }
}

function queueRemote(entry: DiagEntry): void {
  const settings = currentSettings()
  if (!canStreamRemote(settings)) return
  pendingRemote.push(entry)
  installFlushHandlers()
  if (pendingRemote.length >= DIAG_BATCH_SIZE) {
    clearFlushTimer()
    void flushDiagnosticLog()
    return
  }
  scheduleFlush()
}

export function diagLog(
  category: DiagCategory,
  event: string,
  data?: Record<string, unknown>,
  level: DiagLevel = 'info',
): void {
  try {
    const settings = currentSettings()
    if (!settings.enabled) return
    const entry: DiagEntry = {
      ts: Date.now(),
      deviceId: settings.deviceId,
      category,
      event,
      level,
      data: sanitizeDiagData(data),
    }
    const next = [...loadEntries(), entry].slice(-DIAG_MAX_ENTRIES)
    persistEntries(next)
    queueRemote(entry)
    notify()
  } catch {
    // Logging is best-effort and must never throw into app flows.
  }
}

function currentMode(): 'practice' | 'live' {
  try {
    return loadJson(STORAGE_KEYS.sandbox, true) ? 'practice' : 'live'
  } catch {
    return 'practice'
  }
}

export function exportDiagnosticLog(): DiagnosticExport {
  const settings = getDiagSettings()
  return {
    deviceId: settings.deviceId,
    appVersion: appVersion(),
    appCommit: appCommit(),
    mode: currentMode(),
    network: ARKADE_NETWORK,
    exportedAt: new Date().toISOString(),
    entries: settings.enabled ? [...loadEntries()] : [],
  }
}

export function clearDiagnosticLog(): void {
  memoryEntries = []
  pendingRemote = []
  clearFlushTimer()
  removeRaw(DIAG_LOG_KEY)
  notify()
}

/** Test helper: drop in-memory state so Vitest cases start from a clean slate. */
export function resetDiagLogForTests(): void {
  memoryEntries = null
  pendingRemote = []
  flushing = false
  clearFlushTimer()
}
