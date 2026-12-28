import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { handleCreateListing, handleSnapToList } from '../src/handlers'
import { createListingSchema, snapToListSchema } from '../src/schemas'
import {
  SNAP_MAX_BODY_BYTES,
  assertSafeSnapServiceUrl,
  mapDraftToPublishListing,
  parseL402Challenge,
} from '../src/snapToList'
import { testRuntime } from './helpers'

const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xd9])
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
const WEBP_BYTES = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x08, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
])

const challengeBody = {
  invoice: 'lnbc2000n1pliveinvoice',
  paymentHash: 'aa'.repeat(32),
  amountSats: 200,
  expiresAt: '2026-12-27T23:00:00Z',
  macaroon: 'bWFjYXJvb24=',
  checkoutUrl: 'https://ambosspay.com/checkout/7d9f1b3c-5e7a-4c2e-8f0a-2b4d6f8a0c1e',
  transactionId: 'b2c4e6a8-1d3f-4b5a-9c7e-0f2a4c6e8b1d',
}

const liveDraft = {
  id: 'canon-ae1',
  title: 'Canon AE-1 Program 35mm film camera',
  condition: 'Good — light brassing',
  description: 'Canon AE-1 Program body with a 50mm f/1.8 lens.',
  tags: ['camera', 'film'],
  quickSats: 18_000,
  marketSats: 24_000,
  priceSats: 24_000,
  fulfillment: 'shipping',
  expirationHours: 168,
  images: ['https://blossom.primal.net/canon.jpg', 'data:image/jpeg;base64,abc'],
  comps: [],
}

function jpegBase64(): string {
  return JPEG_BYTES.toString('base64')
}

function writeTempImage(name: string, bytes: Buffer): string {
  const dir = mkdtempSync(join(tmpdir(), 'bfire-snap-'))
  const path = join(dir, name)
  writeFileSync(path, bytes)
  return path
}

function jsonResponse(status: number, body: unknown, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

describe('snap_to_list schema and URL policy', () => {
  it('accepts path and raw base64 image inputs and rejects a bad zipPrefix', () => {
    const schema = z.object(snapToListSchema)
    expect(
      schema.safeParse({
        images: [{ path: '/tmp/item.jpg' }],
      }).success,
    ).toBe(true)
    expect(
      schema.safeParse({
        images: [{ mime: 'image/jpeg', dataBase64: jpegBase64() }],
        mode: 'multi',
        pricing: 'quick',
        zipPrefix: '941',
      }).success,
    ).toBe(true)
    expect(schema.safeParse({ images: [{ path: '/tmp/item.jpg' }], zipPrefix: '94' }).success).toBe(false)
    expect(
      schema.safeParse({
        images: [{ mime: 'image/jpeg', dataBase64: jpegBase64() }],
        payment: { macaroon: 'abc', preimage: 'zz' },
      }).success,
    ).toBe(false)
    expect(
      schema.safeParse({
        images: [{ mime: 'image/jpeg', dataBase64: jpegBase64() }],
        payment: { macaroon: 'abc', preimage: 'ab'.repeat(32) },
      }).success,
    ).toBe(true)
  })

  it('allows https and local http URLs and rejects other schemes', () => {
    expect(assertSafeSnapServiceUrl('https://snap.boltda.sh/v1/snap-to-list')).toBe(
      'https://snap.boltda.sh/v1/snap-to-list',
    )
    expect(assertSafeSnapServiceUrl('http://localhost:8787/v1/snap-to-list')).toMatch(/^http:\/\/localhost:8787\//)
    expect(assertSafeSnapServiceUrl('http://127.0.0.1/v1/snap-to-list')).toMatch(/^http:\/\/127\.0\.0\.1\//)
    expect(() => assertSafeSnapServiceUrl('http://snap.example/v1/snap-to-list')).toThrow(/https/)
    expect(() => assertSafeSnapServiceUrl('ftp://localhost/v1/snap-to-list')).toThrow(/https/)
  })
})

describe('snap_to_list L402 flow', () => {
  it('parses a 402 challenge from JSON and WWW-Authenticate without paying', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(
        402,
        { checkoutUrl: challengeBody.checkoutUrl, amountSats: 200, paymentHash: challengeBody.paymentHash },
        { 'WWW-Authenticate': 'L402 macaroon="bWFjYXJvb24=", invoice="lnbc2000n1pliveinvoice"' },
      ),
    ) as unknown as typeof fetch
    const runtime = testRuntime()
    const result = await handleSnapToList(
      runtime,
      {
        images: [{ mime: 'image/jpeg', dataBase64: jpegBase64() }],
        serviceUrl: 'https://snap.example/v1/snap-to-list',
      },
      { fetchImpl },
    )
    expect(result.ok).toBe(true)
    expect(result.status).toBe('payment_required')
    expect(result).toMatchObject({
      serviceUrl: 'https://snap.example/v1/snap-to-list',
      mode: 'single',
      pricing: 'market',
      amountSats: 200,
      invoice: 'lnbc2000n1pliveinvoice',
      macaroon: 'bWFjYXJvb24=',
      checkoutUrl: challengeBody.checkoutUrl,
      paymentHash: challengeBody.paymentHash,
    })
    expect(String(result.nextStep)).toMatch(/payment: \{ macaroon, preimage \}/)
    expect(String(result.nextStep)).toMatch(/Arkade/)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const init = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as RequestInit
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined()
    expect(JSON.parse(String(init.body))).toEqual({
      mode: 'single',
      pricing: 'market',
      images: [{ mime: 'image/jpeg', dataBase64: jpegBase64() }],
    })
    expect(parseL402Challenge(402, challengeBody)).toMatchObject({ invoice: challengeBody.invoice })
  })

  it('retries with L402 macaroon:preimage and maps drafts for bfire_create_listing', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      expect(headers.get('Authorization')).toBe(`L402 ${challengeBody.macaroon}:${'ab'.repeat(32)}`)
      expect(JSON.parse(String(init?.body))).toEqual({
        mode: 'single',
        pricing: 'market',
        zipPrefix: '941',
        images: [{ mime: 'image/jpeg', dataBase64: jpegBase64() }],
      })
      return jsonResponse(200, {
        mode: 'single',
        pricing: 'market',
        btcUsdRate: 99_000,
        drafts: [liveDraft],
      })
    }) as unknown as typeof fetch
    const runtime = testRuntime()
    const result = await handleSnapToList(
      runtime,
      {
        images: [{ mime: 'image/jpeg', dataBase64: jpegBase64() }],
        zipPrefix: '941',
        payment: { macaroon: challengeBody.macaroon, preimage: 'ab'.repeat(32) },
        serviceUrl: 'https://snap.example/v1/snap-to-list',
      },
      { fetchImpl },
    )
    expect(result.ok).toBe(true)
    expect(result.status).toBe('ok')
    expect(result.btcUsdRate).toBe(99_000)
    expect(result.drafts).toEqual([liveDraft])
    const ready = (result.publishReadyDrafts as Array<Record<string, unknown>>)[0]
    expect(ready).toEqual({
      title: liveDraft.title,
      summary: liveDraft.condition,
      description: liveDraft.description,
      priceSats: 24_000,
      fulfillment: 'shipping',
      expirationHours: 168,
      images: ['https://blossom.primal.net/canon.jpg'],
    })
    const listingSchema = z.object(createListingSchema)
    expect(listingSchema.safeParse(ready).success).toBe(true)
    const preview = await handleCreateListing(runtime, {
      title: String(ready?.title),
      summary: String(ready?.summary),
      description: String(ready?.description),
      priceSats: Number(ready?.priceSats),
      fulfillment: 'shipping',
      expirationHours: 168,
      images: ready?.images as string[],
    })
    if (!preview.ok) throw new Error(String(preview.error))
    expect(preview.ok).toBe(true)
    expect(preview.dry_run).toBe(true)
  })

  it('retries with L402 macaroon only after Amboss Checkout', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      expect(headers.get('Authorization')).toBe(`L402 ${challengeBody.macaroon}`)
      return jsonResponse(200, {
        mode: 'multi',
        pricing: 'quick',
        btcUsdRate: 100_000,
        drafts: [{ title: 'Sony headphones', priceSats: 140_000, fulfillment: 'meetup' }],
      })
    }) as unknown as typeof fetch
    const result = await handleSnapToList(
      testRuntime(),
      {
        images: [{ mime: 'image/png', dataBase64: PNG_BYTES.toString('base64') }],
        mode: 'multi',
        pricing: 'quick',
        payment: { macaroon: challengeBody.macaroon },
        serviceUrl: 'http://127.0.0.1:8787/v1/snap-to-list',
      },
      { fetchImpl },
    )
    expect(result.ok).toBe(true)
    expect(result.status).toBe('ok')
    expect((result.publishReadyDrafts as Array<{ fulfillment: string; priceSats: number }>)[0]).toMatchObject({
      fulfillment: 'meetup',
      priceSats: 140_000,
    })
  })
})

describe('snap_to_list local files and payload limits', () => {
  it('reads a local JPEG, infers MIME from magic bytes, and posts it', async () => {
    const path = writeTempImage('camera.jpg', JPEG_BYTES)
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body)).images).toEqual([{ mime: 'image/jpeg', dataBase64: jpegBase64() }])
      return jsonResponse(402, challengeBody)
    }) as unknown as typeof fetch
    const result = await handleSnapToList(
      testRuntime(),
      { images: [{ path }], serviceUrl: 'https://snap.example/v1/snap-to-list' },
      { fetchImpl },
    )
    expect(result.status).toBe('payment_required')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('accepts PNG and WebP magic bytes and rejects a mismatched extension', async () => {
    const pngPath = writeTempImage('item.png', PNG_BYTES)
    const webpPath = writeTempImage('item.webp', WEBP_BYTES)
    const fakeJpg = writeTempImage('item.jpg', PNG_BYTES)
    const fetchImpl = vi.fn(async () => jsonResponse(402, challengeBody)) as unknown as typeof fetch
    const png = await handleSnapToList(
      testRuntime(),
      { images: [{ path: pngPath }], serviceUrl: 'https://snap.example/v1/snap-to-list' },
      { fetchImpl },
    )
    const webp = await handleSnapToList(
      testRuntime(),
      { images: [{ path: webpPath }], serviceUrl: 'https://snap.example/v1/snap-to-list' },
      { fetchImpl },
    )
    const mismatch = await handleSnapToList(
      testRuntime(),
      { images: [{ path: fakeJpg }], serviceUrl: 'https://snap.example/v1/snap-to-list' },
      { fetchImpl },
    )
    expect(png.status).toBe('payment_required')
    expect(webp.status).toBe('payment_required')
    expect(mismatch.ok).toBe(false)
    expect(String(mismatch.error)).toMatch(/does not match/)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('rejects oversized payloads before sending', async () => {
    const huge = Buffer.concat([JPEG_BYTES, Buffer.alloc(SNAP_MAX_BODY_BYTES, 0xff)])
    const path = writeTempImage('huge.jpg', huge)
    const fetchImpl = vi.fn(async () => jsonResponse(402, challengeBody)) as unknown as typeof fetch
    const fromFile = await handleSnapToList(
      testRuntime(),
      { images: [{ path }], serviceUrl: 'https://snap.example/v1/snap-to-list' },
      { fetchImpl },
    )
    const fromBase64 = await handleSnapToList(
      testRuntime(),
      {
        images: [{ mime: 'image/jpeg', dataBase64: huge.toString('base64') }],
        serviceUrl: 'https://snap.example/v1/snap-to-list',
      },
      { fetchImpl },
    )
    expect(fromFile.ok).toBe(false)
    expect(fromBase64.ok).toBe(false)
    expect(String(fromFile.error)).toMatch(/limit/)
    expect(String(fromBase64.error)).toMatch(/limit/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('rejects a non-https remote serviceUrl before fetch', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(402, challengeBody)) as unknown as typeof fetch
    const result = await handleSnapToList(
      testRuntime(),
      {
        images: [{ mime: 'image/webp', dataBase64: WEBP_BYTES.toString('base64') }],
        serviceUrl: 'http://snap.example/v1/snap-to-list',
      },
      { fetchImpl },
    )
    expect(result.ok).toBe(false)
    expect(String(result.error)).toMatch(/https/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('returns a clean 409 error without leaking image data', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(409, { error: `invoice already used ${jpegBase64()}${'A'.repeat(90)}` }),
    ) as unknown as typeof fetch
    const result = await handleSnapToList(
      testRuntime(),
      {
        images: [{ mime: 'image/jpeg', dataBase64: jpegBase64() }],
        payment: { macaroon: challengeBody.macaroon, preimage: 'cd'.repeat(32) },
        serviceUrl: 'https://snap.example/v1/snap-to-list',
      },
      { fetchImpl },
    )
    expect(result.ok).toBe(false)
    expect(String(result.error)).toMatch(/already used or expired/)
    expect(String(result.error)).not.toContain(jpegBase64())
  })
})

describe('draft mapping', () => {
  it('maps Snap drafts onto bfire_create_listing field names', () => {
    expect(mapDraftToPublishListing(liveDraft, 'market')).toEqual({
      title: liveDraft.title,
      summary: liveDraft.condition,
      description: liveDraft.description,
      priceSats: 24_000,
      fulfillment: 'shipping',
      expirationHours: 168,
      images: ['https://blossom.primal.net/canon.jpg'],
    })
    expect(mapDraftToPublishListing({ title: 'Lamp', quickSats: 12_000, marketSats: 18_000 }, 'quick')).toMatchObject({
      title: 'Lamp',
      priceSats: 12_000,
      fulfillment: 'meetup',
    })
  })
})
