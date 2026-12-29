import { describe, expect, it } from 'vitest'
import { firstListingFromRelays, listingFilter, type RelaySubscribe } from '../src/relays.ts'
import { D_TAG, listingEvent, PUBKEY } from './helpers.ts'

describe('fast relay lookup', () => {
  it('asks relays for one matching kind 30402 listing', () => {
    expect(listingFilter(PUBKEY, D_TAG)).toEqual({
      kinds: [30402],
      authors: [PUBKEY],
      '#d': [D_TAG],
      limit: 1,
    })
  })

  it('returns as soon as the first relay yields a matching listing', async () => {
    let closed = 0
    const subscribe: RelaySubscribe = (_relays, _filter, handlers) => {
      setTimeout(() => handlers.onevent(listingEvent()), 15)
      setTimeout(() => handlers.onclose(), 400)
      return {
        close() {
          closed += 1
        },
      }
    }
    const started = Date.now()
    const listing = await firstListingFromRelays(subscribe, ['wss://relay.example'], PUBKEY, D_TAG, 1_000)
    expect(listing?.title).toBe('Leica M6 TTL, black chrome')
    expect(Date.now() - started).toBeLessThan(250)
    expect(closed).toBe(1)
  })

  it('returns null when no relay answers before the timeout', async () => {
    const subscribe: RelaySubscribe = () => ({ close() {} })
    const started = Date.now()
    const listing = await firstListingFromRelays(subscribe, ['wss://relay.example'], PUBKEY, D_TAG, 40)
    expect(listing).toBeNull()
    expect(Date.now() - started).toBeGreaterThanOrEqual(35)
  })
})
