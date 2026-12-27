import { describe, expect, it, vi } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import type { Session } from '../src/types'

const queryEvents = vi.fn(async () => [])
const subscribeEvents = vi.fn(() => ({ close: () => {} }))

vi.mock('../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/relays')>()
  return {
    ...actual,
    queryEvents: (...args: unknown[]) => queryEvents(...args),
    subscribeEvents: (...args: unknown[]) => subscribeEvents(...args),
  }
})

describe('trade wrap relay filters', () => {
  it('queries and subscribes only to the trade pubkey, never the main npub', async () => {
    const { fetchTradeWraps, subscribeTradeWraps, tradeWrapFilter } = await import('../src/nostr/tradeSync')
    const main = generateSecretKey()
    const trade = generateSecretKey()
    const session: Session = {
      method: 'nip46',
      pubkey: getPublicKey(main),
      npub: 'npub1test',
      lud16: 'buyer@strike.me',
      arkSecretHex: bytesToHex(generateSecretKey()),
      arkPubkey: getPublicKey(generateSecretKey()),
      tradeSecretHex: bytesToHex(trade),
      tradePubkey: getPublicKey(trade),
      vaultUnlocked: true,
    }

    await fetchTradeWraps(session, ['wss://relay.example'])
    subscribeTradeWraps(session, ['wss://relay.example'], () => {})

    const filters = [
      ...queryEvents.mock.calls.map((call) => call[0]),
      ...subscribeEvents.mock.calls.map((call) => call[0]),
      tradeWrapFilter(session.tradePubkey!),
    ]
    expect(filters.length).toBeGreaterThan(0)
    expect(queryEvents.mock.calls.length).toBeGreaterThan(0)
    for (const call of queryEvents.mock.calls) {
      expect(call[2]).toEqual(['wss://relay.example'])
    }
    for (const filter of filters) {
      expect(filter).toMatchObject({ kinds: [1059], '#p': [session.tradePubkey], limit: 500 })
      expect(filter['#p']).not.toContain(session.pubkey)
    }
  })
})
