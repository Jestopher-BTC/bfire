import { DEFAULT_RELAYS, LEGACY_DEFAULT_RELAYS, PREVIOUS_DEFAULT_RELAYS, RETIRED_RELAYS } from '../protocol/constants'

const RETIRED_RELAY_SET = new Set(RETIRED_RELAYS.map((relay) => relay.replace(/\/+$/, '')))

export function normalizeRelayUrl(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

export function isRetiredRelay(url: string): boolean {
  return RETIRED_RELAY_SET.has(normalizeRelayUrl(url))
}

export function uniqueRelays(relays: string[]): string[] {
  const seen = new Set<string>()
  const next: string[] = []
  for (const relay of relays) {
    const normalized = normalizeRelayUrl(relay)
    if (!normalized || seen.has(normalized)) continue
    seen.add(normalized)
    next.push(normalized)
  }
  return next
}

export function withoutRetiredRelays(relays: string[]): string[] {
  return uniqueRelays(relays).filter((relay) => !isRetiredRelay(relay))
}

function sameRelaySet(left: string[], right: string[]): boolean {
  const a = uniqueRelays(left).slice().sort()
  const b = uniqueRelays(right).slice().sort()
  return a.length === b.length && a.every((value, index) => value === b[index])
}

export function migrateStoredRelays(stored: unknown): string[] {
  if (!Array.isArray(stored)) return []
  const relays = uniqueRelays(stored.filter((item): item is string => typeof item === 'string'))
  if (relays.length === 0) return []
  if (
    sameRelaySet(relays, DEFAULT_RELAYS) ||
    sameRelaySet(relays, PREVIOUS_DEFAULT_RELAYS) ||
    sameRelaySet(relays, LEGACY_DEFAULT_RELAYS)
  ) {
    return []
  }
  return withoutRetiredRelays(relays)
}

export function activeRelays(customRelays: string[] = []): string[] {
  const migrated = migrateStoredRelays(customRelays)
  return migrated.length ? migrated : DEFAULT_RELAYS
}
