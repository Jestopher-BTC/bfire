import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { npubFromPubkey } from '../src/nostr/keys'
import { DEFAULT_BLOSSOM_SERVERS, RETIRED_BLOSSOM_SERVERS } from '../src/protocol/constants'
import {
  blossomUploadServers,
  decodeBlossomAuthHeader,
  encodeBlossomAuthHeader,
  loadBlossomServer,
  migrateBlossomServer,
  parseBlossomUploadResponse,
  unsignedBlossomUploadAuth,
  uploadBlobToBlossom,
} from '../src/nostr/blossom'
import type { Session } from '../src/types'

const secret = generateSecretKey()
const secretHex = bytesToHex(secret)
const pubkey = getPublicKey(secret)

function localSession(): Session {
  return {
    method: 'local',
    pubkey,
    npub: npubFromPubkey(pubkey),
    secretHex,
    lud16: 'seller@strike.me',
    arkSecretHex: bytesToHex(generateSecretKey()),
    arkPubkey: getPublicKey(generateSecretKey()),
  }
}

function memoryStorage() {
  const store = new Map<string, string>()
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value)
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
    clear: () => {
      store.clear()
    },
  }
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: memoryStorage(),
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Blossom kind 24242 upload auth', () => {
  it('builds an upload auth event with t, x, and a five-minute expiration', () => {
    const sha256 = 'ab'.repeat(32)
    const unsigned = unsignedBlossomUploadAuth(sha256, 1_700_000_000)
    expect(unsigned.kind).toBe(24242)
    expect(unsigned.created_at).toBe(1_700_000_000)
    expect(unsigned.tags).toEqual([
      ['t', 'upload'],
      ['x', sha256],
      ['expiration', String(1_700_000_000 + 300)],
    ])
  })

  it('encodes the signed event as a Nostr authorization header', async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/jpeg' })
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>
      const header = String(headers.Authorization)
      expect(header.startsWith('Nostr ')).toBe(true)
      const event = decodeBlossomAuthHeader(header)
      expect(event.kind).toBe(24242)
      expect(event.tags.find((tag) => tag[0] === 't')?.[1]).toBe('upload')
      expect(event.tags.find((tag) => tag[0] === 'x')?.[1]).toMatch(/^[0-9a-f]{64}$/)
      expect(Number(event.tags.find((tag) => tag[0] === 'expiration')?.[1])).toBeGreaterThan(event.created_at)
      expect(JSON.stringify(init?.headers)).not.toMatch(/secretHex|nsec/i)
      return new Response(
        JSON.stringify({
          url: 'https://blossom.primal.net/abcd.jpg',
          sha256: event.tags.find((tag) => tag[0] === 'x')?.[1],
          size: 4,
          type: 'image/jpeg',
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await uploadBlobToBlossom({
      blob,
      session: localSession(),
      servers: ['https://blossom.primal.net'],
    })
    expect(result.url).toBe('https://blossom.primal.net/abcd.jpg')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('https://blossom.primal.net/upload')
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    expect(init.method).toBe('PUT')
  })

  it('uses standard padded base64 and omits the X-SHA-256 upload header', async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/jpeg' })
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>
      expect(headers['X-SHA-256']).toBeUndefined()
      expect(headers['x-sha-256']).toBeUndefined()
      expect(Object.keys(headers).map((key) => key.toLowerCase()).sort()).toEqual(['authorization', 'content-type'])
      const token = String(headers.Authorization).replace(/^Nostr\s+/i, '')
      expect(token).toMatch(/^[A-Za-z0-9+/]+={0,2}$/)
      expect(token.includes('-') || token.includes('_')).toBe(false)
      expect(token.length % 4).toBe(0)
      return new Response(
        JSON.stringify({
          url: 'https://cdn.nostrcheck.me/abcd.jpg',
          sha256: 'aa'.repeat(32),
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    await uploadBlobToBlossom({
      blob,
      session: localSession(),
      servers: ['https://cdn.nostrcheck.me'],
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('parses a BUD-02 blob descriptor and rejects non-https URLs', () => {
    expect(
      parseBlossomUploadResponse({
        url: 'https://cdn.nostrcheck.me/photo.webp',
        sha256: 'cd'.repeat(32),
        size: 1200,
        type: 'image/webp',
      }).url,
    ).toBe('https://cdn.nostrcheck.me/photo.webp')
    expect(() => parseBlossomUploadResponse({ url: 'http://example.com/photo.jpg', sha256: 'ee'.repeat(32) })).toThrow(
      /https/,
    )
  })

  it('round-trips the authorization header without exposing it as a raw event dump in helpers', () => {
    const event = {
      id: '11'.repeat(32),
      pubkey,
      created_at: 1,
      kind: 24242,
      tags: [
        ['t', 'upload'],
        ['x', '22'.repeat(32)],
        ['expiration', '301'],
      ],
      content: 'Upload listing photo',
      sig: '33'.repeat(64),
    }
    const header = encodeBlossomAuthHeader(event)
    expect(header.startsWith('Nostr ')).toBe(true)
    expect(header.slice('Nostr '.length)).toMatch(/^[A-Za-z0-9+/]+={0,2}$/)
    expect(decodeBlossomAuthHeader(header)).toEqual(event)
  })

  it('falls back to the next Blossom server and reports X-Reason plus every server tried', async () => {
    const blob = new Blob([new Uint8Array([9, 8, 7])], { type: 'image/png' })
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).startsWith('https://blossom.primal.net/')) {
        return new Response('nope', {
          status: 401,
          headers: { 'X-Reason': 'invalid base64 for auth event' },
        })
      }
      return new Response(
        JSON.stringify({
          url: 'https://cdn.nostrcheck.me/fallback.png',
          sha256: 'bb'.repeat(32),
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await uploadBlobToBlossom({
      blob,
      session: localSession(),
      servers: ['https://blossom.primal.net', 'https://cdn.nostrcheck.me'],
    })
    expect(result.server).toBe('https://cdn.nostrcheck.me')
    expect(result.url).toBe('https://cdn.nostrcheck.me/fallback.png')
    expect(fetchMock).toHaveBeenCalledTimes(2)

    fetchMock.mockImplementation(async (url: string) => {
      return new Response('denied', {
        status: 403,
        headers: { 'X-Reason': `blocked by ${url}` },
      })
    })
    await expect(
      uploadBlobToBlossom({
        blob,
        session: localSession(),
        servers: ['https://blossom.primal.net', 'https://cdn.nostrcheck.me'],
      }),
    ).rejects.toThrow(/blocked by https:\/\/cdn\.nostrcheck\.me\/upload.*Tried: https:\/\/blossom\.primal\.net, https:\/\/cdn\.nostrcheck\.me/)
  })

  it('falls back when a server returns 409 for a duplicate or rewritten image', async () => {
    const blob = new Blob([new Uint8Array([3, 1, 4])], { type: 'image/png' })
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).startsWith('https://blossom.primal.net/')) {
        return new Response('', {
          status: 409,
          headers: { 'X-Reason': 'An identical image already exists on this server.' },
        })
      }
      return new Response(
        JSON.stringify({
          url: 'https://cdn.nostrcheck.me/fallback.png',
          sha256: 'cc'.repeat(32),
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const result = await uploadBlobToBlossom({
      blob,
      session: localSession(),
      servers: ['https://blossom.primal.net', 'https://cdn.nostrcheck.me'],
    })
    expect(result.server).toBe('https://cdn.nostrcheck.me')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('wraps Failed to fetch errors with the server that could not be reached', async () => {
    const blob = new Blob([new Uint8Array([1])], { type: 'image/png' })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )
    await expect(
      uploadBlobToBlossom({
        blob,
        session: localSession(),
        servers: ['https://blossom.primal.net'],
      }),
    ).rejects.toThrow(/Could not reach https:\/\/blossom\.primal\.net \(Failed to fetch\).*Tried: https:\/\/blossom\.primal\.net/)
  })
})

describe('Blossom server defaults and migration', () => {
  it('uses live-verified defaults and migrates the retired satellite.earth server', () => {
    expect([...DEFAULT_BLOSSOM_SERVERS]).toEqual(['https://blossom.primal.net', 'https://cdn.nostrcheck.me'])
    expect([...RETIRED_BLOSSOM_SERVERS]).toEqual(['https://cdn.satellite.earth'])
    expect(migrateBlossomServer('https://cdn.satellite.earth')).toBe('https://blossom.primal.net')
    expect(migrateBlossomServer('https://cdn.satellite.earth/')).toBe('https://blossom.primal.net')
    expect(migrateBlossomServer('https://custom.example/blossom')).toBe('https://custom.example/blossom')
  })

  it('rewrites a stored retired default and keeps a custom server', () => {
    localStorage.setItem('bfire:blossomServer', JSON.stringify('https://cdn.satellite.earth'))
    expect(loadBlossomServer()).toBe('https://blossom.primal.net')
    expect(JSON.parse(localStorage.getItem('bfire:blossomServer') ?? 'null')).toBe('https://blossom.primal.net')

    localStorage.setItem('bfire:blossomServer', JSON.stringify('https://custom.example'))
    expect(loadBlossomServer()).toBe('https://custom.example')
    expect(blossomUploadServers()).toEqual(['https://custom.example', ...DEFAULT_BLOSSOM_SERVERS])
  })

  it('falls back through healthy defaults when the preferred server is retired', () => {
    expect(blossomUploadServers('https://cdn.satellite.earth')).toEqual([...DEFAULT_BLOSSOM_SERVERS])
  })
})
