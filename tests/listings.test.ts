import { describe, expect, it } from 'vitest'
import { getPublicKey } from 'nostr-tools/pure'
import { hexToBytes } from '../src/lib/bytes'
import { unsignedListingEvent } from '../src/protocol/listing'
import { sampleBtcOffers, sampleListings } from '../src/sandbox/samples'
import { buildHandlerEvent } from '../src/protocol/handler'
import { createBackupEvent } from '../src/nostr/backup'
import { wrapHandshake } from '../src/nostr/messages'
import { DEFAULT_RELAYS, LEGACY_DEFAULT_RELAYS, PREVIOUS_DEFAULT_RELAYS } from '../src/protocol/constants'
import { activeRelays, migrateStoredRelays } from '../src/nostr/relayList'

const draft = {
  title: 'Film camera',
  summary: 'Works well',
  description: 'Works well',
  priceSats: 42000,
  geohash: '9q8yy',
  location: 'San Francisco',
  bondRatio: 1,
  timeoutSec: 3600,
  forfeit: 'opensats@npub.cash',
  expirationHours: 24,
  image: '/listings/camera.svg',
  category: 'goods',
}

function hasProtectedTag(tags: string[][]): boolean {
  return tags.some((tag) => tag[0] === '-')
}

describe('public event tags', () => {
  it('does not mark public listings as NIP-70 protected', () => {
    const unsigned = unsignedListingEvent(draft, 'aa'.repeat(32))
    expect(unsigned.kind).toBe(30402)
    expect(hasProtectedTag(unsigned.tags)).toBe(false)
    expect(unsigned.tags.some((tag) => tag[0] === 't' && tag[1] === 'bfire')).toBe(true)
  })

  it('does not mark sample listings as NIP-70 protected', () => {
    for (const listing of sampleListings()) {
      expect(hasProtectedTag(listing.event.tags)).toBe(false)
    }
  })

  it('does not mark sample BTC offers as NIP-70 protected', () => {
    for (const listing of sampleBtcOffers()) {
      expect(hasProtectedTag(listing.event.tags)).toBe(false)
      expect(listing.event.tags.some((tag) => tag[0] === 't' && tag[1] === 'bfire-btc')).toBe(true)
    }
  })

  it('does not mark other public BFire events as NIP-70 protected', () => {
    const handler = buildHandlerEvent('11'.repeat(32), 'https://bfire.org')
    expect(hasProtectedTag(handler.tags)).toBe(false)

    const backup = createBackupEvent({
      method: 'ephemeral',
      pubkey: 'aa'.repeat(32),
      npub: 'npub1test',
      secretHex: '11'.repeat(32),
      lud16: 'seller@strike.me',
      arkSecretHex: '22'.repeat(32),
      arkPubkey: '33'.repeat(32),
    })
    expect(hasProtectedTag(backup.tags)).toBe(false)

    const senderSecret = '11'.repeat(32)
    const recipientSecret = '22'.repeat(32)
    const wrapped = wrapHandshake(
      senderSecret,
      getPublicKey(hexToBytes(recipientSecret)),
      getPublicKey(hexToBytes(senderSecret)),
      {
        bf: '0.2',
        type: 'trade.propose',
        tradeId: 'trade_1',
      } as never,
    )
    expect(hasProtectedTag(wrapped.wrap.tags)).toBe(false)
  })
})

describe('relay list migration', () => {
  it('uses the refreshed defaults when nothing was saved', () => {
    expect(migrateStoredRelays([])).toEqual([])
    expect(activeRelays([])).toEqual(DEFAULT_RELAYS)
    expect(DEFAULT_RELAYS).not.toContain('wss://relay.nostr.band')
    expect(DEFAULT_RELAYS).not.toContain('wss://relay.damus.io')
    expect(DEFAULT_RELAYS).toEqual([
      'wss://relay.primal.net',
      'wss://nos.lol',
      'wss://relay.ditto.pub',
      'wss://nostr.bitcoiner.social',
      'wss://offchain.pub',
    ])
  })

  it('replaces a saved copy of the old default list with the refreshed defaults', () => {
    expect(migrateStoredRelays(LEGACY_DEFAULT_RELAYS)).toEqual([])
    expect(activeRelays(LEGACY_DEFAULT_RELAYS)).toEqual(DEFAULT_RELAYS)
    expect(migrateStoredRelays([...LEGACY_DEFAULT_RELAYS].reverse())).toEqual([])
    expect(migrateStoredRelays(PREVIOUS_DEFAULT_RELAYS)).toEqual([])
    expect(activeRelays(PREVIOUS_DEFAULT_RELAYS)).toEqual(DEFAULT_RELAYS)
  })

  it('keeps an explicitly customized relay list', () => {
    const custom = ['wss://relay.example', 'wss://nos.lol']
    expect(migrateStoredRelays(custom)).toEqual(custom)
    expect(activeRelays(custom)).toEqual(custom)
  })

  it('never connects existing profiles to retired Damus relays', () => {
    expect(activeRelays([])).not.toContain('wss://relay.damus.io')
    expect(activeRelays(PREVIOUS_DEFAULT_RELAYS)).not.toContain('wss://relay.damus.io')
    expect(activeRelays(LEGACY_DEFAULT_RELAYS)).not.toContain('wss://relay.damus.io')
    expect(activeRelays(['wss://relay.damus.io', 'wss://relay.example'])).toEqual(['wss://relay.example'])
    expect(activeRelays(['wss://relay.damus.io'])).toEqual(DEFAULT_RELAYS)
  })
})
