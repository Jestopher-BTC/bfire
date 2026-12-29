import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CombinedCache, DiskCache, MemoryLru, SingleFlight } from '../src/cache.ts'
import { loadConfig } from '../src/config.ts'
import { pngSize } from '../src/render.ts'
import { createOgRuntime, createOgServer } from '../src/server.ts'
import { D_TAG, PUBKEY, sampleListing, TINY_PNG } from './helpers.ts'

const servers: Array<ReturnType<typeof createOgServer>> = []

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()))
        }),
    ),
  )
})

async function listen(runtime: ReturnType<typeof createOgRuntime>): Promise<string> {
  const server = createOgServer(runtime)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('server did not bind')
  return `http://127.0.0.1:${address.port}`
}

async function testRuntime(lookup: () => Promise<ReturnType<typeof sampleListing> | null>) {
  const dir = await mkdtemp(join(tmpdir(), 'bfire-og-server-'))
  return createOgRuntime({
    config: { ...loadConfig({ CACHE_DIR: dir, PORT: '0' }), cacheDir: dir, port: 0 },
    lookup,
    fetchImage: async () => ({ bytes: TINY_PNG, contentType: 'image/png' }),
    fetchPrice: async () => 50_000,
    cache: new CombinedCache(new MemoryLru(), new DiskCache(dir)),
    flight: new SingleFlight(),
  })
}

describe('HTTP server', () => {
  it('returns health JSON', async () => {
    const origin = await listen(await testRuntime(async () => sampleListing()))
    const response = await fetch(`${origin}/health`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
  })

  it('serves crawler HTML for a found listing', async () => {
    const origin = await listen(await testRuntime(async () => sampleListing()))
    const response = await fetch(`${origin}/l/${PUBKEY}/${D_TAG}`)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('public, max-age=300, s-maxage=600')
    const html = await response.text()
    expect(html).toContain('og:title" content="Leica M6 TTL, black chrome — $16 | ₿Fire"')
    expect(html).toContain(`og:image" content="https://bfire.org/og/l/${PUBKEY}/${D_TAG}.png"`)
  })

  it('falls back without a 500 when relays miss the listing', async () => {
    const origin = await listen(await testRuntime(async () => null))
    const htmlResponse = await fetch(`${origin}/l/${PUBKEY}/${D_TAG}`)
    expect(htmlResponse.status).toBe(200)
    expect(await htmlResponse.text()).toContain('https://bfire.org/og.jpg')

    const pngResponse = await fetch(`${origin}/og/l/${PUBKEY}/${D_TAG}.png`)
    expect(pngResponse.status).toBe(200)
    expect(pngResponse.headers.get('content-type')).toBe('image/png')
    const png = Buffer.from(await pngResponse.arrayBuffer())
    expect(pngSize(png)).toEqual({ width: 1200, height: 630 })
  })
})
