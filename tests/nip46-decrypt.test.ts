import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BunkerPointer } from 'nostr-tools/nip46'
import type { Event as NostrEvent } from 'nostr-tools'
import type { Session } from '../src/types'

const bunkerPubkey = 'dd'.repeat(32)
const userPubkey = 'aa'.repeat(32)
const senderPubkey = 'bb'.repeat(32)
const clientSecretHex = 'ee'.repeat(32)

const nip46 = vi.hoisted(() => {
  const userPubkey = 'aa'.repeat(32)
  let decryptImpl: (pubkey: string, ciphertext: string) => Promise<string> = async () => 'plain'
  let decryptCalls = 0
  let activeDecrypts = 0
  let maxActiveDecrypts = 0

  function reset() {
    decryptImpl = async () => 'plain'
    decryptCalls = 0
    activeDecrypts = 0
    maxActiveDecrypts = 0
  }

  function fromBunker(_clientSecret: Uint8Array, pointer: BunkerPointer) {
    return {
      bp: { pubkey: pointer.pubkey, relays: pointer.relays, secret: pointer.secret },
      async connect() {},
      async getPublicKey() {
        return userPubkey
      },
      async nip44Decrypt(pubkey: string, ciphertext: string) {
        decryptCalls += 1
        activeDecrypts += 1
        maxActiveDecrypts = Math.max(maxActiveDecrypts, activeDecrypts)
        try {
          return await decryptImpl(pubkey, ciphertext)
        } finally {
          activeDecrypts -= 1
        }
      },
      async close() {},
    }
  }

  return {
    fromBunker,
    reset,
    setDecryptImpl(impl: (pubkey: string, ciphertext: string) => Promise<string>) {
      decryptImpl = impl
    },
    get decryptCalls() {
      return decryptCalls
    },
    get maxActiveDecrypts() {
      return maxActiveDecrypts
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

function giftWrap(): NostrEvent {
  return {
    id: '11'.repeat(32),
    pubkey: senderPubkey,
    created_at: 1_700_000_000,
    kind: 1059,
    tags: [['p', userPubkey]],
    content: 'cipher',
    sig: '22'.repeat(64),
  }
}

describe('NIP-46 decrypt timeout, wrap retry, and concurrency', () => {
  beforeEach(async () => {
    nip46.reset()
    globalThis.localStorage = new MemoryStorage() as unknown as Storage
    const auth = await import('../src/nostr/auth')
    await auth.resetNip46BunkerCache()
    localStorage.setItem('bfire:nip46ClientSecret', JSON.stringify(clientSecretHex))
  })

  afterEach(async () => {
    vi.useRealTimers()
    const auth = await import('../src/nostr/auth')
    await auth.resetNip46BunkerCache()
  })

  it('does not classify a decrypt timeout as Nip44UnavailableError', async () => {
    vi.useFakeTimers()
    nip46.setDecryptImpl(() => new Promise(() => {}))
    const auth = await import('../src/nostr/auth')
    const pending = auth.nip44DecryptWithSession(restoredSession(), senderPubkey, 'cipher')
    const timedOut = pending.then(
      () => {
        throw new Error('decrypt should have timed out')
      },
      (error: unknown) => error,
    )

    await vi.advanceTimersByTimeAsync(auth.NIP46_SIGN_TIMEOUT_MS + 25)
    const error = await timedOut

    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(auth.Nip44UnavailableError)
    expect((error as Error).message).toBe(auth.NIP46_DECRYPT_TIMEOUT_MESSAGE)
    expect((error as Error).message).toMatch(/decryption/)
  })

  it('still reports Nip44UnavailableError when the signer says nip44_decrypt is unsupported', async () => {
    nip46.setDecryptImpl(async () => {
      throw new Error('unknown method nip44_decrypt')
    })
    const auth = await import('../src/nostr/auth')
    await expect(auth.nip44DecryptWithSession(restoredSession(), senderPubkey, 'cipher')).rejects.toBeInstanceOf(
      auth.Nip44UnavailableError,
    )
  })

  it('does not permanently mark a wrap ID as seen after a decrypt timeout', async () => {
    vi.useFakeTimers()
    nip46.setDecryptImpl(() => new Promise(() => {}))
    const auth = await import('../src/nostr/auth')
    const tradeSync = await import('../src/nostr/tradeSync')
    const wrap = giftWrap()
    const pending = tradeSync.readTradeWrap(restoredSession(), wrap)
    await vi.advanceTimersByTimeAsync(auth.NIP46_SIGN_TIMEOUT_MS + 25)
    const read = await pending

    expect(read).toMatchObject({
      skipped: true,
      retryable: true,
      reason: auth.NIP46_DECRYPT_TIMEOUT_MESSAGE,
    })
    expect(tradeSync.shouldRememberTradeWrap(read)).toBe(false)

    const seenWrapIds = new Set<string>()
    if (tradeSync.shouldRememberTradeWrap(read)) seenWrapIds.add(wrap.id)
    expect(seenWrapIds.has(wrap.id)).toBe(false)
  })

  it('serializes concurrent NIP-46 decrypt requests for the same session', async () => {
    nip46.setDecryptImpl(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25))
      return 'plain'
    })
    const auth = await import('../src/nostr/auth')
    const session = restoredSession()
    await Promise.all([
      auth.nip44DecryptWithSession(session, senderPubkey, 'one'),
      auth.nip44DecryptWithSession(session, senderPubkey, 'two'),
      auth.nip44DecryptWithSession(session, senderPubkey, 'three'),
    ])
    expect(nip46.decryptCalls).toBe(3)
    expect(nip46.maxActiveDecrypts).toBe(1)
  })
})
