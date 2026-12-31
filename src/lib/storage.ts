const PREFIX = 'bfire:'

export const STORAGE_KEYS = {
  theme: 'theme',
  sandbox: 'sandbox',
  advanced: 'advanced',
  session: 'session',
  lud16: 'lud16',
  trades: 'trades',
  listings: 'listings',
  sellDraft: 'sellDraft',
  relays: 'relays',
  nip46ClientSecret: 'nip46ClientSecret',
  unreadTrades: 'unreadTrades',
  seenTradeWraps: 'seenTradeWraps',
  schemaVersion: 'schemaVersion',
  onboarding: 'onboarding',
  displayName: 'displayName',
  listingStatusTrades: 'listingStatusTrades',
  blossomServer: 'blossomServer',
  userLocation: 'userLocation',
  distanceUnit: 'distanceUnit',
  marketSort: 'marketSort',
  btcUsd: 'btcUsd',
  pendingSwaps: 'pendingSwaps',
  tradeArkBackups: 'tradeArkBackups',
  payoutSweep: 'payoutSweep',
  autoWithdraw: 'autoWithdraw',
  publishedReceipts: 'publishedReceipts',
  hiddenTrades: 'hiddenTrades',
  swapRefundNotified: 'swapRefundNotified',
  pwaInstallDismissed: 'pwaInstallDismissed',
  snapL402Endpoint: 'snapL402Endpoint',
  snapToListEnabled: 'snapToListEnabled',
  recoverySaved: 'recoverySaved',
  tradeOutbox: 'tradeOutbox',
  v03Trades: 'v03Trades',
} as const

const PROTECTED_KEYS = new Set<string>([
  STORAGE_KEYS.session,
  STORAGE_KEYS.lud16,
  STORAGE_KEYS.trades,
  STORAGE_KEYS.nip46ClientSecret,
  STORAGE_KEYS.schemaVersion,
  STORAGE_KEYS.onboarding,
  STORAGE_KEYS.pendingSwaps,
  STORAGE_KEYS.tradeArkBackups,
  STORAGE_KEYS.payoutSweep,
])

const SACRIFICE_ORDER = [STORAGE_KEYS.sellDraft, STORAGE_KEYS.listings, STORAGE_KEYS.relays, STORAGE_KEYS.theme]

function storageAvailable(): boolean {
  try {
    return typeof localStorage !== 'undefined'
  } catch {
    return false
  }
}

function isQuotaError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const name = 'name' in error ? String(error.name) : ''
  const code = 'code' in error ? Number(error.code) : 0
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED' || code === 22 || code === 1014
}

export function loadJson<T>(key: string, fallback: T): T {
  if (!storageAvailable()) return fallback
  try {
    const raw = localStorage.getItem(PREFIX + key)
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function writeRaw(key: string, raw: string): void {
  localStorage.setItem(PREFIX + key, raw)
}

function sacrificeSpace(exceptKey: string): boolean {
  for (const key of SACRIFICE_ORDER) {
    if (key === exceptKey) continue
    if (PROTECTED_KEYS.has(key)) continue
    try {
      if (localStorage.getItem(PREFIX + key) != null) {
        localStorage.removeItem(PREFIX + key)
        return true
      }
    } catch {
      // Keep trying the next disposable key.
    }
  }
  return false
}

export function saveJson(key: string, value: unknown): boolean {
  if (!storageAvailable()) return false
  let raw: string
  try {
    raw = JSON.stringify(value)
  } catch {
    return false
  }

  try {
    writeRaw(key, raw)
    return true
  } catch (error) {
    if (!isQuotaError(error)) return false
  }

  // A large photo or listing must never wipe the saved session, Lightning Address, or trades.
  if (PROTECTED_KEYS.has(key)) {
    while (sacrificeSpace(key)) {
      try {
        writeRaw(key, raw)
        return true
      } catch (error) {
        if (!isQuotaError(error)) return false
      }
    }
    return false
  }

  try {
    writeRaw(key, raw)
    return true
  } catch {
    return false
  }
}

export function removeKey(key: string): void {
  if (!storageAvailable()) return
  try {
    localStorage.removeItem(PREFIX + key)
  } catch {
    // Ignore private-mode or quota failures while clearing.
  }
}

export function readRaw(key: string): string | null {
  if (!storageAvailable()) return null
  try {
    return localStorage.getItem(PREFIX + key)
  } catch {
    return null
  }
}

/**
 * Finished trades the user hid from the Trades list. Kept apart from the trades
 * themselves so Nostr sync, which rewrites `trades`, can never bring a hidden trade back.
 */
export function readHiddenTradeIds(): string[] {
  const raw = loadJson<unknown>(STORAGE_KEYS.hiddenTrades, [])
  if (!Array.isArray(raw)) return []
  return [...new Set(raw.filter((id): id is string => typeof id === 'string' && id.length > 0))]
}

export function saveHiddenTradeIds(ids: Iterable<string>): string[] {
  const next = [...new Set(ids)]
  saveJson(STORAGE_KEYS.hiddenTrades, next)
  return next
}
