import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { npubFromPubkey } from '../src/nostr/keys'
import {
  decodeBlossomAuthHeader,
  encodeBlossomAuthHeader,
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

  it('parses a BUD-02 blob descriptor and rejects non-https URLs', () => {
    expect(
      parseBlossomUploadResponse({
        url: 'https://cdn.satellite.earth/photo.webp',
        sha256: 'cd'.repeat(32),
        size: 1200,
        type: 'image/webp',
      }).url,
    ).toBe('https://cdn.satellite.earth/photo.webp')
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
    expect(decodeBlossomAuthHeader(header)).toEqual(event)
  })
})
