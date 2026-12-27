/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { invoiceFromLightningAddress } from '../src/ark/swap'
import { solverExpiryErrorMessage } from '../src/ark/invoiceExpiry'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  return input.url
}

describe('Lightning Address CORS fallback', () => {
  it('uses a direct LNURL fetch and never calls /api/lnurlp when CORS allows it', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input)
      if (url.includes('.well-known/lnurlp/')) {
        return Response.json({ callback: 'https://pay.example/cb', minSendable: 1, maxSendable: 1e12 })
      }
      if (url.startsWith('https://pay.example/cb')) {
        return Response.json({ pr: 'lnbc10u1abc' })
      }
      throw new Error(`unexpected fetch ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(invoiceFromLightningAddress('a@pay.example', 1_000)).resolves.toBe('lnbc10u1abc')
    expect(fetchMock.mock.calls.some(([input]) => requestUrl(input).includes('/api/lnurlp'))).toBe(false)
  })

  it('falls back to /api/lnurlp after a CORS TypeError and still checks the BOLT11 amount', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input)
      if (url.includes('/api/lnurlp')) {
        expect(url).toContain('address=a%40pay.example')
        expect(url).toContain('amountSats=1000')
        return Response.json({ pr: 'lnbc10u1abc', minSendable: 1, maxSendable: 1e12 })
      }
      throw new TypeError('Failed to fetch')
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(invoiceFromLightningAddress('a@pay.example', 1_000)).resolves.toBe('lnbc10u1abc')
    expect(fetchMock.mock.calls.some(([input]) => requestUrl(input).includes('/api/lnurlp'))).toBe(true)
  })

  it('rejects a proxy invoice whose BOLT11 amount does not match amountSats', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = requestUrl(input)
        if (url.includes('/api/lnurlp')) {
          return Response.json({ pr: 'lnbc4m1abc', minSendable: 1, maxSendable: 1e12 })
        }
        throw new TypeError('Failed to fetch')
      }),
    )

    await expect(invoiceFromLightningAddress('a@pay.example', 1_000)).rejects.toThrow(/different amount/)
  })

  it('resolves a Strike Lightning Address the same way as any other host', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input)
      if (url.includes('strike.me/.well-known/lnurlp/jesse')) {
        return Response.json({ callback: 'https://strike.me/cb', minSendable: 1, maxSendable: 1e12 })
      }
      if (url.startsWith('https://strike.me/cb')) {
        return Response.json({ pr: 'lnbc10u1abc' })
      }
      throw new Error(`unexpected fetch ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(invoiceFromLightningAddress('jesse@strike.me', 1_000)).resolves.toBe('lnbc10u1abc')
    expect(fetchMock.mock.calls.some(([input]) => requestUrl(input).includes('/api/lnurlp'))).toBe(false)
  })

  it('keeps the solver expiry error and adds a BOLT11 hint', () => {
    expect(solverExpiryErrorMessage(new Error('invoice_expired'))).toBe(
      'invoice_expired. Paste a BOLT11 invoice or try another Lightning Address.',
    )
  })

  it('surfaces a Lightning Address / BOLT11 error when direct fetch and the proxy both fail', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )

    await expect(invoiceFromLightningAddress('a@ambosspay.com', 1_000)).rejects.toSatisfy((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      return (
        /Could not get a Lightning invoice from ambosspay\.com/.test(message) &&
        /Paste a BOLT11 invoice instead/.test(message) &&
        !/Lightning solver unreachable/.test(message)
      )
    })
  })
})
