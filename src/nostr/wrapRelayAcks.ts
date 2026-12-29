import { normalizeRelayUrl } from './relayList'

/** Event id → relays that OK'd that exact wrap during this session. */
const okByEvent = new Map<string, Set<string>>()

export function noteWrapRelayOk(eventId: string, relays: string[]): void {
  if (!eventId) return
  const current = okByEvent.get(eventId) ?? new Set<string>()
  for (const relay of relays) {
    const normalized = normalizeRelayUrl(relay)
    if (normalized) current.add(normalized)
  }
  okByEvent.set(eventId, current)
}

export function relaysMissingWrapOk(eventId: string, relays: string[]): string[] {
  const acked = okByEvent.get(eventId)
  const missing: string[] = []
  const seen = new Set<string>()
  for (const relay of relays) {
    const normalized = normalizeRelayUrl(relay)
    if (!normalized || seen.has(normalized)) continue
    seen.add(normalized)
    if (acked?.has(normalized)) continue
    missing.push(normalized)
  }
  return missing
}

export function wrapRelayOkCount(eventId: string): number {
  return okByEvent.get(eventId)?.size ?? 0
}

export function resetWrapRelayAcks(): void {
  okByEvent.clear()
}
