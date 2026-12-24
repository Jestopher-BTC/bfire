import { SimplePool } from 'nostr-tools/pool'
import type { Event as NostrEvent, Filter } from 'nostr-tools'
import { DEFAULT_RELAYS, LISTING_KIND } from '../protocol/constants'

const pool = new SimplePool()

export async function fetchListings(timeoutMs = 3500): Promise<NostrEvent[]> {
  const filter: Filter = { kinds: [LISTING_KIND], '#t': ['bfire'], limit: 80 }
  try {
    const events = await Promise.race([
      pool.querySync(DEFAULT_RELAYS, filter),
      new Promise<NostrEvent[]>((_, reject) => {
        setTimeout(() => reject(new Error('relay timeout')), timeoutMs)
      }),
    ])
    const byAddr = new Map<string, NostrEvent>()
    for (const event of events) {
      const d = event.tags.find((t) => t[0] === 'd')?.[1]
      if (!d) continue
      const key = `${event.pubkey}:${d}`
      const prev = byAddr.get(key)
      if (!prev || event.created_at > prev.created_at) byAddr.set(key, event)
    }
    return [...byAddr.values()]
  } catch {
    return []
  }
}

export async function publishEvent(event: NostrEvent): Promise<{ ok: string[]; failed: string[] }> {
  const ok: string[] = []
  const failed: string[] = []
  await Promise.all(
    DEFAULT_RELAYS.map(async (relay) => {
      try {
        await pool.publish([relay], event)
        ok.push(relay)
      } catch {
        failed.push(relay)
      }
    }),
  )
  return { ok, failed }
}

export async function publishWraps(wraps: NostrEvent[]): Promise<void> {
  await Promise.all(wraps.map((wrap) => publishEvent(wrap)))
}
