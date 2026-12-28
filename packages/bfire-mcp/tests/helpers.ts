import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Event as NostrEvent, Filter } from 'nostr-tools'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { signListingWithKey, type ListingDraft } from '../../../src/protocol/listing'
import { DEFAULT_BOND_RATIO, DEFAULT_TIMEOUT_SEC } from '../../../src/protocol/constants'
import { encodeGeohash } from '../../../src/lib/geohash'
import type { RelayClient } from '../src/relays'
import { createRuntime, type Runtime } from '../src/runtime'
import { loadOrCreateIdentity } from '../src/identity'
import { DEFAULT_POLICY } from '../src/policy'

export function tempEnv(): NodeJS.ProcessEnv {
  const dir = mkdtempSync(join(tmpdir(), 'bfire-mcp-'))
  return {
    ...process.env,
    BFIRE_MCP_STATE_DIR: dir,
    BFIRE_MCP_PAYOUT_LUD16: 'agent@example.com',
  }
}

export function sampleDraft(overrides: Partial<ListingDraft> = {}): ListingDraft {
  return {
    title: 'Cast iron skillet',
    summary: 'Seasoned 12-inch skillet',
    description: 'Pickup in town.',
    priceSats: 20_000,
    geohash: encodeGeohash(30.27, -97.74, 5),
    location: 'Austin',
    bondRatio: DEFAULT_BOND_RATIO,
    timeoutSec: DEFAULT_TIMEOUT_SEC,
    forfeit: 'bfire@ambosspay.com',
    expirationHours: 72,
    image: 'https://blossom.primal.net/example.jpg',
    images: ['https://blossom.primal.net/example.jpg'],
    category: 'goods',
    fulfillment: 'meetup',
    tradePubkey: getPublicKey(generateSecretKey()),
    ...overrides,
  }
}

export function sampleListingEvent(overrides: Partial<ListingDraft> = {}): NostrEvent {
  return signListingWithKey(sampleDraft(overrides), generateSecretKey())
}

export function mockRelays(events: NostrEvent[] = []): RelayClient & { published: NostrEvent[] } {
  const published: NostrEvent[] = []
  return {
    published,
    async query(filter: Filter) {
      return events.filter((event) => {
        if (filter.kinds && !filter.kinds.includes(event.kind)) return false
        if (filter.authors && !filter.authors.includes(event.pubkey)) return false
        const d = filter['#d']?.[0]
        if (d && !event.tags.some((tag) => tag[0] === 'd' && tag[1] === d)) return false
        return true
      })
    },
    async publish(event: NostrEvent) {
      published.push(event)
      events.push(event)
      return { ok: 1, failed: 0 }
    },
  }
}

export function testRuntime(events: NostrEvent[] = [], env = tempEnv()): Runtime & { relays: ReturnType<typeof mockRelays> } {
  const relays = mockRelays(events)
  const identity = loadOrCreateIdentity(env)
  return {
    ...createRuntime({
      env,
      relays,
      identity,
      policy: { ...DEFAULT_POLICY, payout_lightning_address: 'agent@example.com' },
    }),
    relays,
  }
}
