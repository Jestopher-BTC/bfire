import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { CACHE_CONTROL, loadConfig, type OgConfig } from './config.ts'
import { CombinedCache, DiskCache, MemoryLru, SingleFlight } from './cache.ts'
import { fallbackOgMeta, listingOgMeta, renderOgHtml } from './html.ts'
import { fetchPublicImage, imageDataUri, imageForCard } from './image.ts'
import { decodePathSegment, normalizeListingPubkey, type OgListing } from './listing.ts'
import { formatRequestLog, logRequest } from './log.ts'
import { fetchUsdPerBtc } from './price.ts'
import { createRelayLookup, type QueryListings } from './relays.ts'
import { renderListingCard } from './render.ts'
import { isAllowedImageUrl } from './ssrf.ts'

export interface OgRuntime {
  config: OgConfig
  lookup: QueryListings
  fetchImage: typeof fetchPublicImage
  fetchPrice: typeof fetchUsdPerBtc
  renderCard: typeof renderListingCard
  cache: CombinedCache
  flight: SingleFlight
}

interface CachedPayload<T> {
  value: T
  cache: 'hit' | 'miss'
  listingFound?: boolean
}

function send(res: ServerResponse, status: number, headers: Record<string, string>, body: string | Buffer): void {
  res.writeHead(status, headers)
  res.end(body)
}

function parseListingPath(pathname: string): { pubkey: string; dTag: string; png: boolean } | null {
  const html = pathname.match(/^\/l\/([^/]+)\/([^/]+)\/?$/)
  if (html) {
    const pubkey = normalizeListingPubkey(decodePathSegment(html[1]))
    const dTag = decodePathSegment(html[2]).trim()
    if (!pubkey || !dTag) return null
    return { pubkey, dTag, png: false }
  }
  const png = pathname.match(/^\/og\/l\/([^/]+)\/([^/]+)\.png$/)
  if (png) {
    const pubkey = normalizeListingPubkey(decodePathSegment(png[1]))
    const dTag = decodePathSegment(png[2]).trim()
    if (!pubkey || !dTag) return null
    return { pubkey, dTag, png: true }
  }
  return null
}

async function loadListing(runtime: OgRuntime, pubkey: string, dTag: string): Promise<OgListing | null> {
  const key = `listing:${pubkey}:${dTag}`
  return runtime.flight.run(key, async () => {
    const cached = await runtime.cache.get(key)
    if (cached) {
      try {
        return JSON.parse(cached.toString('utf8')) as OgListing
      } catch {
        // Fall through to a fresh relay lookup.
      }
    }
    const listing = await runtime.lookup(pubkey, dTag)
    if (listing) await runtime.cache.set(key, Buffer.from(JSON.stringify(listing)))
    return listing
  })
}

async function loadPhoto(runtime: OgRuntime, listing: OgListing | null): Promise<string | null> {
  const url = listing?.image?.trim() ?? ''
  if (!url || !isAllowedImageUrl(url)) return null
  const key = `photo:${url}`
  return runtime.flight.run(key, async () => {
    const cached = await runtime.cache.get(key)
    if (cached) {
      const raw = cached.toString('utf8')
      if (raw.startsWith('{')) {
        try {
          return (JSON.parse(raw) as { dataUri: string }).dataUri
        } catch {
          // Fall through to a fresh fetch.
        }
      } else if (raw.startsWith('data:')) {
        return raw
      }
    }
    try {
      const image = await imageForCard(
        await runtime.fetchImage(url, {
          timeoutMs: runtime.config.imageTimeoutMs,
          maxBytes: runtime.config.imageMaxBytes,
        }),
      )
      const dataUri = imageDataUri(image)
      await runtime.cache.set(key, Buffer.from(JSON.stringify({ dataUri, contentType: image.contentType })))
      return dataUri
    } catch {
      return null
    }
  })
}

async function htmlFor(runtime: OgRuntime, pubkey: string, dTag: string): Promise<CachedPayload<string>> {
  const key = `html:${pubkey}:${dTag}`
  return runtime.flight.run(key, async () => {
    const cached = await runtime.cache.get(key)
    if (cached) return { value: cached.toString('utf8'), cache: 'hit' as const }
    try {
      const listingPromise = loadListing(runtime, pubkey, dTag)
      const pricePromise = runtime.fetchPrice()
      const listing = await listingPromise
      const usd = listing ? await pricePromise : null
      const html = renderOgHtml(listing ? listingOgMeta(listing, usd) : fallbackOgMeta(pubkey, dTag))
      await runtime.cache.set(key, Buffer.from(html))
      return { value: html, cache: 'miss' as const, listingFound: Boolean(listing) }
    } catch {
      return { value: renderOgHtml(fallbackOgMeta(pubkey, dTag)), cache: 'miss' as const, listingFound: false }
    }
  })
}

async function pngFor(runtime: OgRuntime, pubkey: string, dTag: string): Promise<CachedPayload<Buffer>> {
  const key = `png:${pubkey}:${dTag}`
  return runtime.flight.run(key, async () => {
    const cached = await runtime.cache.get(key)
    if (cached) return { value: cached, cache: 'hit' as const }
    return runtime.flight.render(async () => {
      const again = await runtime.cache.get(key)
      if (again) return { value: again, cache: 'hit' as const }
      try {
        const listing = await loadListing(runtime, pubkey, dTag)
        const [photo, usd] = await Promise.all([loadPhoto(runtime, listing), listing ? runtime.fetchPrice() : Promise.resolve(null)])
        const png = await runtime.renderCard({ listing, photoDataUri: photo, usdPerBtc: usd })
        await runtime.cache.set(key, png)
        return { value: png, cache: 'miss' as const, listingFound: Boolean(listing) }
      } catch {
        const png = await runtime.renderCard({ listing: null, photoDataUri: null, usdPerBtc: null })
        await runtime.cache.set(key, png)
        return { value: png, cache: 'miss' as const, listingFound: false }
      }
    })
  })
}

function prewarmListingPng(runtime: OgRuntime, pubkey: string, dTag: string): void {
  void (async () => {
    const listing = await loadListing(runtime, pubkey, dTag)
    if (!listing) return
    const cached = await runtime.cache.get(`png:${pubkey}:${dTag}`)
    if (cached) return
    await pngFor(runtime, pubkey, dTag)
  })().catch(() => {
    // Background pre-warm must never fail the crawler HTML response.
  })
}

export function createOgRuntime(overrides: Partial<OgRuntime> = {}): OgRuntime {
  const config = overrides.config ?? loadConfig()
  return {
    config,
    lookup: overrides.lookup ?? createRelayLookup(config.relays, config.relayTimeoutMs),
    fetchImage: overrides.fetchImage ?? fetchPublicImage,
    fetchPrice: overrides.fetchPrice ?? fetchUsdPerBtc,
    renderCard: overrides.renderCard ?? renderListingCard,
    cache:
      overrides.cache ??
      new CombinedCache(new MemoryLru(), new DiskCache(config.cacheDir)),
    flight: overrides.flight ?? new SingleFlight(),
  }
}

export function createOgServer(runtime: OgRuntime = createOgRuntime()): Server {
  return createServer((req: IncomingMessage, res: ServerResponse) => {
    void handle(runtime, req, res)
  })
}

async function handle(runtime: OgRuntime, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const started = Date.now()
  const method = req.method ?? 'GET'
  let path = req.url ?? '/'
  let status = 200
  let cache: 'hit' | 'miss' | undefined
  const finish = () => {
    logRequest(
      formatRequestLog({
        method,
        path,
        status,
        durationMs: Date.now() - started,
        cache,
        userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined,
      }),
    )
  }
  try {
    const url = new URL(req.url ?? '/', 'http://bfire-og.local')
    path = url.pathname
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      status = 405
      send(res, 405, { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' }, 'Method Not Allowed')
      return
    }
    if (url.pathname === '/health') {
      const body = JSON.stringify({ ok: true })
      send(res, 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, req.method === 'HEAD' ? '' : body)
      return
    }
    const listingPath = parseListingPath(url.pathname)
    if (!listingPath) {
      status = 404
      send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }, 'Not Found')
      return
    }
    if (listingPath.png) {
      const png = await pngFor(runtime, listingPath.pubkey, listingPath.dTag)
      cache = png.cache
      send(
        res,
        200,
        {
          'Content-Type': 'image/png',
          'Cache-Control': CACHE_CONTROL,
          'Content-Length': String(png.value.byteLength),
        },
        req.method === 'HEAD' ? '' : png.value,
      )
      return
    }
    const html = await htmlFor(runtime, listingPath.pubkey, listingPath.dTag)
    cache = html.cache
    send(
      res,
      200,
      {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': CACHE_CONTROL,
      },
      req.method === 'HEAD' ? '' : html.value,
    )
    if (html.listingFound !== false) {
      prewarmListingPng(runtime, listingPath.pubkey, listingPath.dTag)
    }
  } catch {
    status = 200
    const html = renderOgHtml(fallbackOgMeta('0'.repeat(64), 'listing'))
    send(res, 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': CACHE_CONTROL }, html)
  } finally {
    finish()
  }
}
