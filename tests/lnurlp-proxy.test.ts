import { afterEach, describe, expect, it } from 'vitest'
import {
  assertPublicHttpsUrl,
  createLnurlpServer,
  isBlockedIp,
  parseAmountSats,
  parseLightningAddress,
  resolveLnurlPayInvoice,
} from '../server/lnurlp-proxy.mjs'

const servers = []

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()))
        }),
    ),
  )
})

async function listen(server) {
  servers.push(server)
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('server did not bind a TCP port')
  return 'http://127.0.0.1:' + address.port
}

async function getJson(base, path) {
  const response = await fetch(base + path)
  return {
    status: response.status,
    cacheControl: response.headers.get('cache-control'),
    body: await response.json(),
  }
}

describe('LNURL-pay proxy validation', () => {
  it('accepts a strict lowercase Lightning Address and bounded amount', () => {
    expect(parseLightningAddress('User@Pay.Example')).toBe('user@pay.example')
    expect(parseAmountSats('1000')).toBe(1000)
    expect(parseAmountSats(1)).toBe(1)
    expect(parseAmountSats(100_000_000)).toBe(100_000_000)
  })

  it('rejects invalid addresses and amounts', () => {
    const tooLong = 'a'.repeat(250) + '@x.co'
    expect(parseLightningAddress('not-an-address')).toBeNull()
    expect(parseLightningAddress('user@localhost')).toBeNull()
    expect(parseLightningAddress('user@127.0.0.1')).toBeNull()
    expect(parseLightningAddress(tooLong)).toBeNull()
    expect(parseAmountSats('0')).toBeNull()
    expect(parseAmountSats('-1')).toBeNull()
    expect(parseAmountSats('1.5')).toBeNull()
    expect(parseAmountSats('100000001')).toBeNull()
    expect(parseAmountSats('abc')).toBeNull()
  })

  it('blocks private, loopback, link-local, and CGNAT addresses', () => {
    expect(isBlockedIp('127.0.0.1')).toBe(true)
    expect(isBlockedIp('10.0.0.8')).toBe(true)
    expect(isBlockedIp('172.16.4.1')).toBe(true)
    expect(isBlockedIp('192.168.1.20')).toBe(true)
    expect(isBlockedIp('169.254.10.1')).toBe(true)
    expect(isBlockedIp('100.64.0.1')).toBe(true)
    expect(isBlockedIp('::1')).toBe(true)
    expect(isBlockedIp('fc00::1')).toBe(true)
    expect(isBlockedIp('fe80::1')).toBe(true)
    expect(isBlockedIp('8.8.8.8')).toBe(false)
  })

  it('rejects localhost, private DNS answers, and non-HTTPS URLs', async () => {
    await expect(assertPublicHttpsUrl('https://localhost/.well-known/lnurlp/a')).rejects.toThrow(/not allowed/)
    await expect(assertPublicHttpsUrl('http://pay.example/.well-known/lnurlp/a')).rejects.toThrow(/https/)
    await expect(assertPublicHttpsUrl('https://127.0.0.1/callback')).rejects.toThrow(/private/)
    await expect(
      assertPublicHttpsUrl('https://pay.example/cb', async () => [{ address: '192.168.0.10', family: 4 }]),
    ).rejects.toThrow(/private/)
    await expect(
      assertPublicHttpsUrl('https://pay.example/cb', async () => [{ address: '10.1.2.3', family: 4 }]),
    ).rejects.toThrow(/private/)
  })

  it('rejects a non-HTTPS callback from LNURL metadata', async () => {
    await expect(
      resolveLnurlPayInvoice({
        address: 'a@pay.example',
        amountSats: '1000',
        lookupImpl: async () => [{ address: '1.1.1.1', family: 4 }],
        fetchImpl: async () =>
          new Response(JSON.stringify({ callback: 'http://pay.example/cb', minSendable: 1, maxSendable: 1e12 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      }),
    ).rejects.toThrow(/https/)
  })

  it('rejects a callback host that resolves to a private IP', async () => {
    await expect(
      resolveLnurlPayInvoice({
        address: 'a@pay.example',
        amountSats: '1000',
        lookupImpl: async (hostname) =>
          hostname === 'internal.example' ? [{ address: '10.0.0.9', family: 4 }] : [{ address: '1.1.1.1', family: 4 }],
        fetchImpl: async (input) => {
          const url = String(input)
          if (url.includes('.well-known')) {
            return new Response(
              JSON.stringify({ callback: 'https://internal.example/cb', minSendable: 1, maxSendable: 1e12 }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            )
          }
          throw new Error('callback fetch should not run for ' + url)
        },
      }),
    ).rejects.toThrow(/private/)
  })
})

describe('LNURL-pay proxy HTTP handler', () => {
  it('rejects invalid addresses, amounts, and localhost over HTTP', async () => {
    const base = await listen(createLnurlpServer())

    const invalidAddress = await getJson(base, '/api/lnurlp?address=not-an-address&amountSats=1000')
    expect(invalidAddress.status).toBe(400)
    expect(invalidAddress.cacheControl).toBe('no-store')
    expect(invalidAddress.body.error).toMatch(/invalid/i)

    const invalidAmount = await getJson(base, '/api/lnurlp?address=a@pay.example&amountSats=0')
    expect(invalidAmount.status).toBe(400)
    expect(invalidAmount.body.error).toMatch(/amountSats/)

    const localhost = await getJson(base, '/api/lnurlp?address=a@localhost.localdomain&amountSats=1000')
    expect(localhost.status).toBe(400)
    expect(localhost.body.error).toMatch(/not allowed|private|invalid/i)
  })

  it('returns the invoice JSON from a stubbed public LNURL host', async () => {
    const base = await listen(
      createLnurlpServer({
        lookupImpl: async () => [{ address: '1.1.1.1', family: 4 }],
        fetchImpl: async (input) => {
          const url = String(input)
          if (url.includes('.well-known/lnurlp/a')) {
            return new Response(
              JSON.stringify({ callback: 'https://pay.example/cb', minSendable: 1000, maxSendable: 1_000_000 }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            )
          }
          return new Response(JSON.stringify({ pr: 'lnbc10u1abc' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        },
      }),
    )

    const result = await getJson(base, '/api/lnurlp?address=a@pay.example&amountSats=1000')
    expect(result.status).toBe(200)
    expect(result.cacheControl).toBe('no-store')
    expect(result.body).toEqual({ pr: 'lnbc10u1abc', minSendable: 1000, maxSendable: 1_000_000 })
  })
})
