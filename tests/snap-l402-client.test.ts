/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest'
import {
  applyLiveDraftImages,
  buildSnapLiveRequest,
  l402AuthorizationHeader,
  parseL402Challenge,
  parseLiveSnapResult,
  parseWwwAuthenticateL402,
  postSnapLive,
  shouldUseLiveSnap,
} from '../src/lib/snapToListClient'

const challengeBody = {
  invoice: 'lnbc2000n1pliveinvoice',
  paymentHash: 'aa'.repeat(32),
  amountSats: 200,
  expiresAt: '2026-12-27T23:00:00Z',
  macaroon: 'bWFjYXJvb24=',
  checkoutUrl: 'https://ambosspay.com/checkout/7d9f1b3c-5e7a-4c2e-8f0a-2b4d6f8a0c1e',
  transactionId: 'b2c4e6a8-1d3f-4b5a-9c7e-0f2a4c6e8b1d',
}

describe('Snap-to-List L402 client', () => {
  it('uses live mode only when an endpoint and real photos are present', () => {
    expect(shouldUseLiveSnap('', 2, null)).toBe(false)
    expect(shouldUseLiveSnap('https://snap.boltda.sh/v1/snap-to-list', 0, 'single-item')).toBe(false)
    expect(shouldUseLiveSnap('https://snap.boltda.sh/v1/snap-to-list', 2, null)).toBe(true)
    expect(shouldUseLiveSnap('https://snap.boltda.sh/v1/snap-to-list', 2, 'single-item')).toBe(false)
    expect(shouldUseLiveSnap('https://snap.example/l402', 0, 'single-item')).toBe(false)
    expect(shouldUseLiveSnap('https://snap.example/l402', 2, null)).toBe(true)
  })

  it('builds the live POST body from prepared images', () => {
    expect(
      buildSnapLiveRequest({
        mode: 'multi',
        pricing: 'quick',
        zipPrefix: '941',
        images: [{ mime: 'image/jpeg', dataBase64: 'abc' }],
      }),
    ).toEqual({
      mode: 'multi',
      pricing: 'quick',
      zipPrefix: '941',
      images: [{ mime: 'image/jpeg', dataBase64: 'abc' }],
    })
  })

  it('parses a 402 JSON challenge and fills gaps from WWW-Authenticate', () => {
    const parsed = parseL402Challenge(402, { checkoutUrl: challengeBody.checkoutUrl, amountSats: 200 }, {
      'WWW-Authenticate': 'L402 macaroon="bWFjYXJvb24=", invoice="lnbc2000n1pliveinvoice"',
    })
    expect(parsed).toMatchObject({
      invoice: 'lnbc2000n1pliveinvoice',
      macaroon: 'bWFjYXJvb24=',
      amountSats: 200,
      checkoutUrl: challengeBody.checkoutUrl,
    })
    expect(parseWwwAuthenticateL402('LSAT macaroon="abc", invoice="lnbc1"')).toEqual({
      macaroon: 'abc',
      invoice: 'lnbc1',
    })
    expect(parseL402Challenge(200, challengeBody)).toBeNull()
    expect(parseL402Challenge(402, { amountSats: 200 })).toBeNull()
  })

  it('parses live drafts, crop boxes, and comps with real URLs', () => {
    const result = parseLiveSnapResult(
      {
        mode: 'multi',
        pricing: 'market',
        btcUsdRate: 100_000,
        drafts: [
          {
            id: 'headphones',
            title: 'Sony headphones',
            condition: 'Good',
            description: 'ANC works',
            tags: ['sony'],
            quickSats: 140000,
            marketSats: 190000,
            cropBox: [0.1, 0.2, 0.3, 0.4],
            sourcePhotoIndex: 0,
            comps: [
              {
                title: 'WH-1000XM4 sold',
                soldSats: 186000,
                condition: 'Good',
                preview: false,
                url: 'https://example.com/comp/1',
              },
            ],
          },
        ],
      },
      { mode: 'single', pricing: 'quick' },
    )
    expect(result?.btcUsdRate).toBe(100_000)
    expect(result?.drafts[0]?.cropBox).toEqual([0.1, 0.2, 0.3, 0.4])
    expect(result?.drafts[0]?.comps[0]).toMatchObject({
      preview: false,
      url: 'https://example.com/comp/1',
    })
  })

  it('posts the unpaid request, then replays the same body with L402 authorization', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      if (!headers.get('Authorization')) {
        return new Response(JSON.stringify(challengeBody), {
          status: 402,
          headers: { 'WWW-Authenticate': 'L402 macaroon="bWFjYXJvb24=", invoice="lnbc2000n1pliveinvoice"' },
        })
      }
      expect(headers.get('Authorization')).toBe('L402 bWFjYXJvb24=')
      expect(init?.body).toBe(
        JSON.stringify({
          mode: 'single',
          pricing: 'market',
          zipPrefix: '941',
          images: [{ mime: 'image/jpeg', dataBase64: 'abc' }],
        }),
      )
      return new Response(
        JSON.stringify({
          mode: 'single',
          pricing: 'market',
          btcUsdRate: 99000,
          drafts: [{ title: 'Canon AE-1', priceSats: 240000, comps: [] }],
        }),
        { status: 200 },
      )
    }) as unknown as typeof fetch

    const body = buildSnapLiveRequest({
      mode: 'single',
      pricing: 'market',
      zipPrefix: '941',
      images: [{ mime: 'image/jpeg', dataBase64: 'abc' }],
    })
    const challenge = await postSnapLive({ endpointUrl: 'https://snap.example/l402', body, fetchImpl })
    expect(challenge.kind).toBe('challenge')
    const paid = await postSnapLive({
      endpointUrl: 'https://snap.example/l402',
      body,
      authorization: l402AuthorizationHeader('bWFjYXJvb24='),
      fetchImpl,
    })
    expect(paid.kind).toBe('result')
    if (paid.kind === 'result') expect(paid.result.drafts[0]?.title).toBe('Canon AE-1')
    expect(l402AuthorizationHeader('mac', 'preimage')).toBe('L402 mac:preimage')
  })

  it('crops live draft thumbnails from the source photo', async () => {
    const cropPhoto = vi.fn(async () => 'data:image/jpeg;base64,cropped')
    const drafts = await applyLiveDraftImages(
      [
        {
          id: 'headphones',
          title: 'Sony headphones',
          condition: '',
          description: '',
          tags: [],
          quickSats: 140000,
          marketSats: 190000,
          priceSats: 190000,
          comps: [],
          weightLbs: 1,
          boxPreset: 'Small box',
          shippingSats: 1000,
          hazmat: false,
          hazmatNote: '',
          fulfillment: 'shipping',
          expirationHours: 168,
          bondRatio: 1,
          images: [],
          keep: true,
          placeholder: '/listings/camera.svg',
          cropBox: [0.1, 0.1, 0.4, 0.4],
        },
      ],
      ['data:image/jpeg;base64,source'],
      cropPhoto,
    )
    expect(cropPhoto).toHaveBeenCalledWith('data:image/jpeg;base64,source', [0.1, 0.1, 0.4, 0.4])
    expect(drafts[0]?.images).toEqual(['data:image/jpeg;base64,cropped'])
  })
})
