import { normalizeRelayUrl } from './relayList'

const lastSyncAt = new Map<string, number>()

/** Record that a relay answered. Observational only: never changes sockets or queries. */
export function noteRelaySync(url: string, at = Date.now()): void {
  const key = normalizeRelayUrl(url)
  if (!key) return
  const previous = lastSyncAt.get(key) ?? 0
  if (at >= previous) lastSyncAt.set(key, at)
}

export function relayLastSyncAt(url: string): number | null {
  return lastSyncAt.get(normalizeRelayUrl(url)) ?? null
}

export function resetRelaySyncClock(): void {
  lastSyncAt.clear()
}
