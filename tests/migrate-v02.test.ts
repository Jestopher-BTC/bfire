import { beforeEach, describe, expect, it } from 'vitest'
import { migrateToV02, SCHEMA_STORAGE_VERSION } from '../src/lib/migrate'
import { loadJson, saveJson, STORAGE_KEYS } from '../src/lib/storage'

class MemoryStorage {
  #map = new Map<string, string>()
  get length() {
    return this.#map.size
  }
  key(index: number) {
    return [...this.#map.keys()][index] ?? null
  }
  getItem(key: string) {
    return this.#map.has(key) ? this.#map.get(key)! : null
  }
  setItem(key: string, value: string) {
    this.#map.set(String(key), String(value))
  }
  removeItem(key: string) {
    this.#map.delete(key)
  }
  clear() {
    this.#map.clear()
  }
}

describe('v0.2 hard cut', () => {
  beforeEach(() => {
    globalThis.localStorage = new MemoryStorage() as unknown as Storage
  })

  it('clears legacy v0.1 trades, listings, and caches', () => {
    saveJson(STORAGE_KEYS.trades, [{ id: 'old-trade' }])
    saveJson(STORAGE_KEYS.listings, [{ id: 'old-listing' }])
    saveJson(STORAGE_KEYS.sellDraft, { title: 'old draft' })
    saveJson(STORAGE_KEYS.unreadTrades, ['old-trade'])
    saveJson(STORAGE_KEYS.seenTradeWraps, ['wrap-1'])
    saveJson(STORAGE_KEYS.session, { pubkey: 'legacy' })
    saveJson(STORAGE_KEYS.theme, 'dark')

    const result = migrateToV02()
    expect(result.migrated).toBe(true)
    expect(loadJson(STORAGE_KEYS.trades, [])).toEqual([])
    expect(loadJson(STORAGE_KEYS.listings, [])).toEqual([])
    expect(loadJson(STORAGE_KEYS.sellDraft, null)).toBeNull()
    expect(loadJson(STORAGE_KEYS.unreadTrades, [])).toEqual([])
    expect(loadJson(STORAGE_KEYS.seenTradeWraps, [])).toEqual([])
    expect(loadJson(STORAGE_KEYS.session, null)).toBeNull()
    expect(loadJson(STORAGE_KEYS.theme, '')).toBe('dark')
    expect(loadJson(STORAGE_KEYS.schemaVersion, '')).toBe(SCHEMA_STORAGE_VERSION)
  })

  it('does not wipe v0.2 data on a later boot', () => {
    migrateToV02()
    saveJson(STORAGE_KEYS.trades, [{ id: 'kept' }])
    const second = migrateToV02()
    expect(second.migrated).toBe(false)
    expect(loadJson(STORAGE_KEYS.trades, [])).toEqual([{ id: 'kept' }])
  })
})
