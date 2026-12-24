import { PROTOCOL_VERSION } from '../protocol/constants'
import { loadJson, removeKey, saveJson, STORAGE_KEYS } from './storage'

export const SCHEMA_STORAGE_VERSION = PROTOCOL_VERSION

/** v0.1 caches that must not survive the v0.2 hard cut. */
export const LEGACY_V01_STORAGE_KEYS = [
  STORAGE_KEYS.session,
  STORAGE_KEYS.trades,
  STORAGE_KEYS.listings,
  STORAGE_KEYS.sellDraft,
  STORAGE_KEYS.unreadTrades,
  STORAGE_KEYS.seenTradeWraps,
  STORAGE_KEYS.onboarding,
] as const

export interface MigrationResult {
  migrated: boolean
  cleared: string[]
  from: string | null
  to: string
}

export function readSchemaVersion(): string | null {
  const stored = loadJson<string | null>(STORAGE_KEYS.schemaVersion, null)
  return typeof stored === 'string' && stored ? stored : null
}

export function migrateToV02(): MigrationResult {
  const from = readSchemaVersion()
  if (from === SCHEMA_STORAGE_VERSION) {
    return { migrated: false, cleared: [], from, to: SCHEMA_STORAGE_VERSION }
  }

  const cleared: string[] = []
  for (const key of LEGACY_V01_STORAGE_KEYS) {
    removeKey(key)
    cleared.push(key)
  }
  saveJson(STORAGE_KEYS.schemaVersion, SCHEMA_STORAGE_VERSION)
  return { migrated: true, cleared, from, to: SCHEMA_STORAGE_VERSION }
}
