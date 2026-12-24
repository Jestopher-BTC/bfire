import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BunkerPointer } from 'nostr-tools/nip46'
import type { EventTemplate } from 'nostr-tools/pure'
import type { Session } from '../src/types'

const bunkerPubkey = 'dd'.repeat(32)
const userPubkey = 'aa'.repeat(32)
const clientSecretHex = 'ee'.repeat(32)
const pairingSecret = 'fresh-bunker-secret'

const nip46 = vi.hoisted(() => {
  const pairingSecret = 'fresh-bunker-secret'
  const userPubkey = 'aa'.repeat(32)
  const fromBunkerCalls: Array<{ secret: string | null; pubkey: string }> = []
  let connectCalls = 0
  let signCalls = 0
  let paired = true
  let expectedSecret: string | null = pairingSecret

  function reset() {
    fromBunkerCalls.length = 0
    connectCalls = 0
    signCalls = 0
    paired = true
    expectedSecret = pairingSecret
  }

  function fromBunker(_clientSecret: Uint8Array, pointer: BunkerPointer) {
    fromBunkerCalls.push({ secret: pointer.secret, pubkey: pointer.pubkey })
    return {
      bp: { pubkey: pointer.pubkey, relays: pointer.relays, secret: pointer.secret },
      async connect() {
        connectCalls += 1
        if (!pointer.secret) throw new Error('invalid secret')
        if (expectedSecret && pointer.secret !== expectedSecret) throw new Error('invalid secret')
        paired = true
      },
      async getPublicKey() {
        if (!paired) throw new Error('unauthorized')
        return userPubkey
      },
      async signEvent(event: EventTemplate) {
        signCalls += 1
        if (!paired) throw new Error('invalid secret')
        return {
          ...event,
          id: '11'.repeat(32),
          pubkey: userPubkey,
          sig: '22'.repeat(64),
        }
      },
      async close() {},
    }
  }

  return {
    fromBunkerCalls,
    fromBunker,
    reset,
    setPaired(value: boolean) {
      paired = value
    },
    get connectCalls() {
      return connectCalls
    },
    get signCalls() {
      return signCalls
    },
  }
})

vi.mock('nostr-tools/nip46', async (importOriginal) => {
  const actual = await importOriginal<typeof import('nostr-tools/nip46')>()
  return {
    ...actual,
    BunkerSigner: {
      fromBunker: nip46.fromBunker,
      fromURI: actual.BunkerSigner.fromURI,
    },
  }
})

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

const unsigned: EventTemplate = {
  kind: 30402,
  created_at: 1_700_000_000,
  tags: [['d', 'listing']],
  content: 'camera',
}

function restoredSession(): Session {
  return {
    method: 'nip46',
    pubkey: userPubkey,
    npub: 'npub1test',
    lud16: 'jesse@strike.me',
    arkSecretHex: 'bb'.repeat(32),
    arkPubkey: 'cc'.repeat(32),
    bunkerUri: `bunker://${bunkerPubkey}?relay=wss://relay.primal.net`,
    nip46ClientSecretHex: clientSecretHex,
  }
}

describe('NIP-46 bunker connect and restore', () => {
  beforeEach(async () => {
    nip46.reset()
    globalThis.localStorage = new MemoryStorage() as unknown as Storage
    const auth = await import('../src/nostr/auth')
    await auth.resetNip46BunkerCache()
    localStorage.setItem('bfire:nip46ClientSecret', JSON.stringify(clientSecretHex))
  })

  afterEach(async () => {
    const auth = await import('../src/nostr/auth')
    await auth.resetNip46BunkerCache()
  })

  it('signs a restored session without sending an empty-secret connect RPC', async () => {
    const auth = await import('../src/nostr/auth')
    const signed = await auth.signEventWithSession(restoredSession(), unsigned)

    expect(signed.pubkey).toBe(userPubkey)
    expect(nip46.connectCalls).toBe(0)
    expect(nip46.fromBunkerCalls).toEqual([{ secret: null, pubkey: bunkerPubkey }])
    expect(nip46.signCalls).toBe(1)
  })

  it('sends a fresh bunker:// secret even when a client key already exists', async () => {
    const auth = await import('../src/nostr/auth')
    const session = await auth.connectNip46(
      `bunker://${bunkerPubkey}?relay=wss://relay.primal.net&secret=${pairingSecret}`,
      'jesse@strike.me',
      { arkSecretHex: 'bb'.repeat(32), nip46ClientSecretHex: clientSecretHex },
    )

    expect(session.nip46ClientSecretHex).toBe(clientSecretHex)
    expect(session.bunkerUri?.includes('secret=')).toBe(false)
    expect(nip46.fromBunkerCalls[0]).toEqual({ secret: pairingSecret, pubkey: bunkerPubkey })
    expect(nip46.connectCalls).toBe(1)
  })

  it('reuses an already-cached bunker when signing', async () => {
    const auth = await import('../src/nostr/auth')
    const session = await auth.connectNip46(
      `bunker://${bunkerPubkey}?relay=wss://relay.primal.net&secret=${pairingSecret}`,
      'jesse@strike.me',
      { arkSecretHex: 'bb'.repeat(32), nip46ClientSecretHex: clientSecretHex },
    )
    const opened = nip46.fromBunkerCalls.length

    const first = await auth.signEventWithSession(session, unsigned)
    const second = await auth.signEventWithSession(session, unsigned)

    expect(first.sig).toBeTruthy()
    expect(second.sig).toBeTruthy()
    expect(nip46.fromBunkerCalls).toHaveLength(opened)
    expect(nip46.connectCalls).toBe(1)
    expect(nip46.signCalls).toBe(2)
  })

  it('asks the user to reconnect when the signer revoked the pairing', async () => {
    const auth = await import('../src/nostr/auth')
    nip46.setPaired(false)

    await expect(auth.signEventWithSession(restoredSession(), unsigned)).rejects.toThrow(auth.NIP46_RECONNECT_MESSAGE)
    expect(nip46.connectCalls).toBe(0)
  })
})
